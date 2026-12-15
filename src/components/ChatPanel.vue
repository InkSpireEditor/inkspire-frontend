<script setup lang="ts">
/**
 * A conversation about the open file with the model selected in the sidebar
 * (frontend#57), drawn like a text-message thread: the writer's messages on the right in the
 * accent colour, the model's on the left. Hosted in `Text.vue`'s `SidePanel`.
 *
 * The conversation and the request are in `sharedChat.ts`, one per file, so this component
 * only draws the open file's and passes on what is typed. Messages are plain text, with no
 * Markdown and no buttons beside them: the writer selects what they want and pastes it into
 * the chapter.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { llmService } from '../services/llm'
import { useSharedChat, type ChatEntry, type Conversation } from '../services/sharedChat'
import { useSharedFiles } from '../services/sharedFiles'
import { useSharedModel } from '../services/sharedModel'
import { useSharedSettings } from '../services/sharedSettings'

const props = defineProps<{
  /** Whether the panel is slid open. The context is read when it opens. */
  open: boolean
  /** Why the selected model cannot be used for this file, `''` when it can. */
  refusal: string
}>()

const { selectedFile } = useSharedFiles()
const { selectedModelName, selectedModelProtocol, thinkEnabled } = useSharedModel()
const { temperature, numCtx } = useSharedSettings()
const { conversationFor, sendChat, stopChat, resetChat } = useSharedChat()

const conversation = ref<Conversation | null>(null)
watch(
  selectedFile,
  (file) => {
    conversation.value = file ? conversationFor(file.space, file.id) : null
  },
  { immediate: true },
)

// The opening message the model is given, read again when the panel opens or the file
// changes. A failure leaves the line out: the chat still works without showing it.
const context = ref<{ message: string; parts: string[] } | null>(null)
let contextRequest = 0
watch(
  [() => props.open, selectedFile],
  async ([open, file]) => {
    const request = ++contextRequest
    context.value = null
    if (!open || !file) return
    try {
      const loaded = await llmService.chatContext(file.space, file.id)
      if (request === contextRequest) context.value = loaded
    } catch {
      // Not shown, and not worth a dialog.
    }
  },
  { immediate: true },
)
const contextLine = computed(() => {
  const parts = context.value?.parts ?? []
  return `Context: ${parts.length ? parts.join(', ') : 'none'}`
})

const disabledReason = computed(() => {
  if (!selectedFile.value) return 'Open a file first'
  if (!selectedModelName.value) return 'Select a model first'
  if (props.refusal) return props.refusal
  return ''
})
const canSend = computed(
  () =>
    disabledReason.value === '' &&
    !conversation.value?.streaming &&
    !!conversation.value?.draft.trim(),
)
const sendTitle = computed(() => disabledReason.value || 'Ctrl+Enter')

async function send() {
  const file = selectedFile.value
  const current = conversation.value
  const model = selectedModelName.value
  if (!file || !current || !model || props.refusal || !canSend.value) return
  await sendChat(file.space, file.id, current.draft, {
    model,
    // Only ollama honours this; anything else is left at the server's default.
    think: selectedModelProtocol.value === 'ollama' ? thinkEnabled.value : undefined,
    temperature: temperature.value,
    numCtx: numCtx.value ?? undefined,
  })
}

function stop() {
  if (selectedFile.value) stopChat(selectedFile.value.space, selectedFile.value.id)
}

function startOver() {
  if (selectedFile.value) resetChat(selectedFile.value.space, selectedFile.value.id)
  conversation.value = selectedFile.value
    ? conversationFor(selectedFile.value.space, selectedFile.value.id)
    : null
}

function timeOf(entry: ChatEntry): string {
  return new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function isLast(entry: ChatEntry): boolean {
  const entries = conversation.value?.entries ?? []
  return entries[entries.length - 1] === entry
}

/** Whether `entry` is the answer whose reasoning is arriving now. */
function isThinking(entry: ChatEntry): boolean {
  return !!conversation.value?.streaming && isLast(entry) && entry.thinkingSeconds === null
}

function thinkingLabel(entry: ChatEntry): string {
  return isThinking(entry) ? 'Thinking…' : `Thought for ${entry.thinkingSeconds ?? 0} s`
}

const anyDropped = computed(() => conversation.value?.entries.some((entry) => entry.dropped))

// Keeps the newest text in view while an answer arrives.
const thread = ref<HTMLElement | null>(null)
const growth = computed(() => {
  const entries = conversation.value?.entries ?? []
  const last = entries[entries.length - 1]
  return `${entries.length}:${last?.content.length ?? 0}:${last?.thinking.length ?? 0}`
})
watch(growth, async () => {
  await nextTick()
  if (thread.value) thread.value.scrollTop = thread.value.scrollHeight
})
</script>

<template>
  <div class="chat">
    <div class="top">
      <details v-if="context" class="context">
        <summary>{{ contextLine }}</summary>
        <p>{{ context.message }}</p>
      </details>
      <span v-else class="context-placeholder"></span>
      <button
        type="button"
        class="small"
        :disabled="!conversation?.entries.length"
        @click="startOver"
      >
        New conversation
      </button>
    </div>

    <div ref="thread" class="thread" aria-live="polite">
      <p v-if="!conversation?.entries.length" class="empty">
        Ask the model about this file. Ctrl+Enter sends.
      </p>
      <p v-else-if="anyDropped" class="note">
        The greyed-out messages are no longer sent to the model, to fit its context window.
      </p>

      <div
        v-for="entry in conversation?.entries"
        :key="entry.key"
        class="message"
        :class="[entry.role, { dropped: entry.dropped }]"
      >
        <details v-if="entry.thinking" class="thinking">
          <summary>{{ thinkingLabel(entry) }}</summary>
          <div class="thought">{{ entry.thinking }}</div>
        </details>
        <div v-if="entry.content" class="bubble">{{ entry.content }}</div>
        <div
          v-else-if="conversation?.waiting && isLast(entry)"
          class="bubble dots"
          role="status"
          aria-label="Waiting for the answer"
        >
          <span></span><span></span><span></span>
        </div>
        <div class="meta">
          <span>{{ timeOf(entry) }}</span>
          <span v-if="entry.model">{{ entry.model }}</span>
        </div>
      </div>

      <p v-if="conversation?.error" class="error">{{ conversation.error }}</p>
    </div>

    <form class="compose" @submit.prevent="send">
      <textarea
        v-if="conversation"
        v-model="conversation.draft"
        rows="3"
        placeholder="Message"
        aria-label="Message"
        @keydown.ctrl.enter.stop.prevent="send"
      ></textarea>
      <button
        v-if="conversation?.streaming"
        type="button"
        class="send"
        @click="stop"
      >
        Stop
      </button>
      <button v-else type="submit" class="send" :disabled="!canSend" :title="sendTitle">
        Send
      </button>
    </form>
  </div>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  height: 100%;
  min-height: 0;
}

.top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
  flex-shrink: 0;
}

.context {
  flex: 1;
  min-width: 0;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.context-placeholder {
  flex: 1;
}

.context summary {
  cursor: pointer;
}

.context p {
  margin: var(--space-2) 0 0;
  max-height: 10rem;
  overflow-y: auto;
  white-space: pre-wrap;
  color: var(--color-text-muted);
}

.small {
  padding: 4px 10px;
  font-size: 0.8rem;
  flex-shrink: 0;
  cursor: pointer;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-background-soft);
  color: var(--color-text);
}

.small:disabled,
.send:disabled {
  opacity: var(--opacity-disabled);
  cursor: default;
}

.thread {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.empty,
.note {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.message {
  display: flex;
  flex-direction: column;
  max-width: 85%;
}

.message.user {
  align-self: flex-end;
  align-items: flex-end;
}

.message.assistant {
  align-self: flex-start;
  align-items: flex-start;
}

.message.dropped {
  opacity: 0.45;
}

.bubble {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.user .bubble {
  background: var(--color-primary);
  color: var(--color-text-on-fill);
}

.assistant .bubble {
  background: var(--color-background-mute);
  color: var(--color-text);
}

.meta {
  display: flex;
  gap: var(--space-2);
  margin-top: 2px;
  font-size: 0.7rem;
  color: var(--color-text-muted);
}

.thinking {
  max-width: 100%;
  margin-bottom: var(--space-1);
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.thinking summary {
  cursor: pointer;
}

.thought {
  margin-top: var(--space-1);
  font-size: 0.75rem;
  font-style: italic;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dots {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.dots span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-muted);
  animation: wait 1.2s infinite ease-in-out;
}

.dots span:nth-child(2) {
  animation-delay: 0.2s;
}

.dots span:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes wait {
  0%,
  80%,
  100% {
    opacity: 0.25;
  }
  40% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dots span {
    animation: none;
    opacity: 0.6;
  }
}

.error {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.compose {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  flex-shrink: 0;
}

.compose textarea {
  resize: vertical;
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background-color: var(--color-background-soft);
  color: var(--color-text);
  font-family: inherit;
}

.send {
  align-self: flex-end;
  padding: 6px 18px;
  cursor: pointer;
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-primary);
  color: var(--color-text-on-fill);
  font-weight: var(--font-weight-medium);
}
</style>
