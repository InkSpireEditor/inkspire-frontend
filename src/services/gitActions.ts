import { gitService, type GitSelection, type GitStatus } from './git';
import { selectChanges, resettable } from './gitMarks';
import { useSharedGit } from './sharedGit';
import { flushOpenSave, flushSave } from './pendingSave';

export const SAVE_BEFORE_COMMIT_FAILED = 'Could not save the file before committing.';
export const SAVE_BEFORE_PULL_FAILED = 'Could not save the open file before pulling.';

/**
 * Stage, unstage, reset, commit one file, push and pull, with what each one has to tell the
 * rest of the page. One implementation for the sidebar's file menu, the homepage's panel, a
 * story's panel and the editor. A failure is thrown, for the caller to show.
 */
export function useGitActions() {
    const { gitStatus, busy, setStatus } = useSharedGit();

    const stage = async (selection: GitSelection = {}): Promise<GitStatus> => {
        const status = await gitService.stage(selection);
        setStatus(status);
        return status;
    };

    const unstage = async (selection: GitSelection = {}): Promise<GitStatus> => {
        const status = await gitService.unstage(selection);
        setStatus(status);
        return status;
    };

    /**
     * Discards the selected changes to files the last commit has. A reset can bring back a
     * deleted chapter and changes the text of an open one, so it tells the tree and the
     * homepage (`tree:changed`), each affected story's page (`stories:changed`) and the
     * editor, which has to reload the file and drop what it had pending (`git:reset`, with
     * the ids). What is told is read from the status as it was before the call.
     */
    const reset = async (selection: GitSelection = {}): Promise<GitStatus> => {
        const affected = selectChanges(gitStatus.value, selection).filter(resettable);
        const status = await gitService.reset(selection);
        setStatus(status);

        const ids = affected.flatMap((change) => (change.id ? [change.id] : []));
        const stories = new Set(affected.flatMap((change) => (change.dir ? [change.dir] : [])));
        window.dispatchEvent(new Event('tree:changed'));
        for (const storyId of stories) {
            window.dispatchEvent(
                new CustomEvent('stories:changed', { detail: { storyId, space: 'stories' } }),
            );
        }
        window.dispatchEvent(new CustomEvent('git:reset', { detail: { ids } }));
        return status;
    };

    /**
     * Commits one chapter or one-shot alone, with the message the small model proposes for it
     * (frontend#58). Saves it first if the editor has it open. Whatever else is staged stays
     * staged and is not in the commit. Pushes nothing.
     */
    const commitFile = async (id: string): Promise<GitStatus> => {
        if (!(await flushSave('stories', id))) throw new Error(SAVE_BEFORE_COMMIT_FAILED);
        const message = await gitService.proposeMessage(undefined, undefined, [id]);
        const status = await gitService.commit(message, [id]);
        setStatus(status);
        window.dispatchEvent(new Event('tree:changed'));
        return status;
    };

    /** Pushes the branch. `busy` is set while it runs. */
    const push = async (): Promise<GitStatus> => {
        busy.value = true;
        try {
            const status = await gitService.push();
            setStatus(status);
            return status;
        } finally {
            busy.value = false;
        }
    };

    /**
     * Saves the open file, then fast-forwards onto the upstream. A pull can add, change or
     * remove any file, so it tells the homepage (`tree:changed`), the sidebar, which reads the
     * stories' tree again (`stories:changed` naming no story), and the editor, which reads its
     * file again (`git:pulled`). `busy` is set while it runs.
     */
    const pull = async (): Promise<GitStatus> => {
        busy.value = true;
        try {
            if (!(await flushOpenSave())) throw new Error(SAVE_BEFORE_PULL_FAILED);
            const status = await gitService.pull();
            setStatus(status);
            window.dispatchEvent(new Event('tree:changed'));
            window.dispatchEvent(new CustomEvent('stories:changed', { detail: { space: 'stories' } }));
            window.dispatchEvent(new Event('git:pulled'));
            return status;
        } finally {
            busy.value = false;
        }
    };

    return { stage, unstage, reset, commitFile, push, pull };
}
