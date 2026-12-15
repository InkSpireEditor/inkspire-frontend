import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { llmService, type ChatHandlers } from './llm'
import { resetSharedChat, useSharedChat } from './sharedChat'

vi.mock('./llm', () => ({ llmService: { chat: vi.fn() } }))

const chat = vi.mocked(llmService.chat)
const settings = { model: 'p/m' }

/** What `llmService.chat` receives: space, id, model, messages, handlers, options. */
type Call = [string, string, string, { role: string; content: string }[], ChatHandlers, { signal: AbortSignal }]

describe('sharedChat', () => {
  const { conversationFor, sendChat, stopChat, resetChat } = useSharedChat()

  beforeEach(() => {
    resetSharedChat()
    chat.mockReset()
  })

  it('keeps one conversation per space and id', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => handlers.onDelta('Yes.'))

    await sendChat('stories', 'a', 'Hello', settings)

    expect(conversationFor('stories', 'a').entries).toHaveLength(2)
    expect(conversationFor('stories', 'b').entries).toEqual([])
    expect(conversationFor('notes', 'a').entries).toEqual([])
  })

  it('sends the whole conversation, oldest first, ending on the new message', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => handlers.onDelta('Yes.'))
    await sendChat('stories', 'a', 'First', settings)
    await sendChat('stories', 'a', ' Second ', settings)

    const messages = (chat.mock.calls[1] as unknown as Call)[3]
    expect(messages).toEqual([
      { role: 'user', content: 'First' },
      { role: 'assistant', content: 'Yes.' },
      { role: 'user', content: 'Second' },
    ])
  })

  it('never sends the reasoning back', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => {
      handlers.onThinking('Let me think.')
      handlers.onDelta('Yes.')
    })
    await sendChat('stories', 'a', 'First', settings)
    await sendChat('stories', 'a', 'Second', settings)

    const messages = (chat.mock.calls[1] as unknown as Call)[3]
    expect(JSON.stringify(messages)).not.toContain('Let me think')
  })

  it('records the model, the reasoning and how long it took', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => {
      handlers.onThinking('Hmm. ')
      handlers.onThinking('Right.')
      handlers.onDelta('Yes.')
    })

    await sendChat('stories', 'a', 'Hello', settings)

    const [asked, answer] = conversationFor('stories', 'a').entries
    expect(asked).toMatchObject({ role: 'user', content: 'Hello', model: null })
    expect(answer).toMatchObject({
      role: 'assistant',
      content: 'Yes.',
      model: 'p/m',
      thinking: 'Hmm. Right.',
    })
    expect(answer!.thinkingSeconds).toBeGreaterThanOrEqual(1)
  })

  it('greys out as many of the oldest messages as the API says it left out', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => handlers.onDelta('Yes.'))
    await sendChat('stories', 'a', 'First', settings)
    await sendChat('stories', 'a', 'Second', settings)
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => {
      handlers.onDropped(2)
      handlers.onDelta('Yes.')
    })

    await sendChat('stories', 'a', 'Third', settings)

    const dropped = conversationFor('stories', 'a').entries.map((entry) => entry.dropped)
    expect(dropped).toEqual([true, true, false, false, false, false])
  })

  it('does nothing for blank text or while an answer is arriving', async () => {
    let release = () => {}
    chat.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    )

    await sendChat('stories', 'a', '   ', settings)
    expect(chat).not.toHaveBeenCalled()

    const first = sendChat('stories', 'a', 'Hello', settings)
    await sendChat('stories', 'a', 'Again', settings)
    expect(chat).toHaveBeenCalledTimes(1)
    release()
    await first
  })

  it('waits for the first text, then stops waiting', async () => {
    let handlers!: ChatHandlers
    let release = () => {}
    chat.mockImplementation((_s, _i, _m, _msgs, given) => {
      handlers = given
      return new Promise<void>((resolve) => (release = resolve))
    })

    const sending = sendChat('stories', 'a', 'Hello', settings)
    const conversation = conversationFor('stories', 'a')
    expect(conversation).toMatchObject({ streaming: true, waiting: true, draft: '' })

    handlers.onDelta('Y')
    expect(conversation.waiting).toBe(false)
    release()
    await sending
    expect(conversation.streaming).toBe(false)
  })

  it('puts the message back in the textarea when the request fails before any text', async () => {
    chat.mockRejectedValue(new Error('Too many requests'))

    await sendChat('stories', 'a', 'Hello', settings)

    expect(conversationFor('stories', 'a')).toMatchObject({
      entries: [],
      draft: 'Hello',
      error: 'Too many requests',
      streaming: false,
    })
  })

  it('keeps the text that arrived when the request fails afterwards', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers) => {
      handlers.onDelta('Once')
      throw new Error('Provider is unreachable')
    })

    await sendChat('stories', 'a', 'Hello', settings)

    const conversation = conversationFor('stories', 'a')
    expect(conversation.entries.map((entry) => entry.content)).toEqual(['Hello', 'Once'])
    expect(conversation.draft).toBe('')
    expect(conversation.error).toBe('Provider is unreachable')
  })

  it('keeps the partial answer when stopped, with no error', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers, options) => {
      handlers.onDelta('Once')
      await new Promise((_, reject) =>
        options!.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })

    const sending = sendChat('stories', 'a', 'Hello', settings)
    await flushPromises()
    stopChat('stories', 'a')
    await sending

    const conversation = conversationFor('stories', 'a')
    expect(conversation.entries.map((entry) => entry.content)).toEqual(['Hello', 'Once'])
    expect(conversation.error).toBe('')
  })

  it('restores the message when stopped before any text', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, _handlers, options) => {
      await new Promise((_, reject) =>
        options!.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })

    const sending = sendChat('stories', 'a', 'Hello', settings)
    await flushPromises()
    stopChat('stories', 'a')
    await sending

    expect(conversationFor('stories', 'a')).toMatchObject({
      entries: [],
      draft: 'Hello',
      error: '',
    })
  })

  it('empties the conversation, stopping an answer that is arriving', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers, options) => {
      handlers.onDelta('Once')
      await new Promise((_, reject) =>
        options!.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })

    const sending = sendChat('stories', 'a', 'Hello', settings)
    await flushPromises()
    resetChat('stories', 'a')
    await sending

    expect(conversationFor('stories', 'a')).toMatchObject({ entries: [], draft: '' })
  })

  it('passes the settings on', async () => {
    chat.mockResolvedValue()

    await sendChat('stories', 'a', 'Hello', { model: 'p/m', think: true, temperature: 0.2, numCtx: 4096 })

    expect(chat.mock.calls[0]![5]).toMatchObject({ think: true, temperature: 0.2, numCtx: 4096 })
  })
})
