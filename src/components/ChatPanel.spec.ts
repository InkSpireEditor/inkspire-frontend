import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import ChatPanel from './ChatPanel.vue'
import { llmService, type ChatHandlers } from '../services/llm'
import { resetSharedChat } from '../services/sharedChat'
import { useSharedFiles } from '../services/sharedFiles'
import { resetSharedModel, useSharedModel } from '../services/sharedModel'

vi.mock('../services/llm', () => ({
  llmService: { chat: vi.fn(), chatContext: vi.fn() },
}))

const chat = vi.mocked(llmService.chat)
const chatContext = vi.mocked(llmService.chatContext)

const { setSelectedFile, clearSelectedFile } = useSharedFiles()
const { setSelectedModel } = useSharedModel()

/** Every wrapper a test mounted, unmounted after it so none reacts to the next test's file. */
const mounted: VueWrapper[] = []

function panel(props: { open?: boolean; refusal?: string } = {}): VueWrapper {
  const wrapper = mount(ChatPanel, { props: { open: true, refusal: '', ...props } })
  mounted.push(wrapper)
  return wrapper
}

async function type(wrapper: VueWrapper, text: string) {
  await wrapper.find('textarea').setValue(text)
}

const sendButton = (wrapper: VueWrapper) => wrapper.find('button.send')

describe('ChatPanel', () => {
  beforeEach(() => {
    resetSharedChat()
    resetSharedModel()
    clearSelectedFile()
    chat.mockReset()
    chatContext.mockReset()
    chatContext.mockResolvedValue({ message: 'You are discussing a novel.', parts: ['synopsis', 'summary'] })
    setSelectedFile('stories', 'a')
    setSelectedModel('p/m', 'openai')
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  it('shows the context as one collapsed line that opens to the opening message', async () => {
    const wrapper = panel()
    await flushPromises()

    const context = wrapper.find('details.context')
    expect(context.find('summary').text()).toBe('Context: synopsis, summary')
    expect(context.attributes('open')).toBeUndefined()
    expect(context.find('p').text()).toBe('You are discussing a novel.')
    expect(chatContext).toHaveBeenCalledWith('stories', 'a')
  })

  it('says there is no context when the file has neither part', async () => {
    chatContext.mockResolvedValue({ message: 'You are discussing a novel.', parts: [] })
    const wrapper = panel()
    await flushPromises()
    expect(wrapper.find('details.context summary').text()).toBe('Context: none')
  })

  it('reads nothing while the panel is closed, and reads when it opens', async () => {
    const wrapper = panel({ open: false })
    await flushPromises()
    expect(chatContext).not.toHaveBeenCalled()

    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(chatContext).toHaveBeenCalledTimes(1)
  })

  it('draws no context line when it cannot be read', async () => {
    chatContext.mockRejectedValue(new Error('No file'))
    const wrapper = panel()
    await flushPromises()
    expect(wrapper.find('details.context').exists()).toBe(false)
  })

  it('sends on Ctrl+Enter, and Enter alone adds a line instead', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers) =>
      handlers.onDelta('Yes.'),
    )
    const wrapper = panel()
    await type(wrapper, 'Who is Jane Doe?')

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    expect(chat).not.toHaveBeenCalled()

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()

    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat.mock.calls[0]![0]).toBe('stories')
    expect(chat.mock.calls[0]![3]).toEqual([{ role: 'user', content: 'Who is Jane Doe?' }])
  })

  it('keeps Ctrl+Enter from reaching the editor page, which would start a generation', async () => {
    const reached = vi.fn()
    const page = defineComponent({
      render: () => h('div', { onKeydown: reached }, [h(ChatPanel, { open: true, refusal: '' })]),
    })
    const wrapper = mount(page)
    mounted.push(wrapper)
    await wrapper.find('textarea').setValue('Hello')

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })

    expect(reached).not.toHaveBeenCalled()
  })

  it('draws the writer on the right and the model on the left, with the time and model', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers) =>
      handlers.onDelta('She is the narrator.'),
    )
    const wrapper = panel()
    await type(wrapper, 'Who is Jane Doe?')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const [asked, answer] = wrapper.findAll('.message')
    expect(asked!.classes()).toContain('user')
    expect(asked!.find('.bubble').text()).toBe('Who is Jane Doe?')
    expect(asked!.find('.meta').text()).toMatch(/\d{1,2}:\d{2}/)
    expect(asked!.find('.meta').text()).not.toContain('p/m')
    expect(answer!.classes()).toContain('assistant')
    expect(answer!.find('.bubble').text()).toBe('She is the narrator.')
    expect(answer!.find('.meta').text()).toContain('p/m')
  })

  it('shows three dots until the first text arrives', async () => {
    let handlers!: ChatHandlers
    chat.mockImplementation((_s, _i, _m, _msgs, given: ChatHandlers) => {
      handlers = given
      return new Promise<void>(() => {})
    })
    const wrapper = panel()
    await type(wrapper, 'Hello')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.findAll('.dots span')).toHaveLength(3)

    handlers.onDelta('Hi')
    await flushPromises()
    expect(wrapper.find('.dots').exists()).toBe(false)
  })

  it('keeps the reasoning collapsed, "Thinking…" while it runs and "Thought for N s" after', async () => {
    let handlers!: ChatHandlers
    let release = () => {}
    chat.mockImplementation((_s, _i, _m, _msgs, given: ChatHandlers) => {
      handlers = given
      return new Promise<void>((resolve) => (release = resolve))
    })
    const wrapper = panel()
    await type(wrapper, 'Hello')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    handlers.onThinking('Let me think.')
    await flushPromises()
    const thinking = wrapper.find('details.thinking')
    expect(thinking.find('summary').text()).toBe('Thinking…')
    expect(thinking.attributes('open')).toBeUndefined()
    expect(thinking.find('.thought').text()).toBe('Let me think.')

    handlers.onDelta('Hi')
    release()
    await flushPromises()
    expect(wrapper.find('details.thinking summary').text()).toMatch(/^Thought for \d+ s$/)
    expect(wrapper.find('details.thinking').attributes('open')).toBeUndefined()
  })

  it('greys out the messages the API left out and says why', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers) => {
      handlers.onDropped(2)
      handlers.onDelta('Yes.')
    })
    const wrapper = panel()
    for (const text of ['First', 'Second']) {
      await type(wrapper, text)
      await wrapper.find('form').trigger('submit')
      await flushPromises()
    }

    const dropped = wrapper.findAll('.message').map((message) => message.classes('dropped'))
    expect(dropped).toEqual([true, true, false, false])
    expect(wrapper.find('.note').text()).toContain('greyed-out')
  })

  it('shows Stop while an answer arrives, and Stop keeps the partial text', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers, options) => {
      handlers.onDelta('Once')
      await new Promise((_, reject) =>
        options!.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        ),
      )
    })
    const wrapper = panel()
    await type(wrapper, 'Hello')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    const stop = sendButton(wrapper)
    expect(stop.text()).toBe('Stop')
    await stop.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.bubble').map((bubble) => bubble.text())).toEqual(['Hello', 'Once'])
    expect(sendButton(wrapper).text()).toBe('Send')
    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('restores the message and shows one muted line when the request fails before any text', async () => {
    chat.mockRejectedValue(new Error('Too many requests'))
    const wrapper = panel()
    await type(wrapper, 'Hello')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('Hello')
    expect(wrapper.find('.error').text()).toBe('Too many requests')
    expect(wrapper.findAll('.message')).toHaveLength(0)
  })

  it('disables Send with no model, with the reason as its title', async () => {
    setSelectedModel(null)
    const wrapper = panel()
    await type(wrapper, 'Hello')
    expect(sendButton(wrapper).attributes('disabled')).toBeDefined()
    expect(sendButton(wrapper).attributes('title')).toBe('Select a model first')

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(chat).not.toHaveBeenCalled()
  })

  it('disables Send while the model is refused, with that sentence as its title', async () => {
    const sentence = 'Provider "p" is not used for files tagged "perso".'
    const wrapper = panel({ refusal: sentence })
    await type(wrapper, 'Hello')
    expect(sendButton(wrapper).attributes('disabled')).toBeDefined()
    expect(sendButton(wrapper).attributes('title')).toBe(sentence)

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(chat).not.toHaveBeenCalled()
  })

  it('disables Send for an empty message, and draws no textarea with no file open', async () => {
    const wrapper = panel()
    expect(sendButton(wrapper).attributes('disabled')).toBeDefined()
    await type(wrapper, '   ')
    expect(sendButton(wrapper).attributes('disabled')).toBeDefined()

    clearSelectedFile()
    await flushPromises()
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('keeps one conversation per file across switching', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers) =>
      handlers.onDelta('Yes.'),
    )
    const wrapper = panel()
    await type(wrapper, 'About a')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    setSelectedFile('stories', 'b')
    await flushPromises()
    expect(wrapper.findAll('.message')).toHaveLength(0)
    await type(wrapper, 'About b')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.findAll('.bubble').map((bubble) => bubble.text())).toEqual(['About b', 'Yes.'])

    setSelectedFile('stories', 'a')
    await flushPromises()
    expect(wrapper.findAll('.bubble').map((bubble) => bubble.text())).toEqual(['About a', 'Yes.'])
  })

  it('empties the conversation with New conversation', async () => {
    chat.mockImplementation(async (_s, _i, _m, _msgs, handlers: ChatHandlers) =>
      handlers.onDelta('Yes.'),
    )
    const wrapper = panel()
    const newConversation = wrapper.find('button.small')
    expect(newConversation.attributes('disabled')).toBeDefined()

    await type(wrapper, 'Hello')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await wrapper.find('button.small').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.message')).toHaveLength(0)
    expect(wrapper.find('button.small').attributes('disabled')).toBeDefined()
  })

  it('sends think only to an ollama model', async () => {
    chat.mockResolvedValue()
    const { setThinkEnabled } = useSharedModel()
    setThinkEnabled(true)

    setSelectedModel('p/m', 'openai')
    let wrapper = panel()
    await type(wrapper, 'One')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(chat.mock.calls[0]![5]).toMatchObject({ think: undefined })

    resetSharedChat()
    setSelectedModel('p/m', 'ollama')
    wrapper = panel()
    await type(wrapper, 'Two')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(chat.mock.calls[1]![5]).toMatchObject({ think: true })
  })
})
