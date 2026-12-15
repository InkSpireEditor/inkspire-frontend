import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { llmService } from './llm'

const API_URL = 'http://localhost:8000/api'

/** A streamed response whose body delivers `chunks` in order, as the network would. */
function streamed(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return { ok: status < 400, status, body } as unknown as Response
}

function event(payload: object): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

/** The request body `generate` sends when every override is left at its default. */
const BARE_BODY = (model: string) =>
  JSON.stringify({
    model,
    think: undefined,
    cursor_para: undefined,
    cursor_offset: undefined,
    cursor_end_para: undefined,
    cursor_end_offset: undefined,
    temperature: undefined,
    prompt_budget: undefined,
    prefix_share: undefined,
    num_ctx: undefined,
  })

describe('llmService', () => {
  let fetchSpy = vi.spyOn(window, 'fetch')

  beforeEach(() => {
    fetchSpy = vi.spyOn(window, 'fetch')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('posts the model to the space-and-id path, with no text', async () => {
    fetchSpy.mockResolvedValueOnce(streamed([event({ delta: 'Hi' }), 'data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'llama3', () => {})

    expect(fetchSpy).toHaveBeenCalledWith(`${API_URL}/stories/file/f1/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: BARE_BODY('llama3'),
      credentials: 'include',
      signal: undefined,
    })
  })

  it('posts to the notes path when the file is a note', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('notes', 'n1', 'm', () => {})

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/notes/file/n1/generate`,
      expect.anything(),
    )
  })

  it('reports each delta in order', async () => {
    fetchSpy.mockResolvedValueOnce(
      streamed([event({ delta: 'Hel' }), event({ delta: 'lo' }), 'data: [DONE]\n\n']),
    )

    const received: string[] = []
    await llmService.generate('stories', 'f1', 'm', (delta) => received.push(delta))

    expect(received).toEqual(['Hel', 'lo'])
  })

  it('reassembles an event split across two network chunks', async () => {
    // A read boundary can fall anywhere, including mid-JSON.
    fetchSpy.mockResolvedValueOnce(
      streamed(['data: {"delta":"Hel', 'lo"}\n\ndata: [DONE]\n\n']),
    )

    const received: string[] = []
    await llmService.generate('stories', 'f1', 'm', (delta) => received.push(delta))

    expect(received).toEqual(['Hello'])
  })

  it('reports deltas that arrive together in one chunk', async () => {
    fetchSpy.mockResolvedValueOnce(
      streamed([event({ delta: 'a' }) + event({ delta: 'b' }) + 'data: [DONE]\n\n']),
    )

    const received: string[] = []
    await llmService.generate('stories', 'f1', 'm', (delta) => received.push(delta))

    expect(received).toEqual(['a', 'b'])
  })

  it('throws the API message when the request fails before any text', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ code: 422, message: 'Unknown provider "absent".' }),
    } as unknown as Response)

    await expect(
      llmService.generate('stories', 'f1', 'absent/m', () => {}),
    ).rejects.toThrow('Unknown provider "absent".')
  })

  it('falls back to the status when a failure has no message', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('not json')
      },
    } as unknown as Response)

    await expect(llmService.generate('stories', 'f1', 'm', () => {})).rejects.toThrow('500')
  })

  it('throws an error event that arrives mid-stream, keeping earlier text', async () => {
    fetchSpy.mockResolvedValueOnce(
      streamed([event({ delta: 'Once' }), event({ error: 'provider went away' })]),
    )

    const received: string[] = []
    await expect(
      llmService.generate('stories', 'f1', 'm', (delta) => received.push(delta)),
    ).rejects.toThrow('provider went away')

    // Text delivered before the failure is the writer's, and stays.
    expect(received).toEqual(['Once'])
  })

  it('ignores keep-alives and unparsable events', async () => {
    fetchSpy.mockResolvedValueOnce(
      streamed([': keep-alive\n\n', 'data: not json\n\n', event({ delta: 'x' }), 'data: [DONE]\n\n']),
    )

    const received: string[] = []
    await llmService.generate('stories', 'f1', 'm', (delta) => received.push(delta))

    expect(received).toEqual(['x'])
  })

  it('sends think when given, and omits it entirely when not', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))
    await llmService.generate('stories', 'f1', 'm', () => {}, { think: false })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      // JSON.stringify drops a key whose value is undefined, which is what an
      // omitted `think` relies on to reach the API as absent rather than null.
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: false,
          cursor_para: undefined,
          cursor_offset: undefined,
          cursor_end_para: undefined,
          cursor_end_offset: undefined,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
        }),
      }),
    )

    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))
    await llmService.generate('stories', 'f1', 'm', () => {})

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({ body: BARE_BODY('m') }),
    )
  })

  it('passes an abort signal through to fetch', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))
    const controller = new AbortController()

    await llmService.generate('stories', 'f1', 'm', () => {}, { signal: controller.signal })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({ signal: controller.signal }),
    )
  })

  it('sends the caret as cursor_para and cursor_offset when given', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, { cursor: { para: 2, offset: 7 } })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: 2,
          cursor_offset: 7,
          cursor_end_para: undefined,
          cursor_end_offset: undefined,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
        }),
      }),
    )
  })

  it('sends every override under the field name the API expects', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, {
      temperature: 0.3,
      promptBudget: 2000,
      prefixShare: 0.5,
      numCtx: 8192,
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: undefined,
          cursor_offset: undefined,
          cursor_end_para: undefined,
          cursor_end_offset: undefined,
          temperature: 0.3,
          prompt_budget: 2000,
          prefix_share: 0.5,
          num_ctx: 8192,
        }),
      }),
    )
  })

  it('sends a selection as cursor_para/offset plus cursor_end_para/offset', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, {
      selection: { start: { para: 1, offset: 0 }, end: { para: 1, offset: 5 } },
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: 1,
          cursor_offset: 0,
          cursor_end_para: 1,
          cursor_end_offset: 5,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
        }),
      }),
    )
  })

  it('a caret alone still sends only the first pair, with no end', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, {
      cursor: { para: 2, offset: 7 },
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: 2,
          cursor_offset: 7,
          cursor_end_para: undefined,
          cursor_end_offset: undefined,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
        }),
      }),
    )
  })

  it('sends send_selection under its own field name, for a rewrite', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, {
      selection: { start: { para: 1, offset: 0 }, end: { para: 1, offset: 5 } },
      sendSelection: false,
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: 1,
          cursor_offset: 0,
          cursor_end_para: 1,
          cursor_end_offset: 5,
          send_selection: false,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
        }),
      }),
    )
  })

  it('sends an instruction under its own field name, and omits it when not given (api#19)', async () => {
    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

    await llmService.generate('stories', 'f1', 'm', () => {}, {
      instruction: 'Make this more neutral.',
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({
        body: JSON.stringify({
          model: 'm',
          think: undefined,
          cursor_para: undefined,
          cursor_offset: undefined,
          cursor_end_para: undefined,
          cursor_end_offset: undefined,
          temperature: undefined,
          prompt_budget: undefined,
          prefix_share: undefined,
          num_ctx: undefined,
          instruction: 'Make this more neutral.',
        }),
      }),
    )

    fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))
    await llmService.generate('stories', 'f1', 'm', () => {})

    expect(fetchSpy).toHaveBeenCalledWith(
      `${API_URL}/stories/file/f1/generate`,
      expect.objectContaining({ body: BARE_BODY('m') }),
    )
  })

  describe('getDefaults', () => {
    it('fetches the servers own settings', async () => {
      const defaults = {
        temperature: 1.0,
        prompt_budget: 10000,
        prefix_share: 0.75,
        num_ctx: null,
        think: null,
        send_selection: true,
      }
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => defaults,
      } as unknown as Response)

      await expect(llmService.getDefaults()).resolves.toEqual(defaults)
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/llm/defaults`,
        expect.objectContaining({
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        }),
      )
    })

    it('throws the API message on failure', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ code: 401, message: 'Not authenticated' }),
      } as unknown as Response)

      await expect(llmService.getDefaults()).rejects.toThrow('Not authenticated')
    })
  })

  describe('getFeatures', () => {
    it('fetches which optional features are on', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ title: true }),
      } as unknown as Response)

      await expect(llmService.getFeatures()).resolves.toEqual({ title: true })
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/llm/features`,
        expect.objectContaining({
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        }),
      )
    })

    it('throws the API message on failure', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ code: 401, message: 'Not authenticated' }),
      } as unknown as Response)

      await expect(llmService.getFeatures()).rejects.toThrow('Not authenticated')
    })
  })

  describe('suggestTitle', () => {
    it('posts to the stories file path, with no instruction', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ title: 'The Wax Still Held' }),
      } as unknown as Response)

      await expect(llmService.suggestTitle('f1')).resolves.toBe('The Wax Still Held')
      expect(fetchSpy).toHaveBeenCalledWith(`${API_URL}/stories/file/f1/title`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ instruction: undefined }),
        credentials: 'include',
      })
    })

    it('asks for a new header summary on the file\'s own root', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ summary: 'Jane Doe walks.' }),
      } as unknown as Response)

      await expect(llmService.summarise('notes', 'f1')).resolves.toBe('Jane Doe walks.')

      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/notes/file/f1/summary`,
        expect.objectContaining({ method: 'POST' }),
      )
    })

    it('sends an instruction when given one', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ title: 'The Dark Letter' }),
      } as unknown as Response)

      await llmService.suggestTitle('f1', 'make it ominous')

      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/stories/file/f1/title`,
        expect.objectContaining({ body: JSON.stringify({ instruction: 'make it ominous' }) }),
      )
    })

    it('throws the API message on failure', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ code: 409, message: 'No small model is configured.' }),
      } as unknown as Response)

      await expect(llmService.suggestTitle('f1')).rejects.toThrow('No small model is configured.')
    })
  })

  describe('complete', () => {
    it('posts to the file path for the given space, with just the model', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ completion: ' The wax still held.' }),
      } as unknown as Response)

      await expect(llmService.complete('stories', 'f1', 'p/model')).resolves.toBe(
        ' The wax still held.',
      )
      expect(fetchSpy).toHaveBeenCalledWith(`${API_URL}/stories/file/f1/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ model: 'p/model' }),
        signal: undefined,
        credentials: 'include',
      })
    })

    it('serves the notes root too', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ completion: ' more.' }),
      } as unknown as Response)

      await llmService.complete('notes', 'n1', 'p/model')

      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/notes/file/n1/complete`,
        expect.objectContaining({ body: JSON.stringify({ model: 'p/model' }) }),
      )
    })

    it('passes an abort signal through', async () => {
      const controller = new AbortController()
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ completion: ' more.' }),
      } as unknown as Response)

      await llmService.complete('stories', 'f1', 'p/model', controller.signal)

      expect(fetchSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ signal: controller.signal }),
      )
    })

    it('throws the API message on failure', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ code: 429, message: 'Too many requests' }),
      } as unknown as Response)

      await expect(llmService.complete('stories', 'f1', 'p/model')).rejects.toThrow(
        'Too many requests',
      )
    })
  })

  describe('chat (inkspire-api#60)', () => {
    const asked = [{ role: 'user' as const, content: 'Who is Jane Doe?' }]
    const handlers = () => ({ onDropped: vi.fn(), onThinking: vi.fn(), onDelta: vi.fn() })

    it('posts the conversation to the space-and-id path, with the settings under the API names', async () => {
      fetchSpy.mockResolvedValueOnce(streamed(['data: [DONE]\n\n']))

      await llmService.chat('notes', 'n1', 'p/m', asked, handlers(), {
        think: false,
        temperature: 0.4,
        numCtx: 8192,
      })

      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/notes/file/n1/chat`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            model: 'p/m',
            messages: asked,
            think: false,
            temperature: 0.4,
            num_ctx: 8192,
          }),
        }),
      )
    })

    it('reports dropped, thinking and delta as they arrive', async () => {
      fetchSpy.mockResolvedValueOnce(
        streamed([
          event({ dropped: 2 }),
          event({ thinking: 'Hm' }),
          event({ thinking: 'm.' }),
          event({ delta: 'She is' }),
          event({ delta: ' the narrator.' }),
          'data: [DONE]\n\n',
        ]),
      )
      const seen = handlers()

      await llmService.chat('stories', 'f1', 'p/m', asked, seen)

      expect(seen.onDropped).toHaveBeenCalledWith(2)
      expect(seen.onThinking.mock.calls).toEqual([['Hm'], ['m.']])
      expect(seen.onDelta.mock.calls).toEqual([['She is'], [' the narrator.']])
    })

    it('throws the API message when the request fails before any event', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ code: 403, message: 'Provider "p" is not used for files tagged "perso".' }),
      } as unknown as Response)

      await expect(llmService.chat('stories', 'f1', 'p/m', asked, handlers())).rejects.toThrow(
        'is not used for files tagged',
      )
    })

    it('throws an error event, after the text that came before it', async () => {
      fetchSpy.mockResolvedValueOnce(
        streamed([event({ delta: 'Once' }), event({ error: 'Provider is unreachable' })]),
      )
      const seen = handlers()

      await expect(llmService.chat('stories', 'f1', 'p/m', asked, seen)).rejects.toThrow(
        'Provider is unreachable',
      )
      expect(seen.onDelta).toHaveBeenCalledWith('Once')
    })
  })

  describe('chatContext', () => {
    it('reads the opening message and its parts', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: 'You are discussing a novel.', parts: ['synopsis'] }),
      } as unknown as Response)

      const context = await llmService.chatContext('stories', 'f1')

      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_URL}/stories/file/f1/chat/context`,
        expect.objectContaining({ headers: expect.anything() }),
      )
      expect(context).toEqual({ message: 'You are discussing a novel.', parts: ['synopsis'] })
    })

    it('throws the API message when the file is unknown', async () => {
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ code: 404, message: 'No file with id "x".' }),
      } as unknown as Response)

      await expect(llmService.chatContext('stories', 'x')).rejects.toThrow('No file with id')
    })
  })
})
