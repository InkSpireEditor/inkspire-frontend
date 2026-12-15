import { reactive } from 'vue'
import { llmService, type ChatMessage } from './llm'
import type { Space } from './spaces'

/**
 * Module-level singleton: one conversation about each file, keyed by its space and id
 * (frontend#57). Held in memory only, so a reload loses them all. A conversation belongs to
 * its file, so opening another file shows that file's own and the tags of the file in front
 * of the writer are always the ones that decide which models may be used.
 *
 * The request lives here and not in `ChatPanel.vue`, so an answer still arriving for one
 * file is kept while the writer has another open, and is there when they come back.
 */
export interface ChatEntry {
  /** Tells entries apart, whatever their position. */
  key: number
  role: 'user' | 'assistant'
  content: string
  /** When it was sent, or when the answer began, as ISO 8601. */
  time: string
  /** The model that wrote an answer; `null` for the writer's own messages. */
  model: string | null
  /** The model's reasoning. Shown, never sent back to the model. */
  thinking: string
  /** How long the reasoning took, once the answer has started or ended; `null` while it runs. */
  thinkingSeconds: number | null
  /** Whether the API left this message out of the last request, for the conversation was too long. */
  dropped: boolean
}

export interface Conversation {
  entries: ChatEntry[]
  /** What is in the textarea. Kept here so it stays with the file it was typed for. */
  draft: string
  /** An answer is arriving. */
  streaming: boolean
  /** Nothing has arrived yet for the answer being waited for. */
  waiting: boolean
  /** The API's message for the last failure, `''` when there is none. */
  error: string
}

/** What one message is sent with. */
export interface ChatSettings {
  model: string
  think?: boolean
  temperature?: number
  numCtx?: number
}

const conversations = reactive<Record<string, Conversation>>({})
/** Aborts the request of a conversation that has one. Not reactive: nothing draws it. */
const controllers = new Map<string, AbortController>()
let nextKey = 1

const keyOf = (space: Space, id: string) => `${space}:${id}`

function entry(role: ChatEntry['role'], content: string, model: string | null): ChatEntry {
  return {
    key: nextKey++,
    role,
    content,
    time: new Date().toISOString(),
    model,
    thinking: '',
    thinkingSeconds: null,
    dropped: false,
  }
}

/** The conversation about a file, started empty when there is none yet. */
function conversationFor(space: Space, id: string): Conversation {
  const key = keyOf(space, id)
  if (!conversations[key]) {
    conversations[key] = { entries: [], draft: '', streaming: false, waiting: false, error: '' }
  }
  return conversations[key]
}

/** Stops the answer being written, keeping what has arrived. */
function stopChat(space: Space, id: string) {
  controllers.get(keyOf(space, id))?.abort()
}

/** Empties the conversation about a file, stopping its answer first. */
function resetChat(space: Space, id: string) {
  const key = keyOf(space, id)
  controllers.get(key)?.abort()
  controllers.delete(key)
  delete conversations[key]
}

/**
 * Sends `text` as the writer's next message in the conversation about a file and reads
 * the answer into it. Nothing happens for blank text or while an answer is arriving.
 *
 * An answer that ends with no text, because the request failed or was stopped, takes the
 * writer's message with it and puts it back in the textarea. A failure after some text
 * keeps the text. The API's message is in `error` in both cases.
 */
async function sendChat(
  space: Space,
  id: string,
  text: string,
  settings: ChatSettings,
): Promise<void> {
  const conversation = conversationFor(space, id)
  const message = text.trim()
  if (conversation.streaming || !message) return

  conversation.error = ''
  conversation.draft = ''
  conversation.entries.push(entry('user', message, null))
  conversation.entries.push(entry('assistant', '', settings.model))
  conversation.streaming = true
  conversation.waiting = true
  // Read back through the conversation, which is what Vue watches.
  const written = conversation.entries.slice(0, -1)
  const [asked, answer] = conversation.entries.slice(-2) as [ChatEntry, ChatEntry]
  const sent: ChatMessage[] = written.map(({ role, content }) => ({ role, content }))

  const key = keyOf(space, id)
  const controller = new AbortController()
  controllers.set(key, controller)
  let thinkingSince: number | null = null

  const endThinking = () => {
    if (thinkingSince !== null && answer.thinkingSeconds === null) {
      answer.thinkingSeconds = Math.max(1, Math.round((Date.now() - thinkingSince) / 1000))
    }
  }

  try {
    await llmService.chat(
      space,
      id,
      settings.model,
      sent,
      {
        onDropped: (count) => {
          written.forEach((each, index) => {
            each.dropped = index < count
          })
        },
        onThinking: (thought) => {
          thinkingSince ??= Date.now()
          conversation.waiting = false
          answer.thinking += thought
        },
        onDelta: (piece) => {
          endThinking()
          conversation.waiting = false
          answer.content += piece
        },
      },
      {
        think: settings.think,
        temperature: settings.temperature,
        numCtx: settings.numCtx,
        signal: controller.signal,
      },
    )
  } catch (error) {
    // Stopping on purpose is not a failure and has no message.
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      conversation.error = error instanceof Error ? error.message : String(error)
    }
  } finally {
    endThinking()
    if (controllers.get(key) === controller) controllers.delete(key)
    conversation.streaming = false
    conversation.waiting = false
    // Not there any more if the conversation was emptied meanwhile.
    if (!answer.content && conversation.entries.includes(answer)) {
      conversation.entries = conversation.entries.filter(
        (each) => each !== answer && each !== asked,
      )
      conversation.draft = message
    }
  }
}

/** Forgets every conversation. Used by tests to isolate the shared singleton. */
export function resetSharedChat() {
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
  for (const key of Object.keys(conversations)) delete conversations[key]
  nextKey = 1
}

export const useSharedChat = () => ({
  conversationFor,
  sendChat,
  stopChat,
  resetChat,
})
