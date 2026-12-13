import { ref } from 'vue'
import { llmService } from './llm'

/**
 * Module-level singleton: which optional, small-model-backed features this
 * installation offers -- `title` (frontend#30), `commitMessage` (frontend#56) and `summary`
 * (frontend#60).
 * Shared by importing this module rather than through a store, the way
 * `sharedSettings` is.
 *
 * Unlike `sharedSettings`, nothing here is persisted: this is the server's own
 * answer about itself, not a writer's preference, so there is nothing to
 * remember between sessions and nothing a reload should keep.
 */
const title = ref(false)
/** Whether the commit dialog can propose a message. */
const commitMessage = ref(false)
/** Whether a file's menu can ask for a new summary. */
const summary = ref(false)
/** Whether `ensureLoaded` has already run once. */
const loaded = ref(false)

/**
 * Loads the server's features once. Safe to call from every component that
 * might mount first -- only the first call does anything.
 */
async function ensureLoaded(): Promise<void> {
  if (loaded.value) return
  const features = await llmService.getFeatures()
  title.value = features.title
  commitMessage.value = features.commit_message
  summary.value = features.summary
  loaded.value = true
}

/** Clears everything. Used by tests to isolate the shared singleton. */
export function resetSharedFeatures() {
  title.value = false
  commitMessage.value = false
  summary.value = false
  loaded.value = false
}

export const useSharedFeatures = () => ({
  title,
  commitMessage,
  summary,
  loaded,
  ensureLoaded,
})
