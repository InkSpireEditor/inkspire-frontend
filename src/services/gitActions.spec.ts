import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { gitService, type GitStatus } from './git'
import { useGitActions, SAVE_BEFORE_COMMIT_FAILED, SAVE_BEFORE_PULL_FAILED } from './gitActions'
import { registerSave } from './pendingSave'
import { resetSharedGit, useSharedGit } from './sharedGit'

const STATUS: GitStatus = {
  branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0,
  fetched: false, clean: true, changes: [],
}

describe('useGitActions', () => {
  let unregister: (() => void) | null = null

  beforeEach(() => {
    resetSharedGit()
    vi.spyOn(gitService, 'proposeMessage').mockResolvedValue('Updated: chapter 2 of Example Story')
    vi.spyOn(gitService, 'commit').mockResolvedValue({
      ...STATUS, sha: 'abc123', message: 'Updated: chapter 2 of Example Story', committed: [],
    })
    vi.spyOn(gitService, 'pull').mockResolvedValue(STATUS)
  })

  afterEach(() => {
    unregister?.()
    unregister = null
    vi.restoreAllMocks()
  })

  describe('commitFile', () => {
    it('saves the open file first, then asks about it alone and commits it alone', async () => {
      const order: string[] = []
      unregister = registerSave('stories', 'c1', async () => {
        order.push('save')
        return true
      })
      vi.mocked(gitService.proposeMessage).mockImplementation(async () => {
        order.push('propose')
        return 'Updated: chapter 2 of Example Story'
      })

      await useGitActions().commitFile('c1')

      expect(order).toEqual(['save', 'propose'])
      expect(gitService.proposeMessage).toHaveBeenCalledWith(undefined, undefined, ['c1'])
      expect(gitService.commit).toHaveBeenCalledWith('Updated: chapter 2 of Example Story', ['c1'])
      expect(useSharedGit().gitStatus.value?.ahead).toBe(1)
    })

    it("does not save a file the editor does not have open", async () => {
      const save = vi.fn().mockResolvedValue(true)
      unregister = registerSave('stories', 'other', save)

      await useGitActions().commitFile('c1')

      expect(save).not.toHaveBeenCalled()
      expect(gitService.commit).toHaveBeenCalled()
    })

    it('sends nothing when the save fails', async () => {
      unregister = registerSave('stories', 'c1', async () => false)

      await expect(useGitActions().commitFile('c1')).rejects.toThrow(SAVE_BEFORE_COMMIT_FAILED)
      expect(gitService.proposeMessage).not.toHaveBeenCalled()
      expect(gitService.commit).not.toHaveBeenCalled()
    })
  })

  describe('pull', () => {
    it('is busy while it runs, and tells the page what may have changed', async () => {
      const events: string[] = []
      const record = (event: Event) => events.push(event.type)
      for (const type of ['tree:changed', 'stories:changed', 'git:pulled']) {
        window.addEventListener(type, record)
      }
      const { busy } = useSharedGit()
      const running = useGitActions().pull()
      expect(busy.value).toBe(true)

      await running

      expect(busy.value).toBe(false)
      expect(events).toEqual(['tree:changed', 'stories:changed', 'git:pulled'])
      for (const type of ['tree:changed', 'stories:changed', 'git:pulled']) {
        window.removeEventListener(type, record)
      }
    })

    it('sends nothing when the save of the open file fails', async () => {
      unregister = registerSave('notes', 'n1', async () => false)

      await expect(useGitActions().pull()).rejects.toThrow(SAVE_BEFORE_PULL_FAILED)
      expect(gitService.pull).not.toHaveBeenCalled()
      expect(useSharedGit().busy.value).toBe(false)
    })
  })
})
