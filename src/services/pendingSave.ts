import type { Space } from './spaces'

/**
 * The open file's save, for an action elsewhere on the page that reads the file from disk.
 * `Text.vue` saves about a second after the last keystroke; a commit from the sidebar's menu
 * (frontend#58) or a pull has to wait for that save, or it misses what was just typed.
 */
interface Registered {
  space: Space
  id: string
  save: () => Promise<boolean>
}

let registered: Registered | null = null

/**
 * Registers the save of the file the editor has open, replacing any earlier one. Answers a
 * function that removes it again, if it is still the one registered.
 */
export function registerSave(space: Space, id: string, save: () => Promise<boolean>): () => void {
  const entry = { space, id, save }
  registered = entry
  return () => {
    if (registered === entry) registered = null
  }
}

/**
 * Saves the file if the editor has it open, answering whether what is on screen is now on
 * disk. Answers `true` when no editor has that file open: there is nothing pending to save.
 */
export async function flushSave(space: Space, id: string): Promise<boolean> {
  if (!registered || registered.space !== space || registered.id !== id) return true
  return registered.save()
}

/** Saves whatever file the editor has open; `true` when none is open. */
export async function flushOpenSave(): Promise<boolean> {
  return registered ? registered.save() : true
}
