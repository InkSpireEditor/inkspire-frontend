<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, provide, readonly, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import TreeItem from './TreeItem.vue'
import Modal from './Modal.vue'
import ModelSelector from './ModelSelector.vue'
import TagEditor from './TagEditor.vue'
import Icon from './Icon.vue'
import { filesManagerService, MAX_SUMMARY_LENGTH, type FileSystemNode } from '../services/filesManager'
import { llmService } from '../services/llm'
import { useTheme } from '../services/theme'
import { useSharedFeatures } from '../services/sharedFeatures'
import { flushSave } from '../services/pendingSave'
import { useSharedFiles } from '../services/sharedFiles'
import { useSharedGit } from '../services/sharedGit'
import { useKnownTags } from '../services/sharedTags'
import { useGitActions } from '../services/gitActions'
import { changesById, marksOf } from '../services/gitMarks'
import { filterNodes, tagsOfNodes, withoutTag, withTag } from '../services/tags'
import { useRename } from '../services/rename'
import { allowsRootFiles, asSpace, SPACES, SPACE_LABELS, type Space } from '../services/spaces'
import { isLoggedIn, logout } from '../services/api'

const { toggleTheme, isDarkMode } = useTheme()
const { selectedFileId, setSelectedFile, clearSelectedFile } = useSharedFiles()
const { gitStatus, refresh: refreshGitStatus } = useSharedGit()
const gitActions = useGitActions()
// The same flag the dice button reads, kept fresh by Text.vue's own
// ensureFeaturesLoaded() -- this component only ever reads it, for the
// title-edit modal's own instruction+Generate section (frontend#30).
const {
    title: titleFeatureEnabled,
    commitMessage: commitFeatureEnabled,
    summary: summaryFeatureEnabled,
    ensureLoaded: ensureFeaturesLoaded,
} = useSharedFeatures()
const { knownTags, refreshKnownTags } = useKnownTags()
const route = useRoute()
const router = useRouter()

/** Best-effort: a stale git panel is a smaller problem than a broken action. */
const refreshGitStatusQuietly = () => {
  refreshGitStatus().catch(() => {})
}

/**
 * Tells a directory's page, if one happens to be open, that this component just
 * changed one of that directory's own files (or the directory itself) -- a change the
 * page has no way to notice through its own fetch. Carried as `detail` rather than
 * reusing the event with no directory in it that the page also dispatches after a
 * delete: without a `storyId`, a page for an unrelated directory would reload for no
 * reason. Named for the stories it was first written for; `space` says which root's
 * directory it is, and the page reads the root from its own URL.
 */
const notifyDashboard = (storyId: string | null | undefined, space: Space) => {
    if (storyId) {
        window.dispatchEvent(new CustomEvent('stories:changed', { detail: { storyId, space } }))
    }
}

/**
 * Tells the homepage, if it is open, that something in either tree was created, renamed or
 * deleted, so its counts follow. Unlike `notifyDashboard` it carries no id and fires for
 * every change, in either space.
 */
const notifyHome = () => {
    window.dispatchEvent(new Event('tree:changed'))
}

/** Which tab was open last time, so a reload comes back where it was left. */
const ACTIVE_SPACE_KEY = 'activeSpace'

// Client-side input limits, mirroring the API's. Checked here only to fail fast
// with a readable message; the backend rejects over-long input regardless.
const MAX_NAME_LENGTH = 255
// Matches inkspire_api/titles.py's own ceiling on the writer's steering.
const MAX_INSTRUCTION_LENGTH = 300

// Reactive state variables. Vue's 'ref' makes these variables reactive,
// meaning the UI will automatically update when their values change.
//
// One tree per space, so switching tabs shows what was already fetched instead of
// refetching it. The active tab is what the actions below act on.
const activeSpace = ref<Space>(asSpace(localStorage.getItem(ACTIVE_SPACE_KEY)))
const trees = ref<Record<Space, FileSystemNode[]>>({ stories: [], notes: [] })
const fetched = ref<Record<Space, boolean>>({ stories: false, notes: false })
const fileSystem = computed(() => trees.value[activeSpace.value])

/**
 * The tags chosen to filter each tab's tree by. A file shows only if it carries all of them.
 * Held per tab and not kept past a reload, so a filter is never something a writer finds
 * still on and wonders where their files went.
 */
const chosenTags = ref<Record<Space, string[]>>({ stories: [], notes: [] })
const activeChosen = computed(() => chosenTags.value[activeSpace.value])
/** The tags on any file of the tab being shown: what the filter offers. */
const availableTags = computed(() => tagsOfNodes(fileSystem.value))
/** What the tab draws: the whole tree, or what holds files with every chosen tag. */
const visibleNodes = computed(() => filterNodes(fileSystem.value, activeChosen.value))
const filtering = computed(() => activeChosen.value.length > 0)

const toggleTag = (tag: string) => {
    const chosen = chosenTags.value[activeSpace.value]
    chosenTags.value[activeSpace.value] = chosen.includes(tag) ? withoutTag(chosen, tag) : withTag(chosen, tag)
}
const clearTags = () => {
    chosenTags.value[activeSpace.value] = []
}

// A tag that was chosen and is no longer on any file (it was removed, or the file was
// deleted) is dropped, or the tree would stay empty under a filter nothing can satisfy.
watch([activeSpace, availableTags], () => {
    const chosen = chosenTags.value[activeSpace.value]
    const kept = chosen.filter((tag) => availableTags.value.includes(tag))
    if (kept.length !== chosen.length) chosenTags.value[activeSpace.value] = kept
})
const loading = ref(false)
const error = ref<string | null>(null)

// Modal State Management
const showModal = ref(false)
const modalType = ref<'create-file' | 'create-dir' | 'create-one-shot' | 'edit'>('create-file')
const modalTitle = ref('')
const modalInputName = ref('')
const modalInputContext = ref('')
const modalContextVisible = ref(false)
const targetNodeId = ref<string | null>(null)
const nodeToEdit = ref<FileSystemNode | null>(null)
/**
 * Which space the open modal's operation actually targets -- not necessarily
 * `activeSpace`, the tab the sidebar happens to be showing. Every in-tree
 * trigger (a tab's own root menu, a node's own context menu) only ever fires
 * from inside the tab matching its node's space, so `activeSpace` was a correct
 * stand-in for that until frontend#30: `Text.vue`'s title click can ask this
 * component to open the edit modal for a file while the sidebar sits on a
 * different tab entirely, and `submitModal` reading `activeSpace` there would
 * send the rename to the wrong root.
 */
const modalSpace = ref<Space>(activeSpace.value)
/** The writer's own steering for a title suggestion (frontend#30) -- local to
 *  the open modal, cleared whenever it opens; never persisted. */
const modalInstruction = ref('')
/** Whether a title suggestion is in flight for the open modal's Generate button. */
const generatingTitle = ref(false)
/** The open edit modal's file's tags, which the tag editor changes; sent with the name. */
const modalTags = ref<string[]>([])

// Confirmation Dialog State Management
const showConfirm = ref(false)
const confirmMessage = ref('')
const nodeToDelete = ref<FileSystemNode | null>(null)

// Reset Confirmation State Management
const nodeToReset = ref<FileSystemNode | null>(null)

// Error Dialog State Management
const showError = ref(false)
const errorMessage = ref('')

// Root menu open/close state
const showRootMenu = ref(false)

/**
 * What git says about the stories, by id. Only the stories tab has any: the notes are not in a
 * repository. Read from the shared status, which this component asks for once it is mounted and
 * which a save, a create, a rename and a delete keep fresh.
 */
const marks = computed(() => (activeSpace.value === 'stories' ? marksOf(gitStatus.value) : new Map()))
const changes = computed(() =>
    activeSpace.value === 'stories' ? changesById(gitStatus.value) : new Map(),
)

/** The ids of the files whose Commit entry is running: asking for a message, then committing. */
const committing = ref(new Set<string>())

/** The ids of the files whose Summarise entry is running. */
const summarising = ref(new Set<string>())

// 'provide' allows us to share state and methods with all descendant components 
// (like TreeItem) without having to pass props through every level of the tree.
provide('treeContext', {
  space: readonly(activeSpace), // Which root the node is in, which decides its icon
  filtering: readonly(filtering), // Whether a tag filter is on, which keeps directories open
  marks, // The dot of each changed file and story; the notes are not in git, so none there
  changes, // The change of each changed file, for what its menu offers
  canCommit: commitFeatureEnabled, // Whether a file's menu offers Commit: a small model proposes the message
  committing: readonly(committing), // The ids of the files being committed from their menu
  canSummarise: summaryFeatureEnabled, // Whether a file's menu offers Summarise
  summarising: readonly(summarising), // The ids of the files being summarised from their menu
  onAction: (action: string, node: FileSystemNode | null, parentId: string | null = null) => handleNodeAction(action, node, parentId)
})

/**
 * Fetches one space's tree from the backend: one request for the whole root, each
 * directory carrying the files in it.
 *
 * The response is already in the order to draw — a story's chapters in `story.yaml`
 * order, everything else by name — so nothing is sorted here. Directories come before
 * the files at the root, which is the one arrangement the API does not decide.
 *
 * Both spaces answer the same shape, so this reads either one.
 *
 * `silent` skips the loading flag: a refresh after an action (create, rename, delete)
 * has a tree already on screen, and flipping `loading` swaps the whole `<ul>` out for
 * the "Loading..." div, unmounting every TreeItem -- which resets each one's own
 * `isOpen` back to closed. Only the first fetch of a space, with nothing to show yet,
 * needs it.
 */
const fetchTree = async (space: Space, { silent = false }: { silent?: boolean } = {}) => {
  if (!isLoggedIn()) return

  if (!silent) loading.value = true
  try {
    const response = await filesManagerService.getTree(space)

    const dirs: FileSystemNode[] = (response.dirs || []).map((dir) => ({
      id: dir.id,
      name: dir.name,
      type: 'D',
      summary: dir.summary,
      children: dir.files.map((file) => ({
        id: file.id,
        name: file.name,
        type: 'F' as const,
        status: file.status,
        tags: file.tags ?? [],
        parentId: dir.id,
      })),
    }))

    const rootFiles: FileSystemNode[] = (response.files || []).map((file) => ({
      id: file.id,
      name: file.name,
      type: 'F',
      status: file.status,
      tags: file.tags ?? [],
    }))

    trees.value[space] = [...dirs, ...rootFiles]
    fetched.value[space] = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Unknown error'
  } finally {
    if (!silent) loading.value = false
  }
}

/**
 * Shows a space, fetching its tree the first time it is opened.
 * The selection is left alone: a file stays open while the other tab is read.
 */
const selectSpace = (space: Space) => {
  activeSpace.value = space
  localStorage.setItem(ACTIVE_SPACE_KEY, space)
  error.value = null
  if (!fetched.value[space]) fetchTree(space)
}

/**
 * Handles actions triggered from the root menu (e.g., create file/dir at root, logout).
 * @param action The action identifier string.
 */
const handleRootAction = (action: string) => {
    showRootMenu.value = false
    if (action === 'create-file') {
        openModal('create-file', null)
    } else if (action === 'create-one-shot') {
        openModal('create-one-shot', null)
    } else if (action === 'create-dir') {
        openModal('create-dir', null)
    } else if (action === 'logout') {
        handleLogout()
    }
}

/**
 * Closes the root menu on any click landing outside its trigger. Registered as a
 * document listener while the menu is open. TreeItem solves the same problem for
 * per-node menus with the v-click-outside directive.
 */
const closeRootMenu = (e: MouseEvent) => {
    const trigger = document.querySelector('.root-menu-trigger')
    if (trigger && !trigger.contains(e.target as Node)) {
        showRootMenu.value = false
    }
}

/**
 * Handles actions specific to a tree node (e.g., edit, delete, create child).
 * @param action The action identifier.
 * @param node The context node.
 * @param parentId Optional parent ID for creation actions.
 */
const handleNodeAction = (action: string, node: FileSystemNode | null, parentId: string | null = null) => {
    if (action === 'create-file') {
        openModal('create-file', parentId) // parentId comes from the directory node
    } else if (action === 'edit' && node) {
        openModal('edit', node.id, node)
    } else if (action === 'delete' && node) {
        nodeToDelete.value = node
        confirmMessage.value = `Are you sure you want to delete "${node.name}"?`
        showConfirm.value = true
    } else if (action === 'stage' && node) {
        runFileAction(() => gitActions.stage({ files: [node.id] }), 'Stage failed')
    } else if (action === 'unstage' && node) {
        runFileAction(() => gitActions.unstage({ files: [node.id] }), 'Unstage failed')
    } else if (action === 'reset' && node) {
        nodeToReset.value = node
        showResetConfirm.value = true
    } else if (action === 'commit' && node) {
        commitFile(node)
    } else if (action === 'summarise' && node) {
        summariseFile(node)
    }
}

const showResetConfirm = ref(false)

/** Runs one action from a file's menu and shows its failure in the error dialog. */
const runFileAction = async (action: () => Promise<unknown>, fallback: string) => {
    if (!isLoggedIn()) return
    try {
        await action()
    } catch (e) {
        errorMessage.value = e instanceof Error ? e.message : fallback
        showError.value = true
    }
}

/**
 * Commits one file alone with the message the small model proposes (frontend#58): no dialog,
 * and nothing is pushed. Its row's dot pulses while it runs.
 */
const commitFile = async (node: FileSystemNode) => {
    committing.value = new Set(committing.value).add(node.id)
    try {
        await runFileAction(() => gitActions.commitFile(node.id), 'Commit failed')
    } finally {
        const left = new Set(committing.value)
        left.delete(node.id)
        committing.value = left
    }
}

/**
 * Has the small model rewrite a file's header summary (frontend#60), saving it first if
 * the editor has it open. Its row's dot pulses while it runs. The summary is written into
 * the file, so the pages showing it and the git marks are told.
 */
const summariseFile = async (node: FileSystemNode) => {
    const space = activeSpace.value
    summarising.value = new Set(summarising.value).add(node.id)
    try {
        await runFileAction(async () => {
            if (!(await flushSave(space, node.id))) {
                throw new Error('Could not save the file before summarising.')
            }
            await llmService.summarise(space, node.id)
            notifyDashboard(node.parentId, space)
            notifyHome()
            if (space === 'stories') refreshGitStatusQuietly()
        }, 'Summarise failed')
    } finally {
        const left = new Set(summarising.value)
        left.delete(node.id)
        summarising.value = left
    }
}

/** Discards the file's changes since the last commit, after the writer confirmed it. */
const confirmReset = async () => {
    const node = nodeToReset.value
    showResetConfirm.value = false
    if (!node) return
    await runFileAction(() => gitActions.reset({ files: [node.id] }), 'Reset failed')
}

/**
 * Opens the modal dialog for file/directory operations.
 * @param type The type of operation (create-file, create-dir, edit).
 * @param targetId The ID of the target directory (for creation) or node (for edit).
 * @param node The node object if editing.
 * @param space Which root this operation targets. Defaults to the active tab,
 *   correct for every in-tree trigger; `handleEditTitleRequest` below passes the
 *   file's own space explicitly, since the sidebar's active tab may disagree.
 */
const openModal = (
    type: 'create-file' | 'create-dir' | 'create-one-shot' | 'edit',
    targetId: string | null,
    node: FileSystemNode | null = null,
    space: Space = activeSpace.value,
) => {
    modalType.value = type
    targetNodeId.value = targetId
    nodeToEdit.value = node
    modalSpace.value = space
    modalInputName.value = node ? node.name : ''
    modalInputContext.value = ''
    modalInstruction.value = ''
    modalTags.value = node?.type === 'F' ? [...(node.tags ?? [])] : []

    if (type === 'create-file') {
        modalTitle.value = 'Create New File'
        modalContextVisible.value = false
    } else if (type === 'create-one-shot') {
        // A one-shot's summary lives in its own header, written later -- same as a
        // chapter, which is asked for a name alone at creation too.
        modalTitle.value = 'Create One-Shot'
        modalContextVisible.value = false
    } else if (type === 'create-dir') {
        modalTitle.value = 'Create New Directory'
        modalContextVisible.value = true
    } else if (type === 'edit') {
        modalTitle.value =
            node?.type === 'D' ? 'Edit Directory' : space === 'stories' ? 'Edit Title' : 'Edit File'
        modalContextVisible.value = node?.type === 'D'
        // The tree already carries a directory's summary, so editing one fetches nothing.
        modalInputContext.value = node?.type === 'D' ? node.summary || '' : ''
    }

    showModal.value = true
}

/**
 * Whether the open modal should offer the instruction+Generate section
 * (frontend#30): editing a stories-space file -- a chapter or a one-shot, never
 * a directory -- with the server's small model configured. The same
 * `titleFeatureEnabled` flag the dice button reads.
 */
/** Whether the open modal edits a file, which is what has tags to change. */
const showTagsField = computed(() => modalType.value === 'edit' && nodeToEdit.value?.type === 'F')

const showTitleAssist = computed(
    () =>
        modalType.value === 'edit' &&
        modalSpace.value === 'stories' &&
        nodeToEdit.value?.type !== 'D' &&
        titleFeatureEnabled.value,
)

/**
 * Asks the configured small model for a title and fills the modal's own name
 * field with it, for review -- never applies anything itself, unlike the dice
 * button's own immediate-apply path. A failure shows its real message, the same
 * way `Text.vue`'s own dice-button handler does, rather than this modal's
 * generic "Operation failed".
 */
const generateTitle = async () => {
    if (!nodeToEdit.value || generatingTitle.value) return
    generatingTitle.value = true
    try {
        modalInputName.value = await llmService.suggestTitle(
            nodeToEdit.value.id,
            modalInstruction.value || undefined,
        )
    } catch (e) {
        errorMessage.value = e instanceof Error ? e.message : 'Could not generate a title'
        showError.value = true
    } finally {
        generatingTitle.value = false
    }
}

/**
 * `Text.vue`'s title click (frontend#30): opens this component's own edit modal
 * for the file it names, rather than a second modal living there. The synthetic
 * node carries only what the edit-file path actually reads -- no tree search
 * needed to find a "real" one.
 */
const handleEditTitleRequest = (event: Event) => {
    const { space, id, name, tags, parentId } = (event as CustomEvent).detail
    openModal('edit', id, { id, name, type: 'F', tags, parentId }, space)
}

/**
 * Renames a file, and follows it to its new id -- `useRename` (`services/rename.ts`)
 * has the rule and why it exists; `Text.vue`'s title-proposal button (frontend#30)
 * shares the same implementation rather than a second copy of it.
 */
const rename = useRename()
const renameFile = async (space: Space, node: FileSystemNode, name: string, tags?: string[]) => {
    await rename(space, node.id, name, tags)
}

/**
 * Submits the modal form to perform the requested operation (create/edit).
 */
const submitModal = async () => {
    const name = modalInputName.value.trim()
    if (!name) {
        errorMessage.value = 'Name cannot be empty.'
        showError.value = true
        return
    }
    if (name.length > MAX_NAME_LENGTH) {
        errorMessage.value = `Name must be ${MAX_NAME_LENGTH} characters or fewer.`
        showError.value = true
        return
    }
    if (modalContextVisible.value && modalInputContext.value.length > MAX_SUMMARY_LENGTH) {
        errorMessage.value = `Context/summary must be ${MAX_SUMMARY_LENGTH} characters or fewer.`
        showError.value = true
        return
    }

    if (!isLoggedIn()) return

    try {
        // Not `activeSpace`: the modal's own operation targets whichever space it
        // was opened for, which can differ from the sidebar's active tab when the
        // open happened from `Text.vue`'s title click rather than from the tree
        // itself (frontend#30) -- see `openModal`'s own docstring.
        const space = modalSpace.value
        if (modalType.value === 'create-file') {
            const created = await filesManagerService.addFile(space, name, targetNodeId.value)
            // A new file is opened by routing to it, the same way TreeItem's own row
            // does (frontend#31) -- EditorRoute then sets the shared selection itself
            // from the route params. One in a directory has the directory in its URL;
            // one outside any (a one-shot, a note at the root) does not.
            if (created.dir !== null) {
                router.push({ name: 'write', params: { space, id: created.dir, fileId: created.id } })
            } else {
                router.push({ name: 'write-root', params: { space, fileId: created.id } })
            }
        } else if (modalType.value === 'create-one-shot') {
            const created = await filesManagerService.addFile(space, name, null)
            router.push({ name: 'write-root', params: { space, fileId: created.id } })
        } else if (modalType.value === 'create-dir') {
            await filesManagerService.addDir(space, name, modalInputContext.value)
        } else if (modalType.value === 'edit' && nodeToEdit.value) {
            if (nodeToEdit.value.type === 'D') {
                await filesManagerService.editDir(space, nodeToEdit.value.id, name, modalInputContext.value)
            } else {
                // Tags go in the same request as the name, and only when they changed.
                const before = nodeToEdit.value.tags ?? []
                const changed =
                    before.length !== modalTags.value.length ||
                    before.some((tag, index) => tag !== modalTags.value[index])
                await renameFile(space, nodeToEdit.value, name, changed ? modalTags.value : undefined)
            }
        }
        
        showModal.value = false
        fetchTree(space, { silent: true }) // Refresh tree without folding it
        notifyHome()
        if (space === 'stories') refreshGitStatusQuietly()
        const storyId =
            modalType.value === 'create-file'
                ? targetNodeId.value
                : modalType.value === 'edit' && nodeToEdit.value
                  ? nodeToEdit.value.type === 'D'
                      ? nodeToEdit.value.id
                      : nodeToEdit.value.parentId
                  : null
        notifyDashboard(storyId, space)
    } catch (e) {
        errorMessage.value = 'Operation failed'
        showError.value = true
        console.error(e)
    }
}

/**
 * Confirms and executes the deletion of a file. A directory is deleted from its own page
 * (`DashboardView.vue`), which can name what is in the way, so the menu offers it nowhere.
 */
const confirmDelete = async () => {
    if (!isLoggedIn() || !nodeToDelete.value) return

    const space = activeSpace.value
    const deletedNode = nodeToDelete.value
    try {
        if (selectedFileId.value === deletedNode.id) {
            clearSelectedFile()
        }
        // A file deleted while its own write route is open leaves that route
        // pointing at an id the API no longer has -- clearing the selection above
        // does not move the editor off that URL, so this does, the same way
        // renameFile above follows a rename to its new id instead of away. A file
        // in a directory goes back to the directory's page, one outside any to home.
        if (route.name === 'write' && route.params.fileId === deletedNode.id) {
            router.push({
                name: 'dashboard',
                params: { space: route.params.space, id: route.params.id },
            })
        } else if (route.name === 'write-root' && route.params.fileId === deletedNode.id) {
            router.push({ name: 'home' })
        }
        await filesManagerService.delFile(space, deletedNode.id)
        showConfirm.value = false
        fetchTree(space, { silent: true })
        notifyHome()
        if (space === 'stories') refreshGitStatusQuietly()
        notifyDashboard(deletedNode.parentId, space)
    } catch (e) {
        errorMessage.value = 'Delete failed'
        showError.value = true
        console.error(e)
    }
}

/** The "INKSPIRE" title: back to the homepage, with no file selected in the tree. */
const goHome = () => {
    clearSelectedFile()
    router.push({ name: 'home' }).catch(() => {})
}

/**
 * Logs the user out: clears the token, resets selection state, and returns
 * to the login screen via the reactive auth:expired event in App.vue.
 */
const handleLogout = async () => {
    await logout()
    clearSelectedFile()
}

/**
 * 'stories:changed' also fires for changes this component made itself --
 * `notifyDashboard` dispatches it with a `storyId` right after this component's own
 * `fetchTree` call above, so the refetch here is a harmless repeat in that case. The
 * case this listener exists for is DashboardView.vue's dispatch after deleting a
 * directory or editing its text: a change to a tree this component did not make and
 * so cannot refresh through its own fetchTree calls. The event's `space` says which
 * tree (the stories when it names none), and it is fetched again even if that
 * space's tab is not the one open.
 */
const handleStoriesChanged = (event: Event) => {
    const space = (event as CustomEvent<{ space?: Space }>).detail?.space ?? 'stories'
    fetchTree(space, { silent: true })
}

onMounted(() => {
    fetchTree(activeSpace.value)
    // The dots need the status before any dashboard has asked for it.
    refreshGitStatusQuietly()
    // Whether a file's menu offers Commit. A failure leaves it off.
    ensureFeaturesLoaded().catch(() => {})
    document.addEventListener('click', closeRootMenu)
    window.addEventListener('stories:changed', handleStoriesChanged)
    window.addEventListener('text:edit-title', handleEditTitleRequest)
})

onUnmounted(() => {
    document.removeEventListener('click', closeRootMenu)
    window.removeEventListener('stories:changed', handleStoriesChanged)
    window.removeEventListener('text:edit-title', handleEditTitleRequest)
})
</script>

<template>
  <div class="file-system-container">
    <div class="title-bar">
      <a class="title" href="/" @click.prevent="goHome">INKSPIRE</a>
      <div class="actions">
        <button class="icon-btn" @click="toggleTheme" title="Toggle Theme" aria-label="Toggle Theme">
          <Icon :name="isDarkMode() ? 'sun' : 'moon'" />
        </button>
        <!-- Root Menu -->
        <div class="root-menu-trigger">
            <button
              class="icon-btn"
              title="Menu"
              aria-label="Menu"
              @click.stop="showRootMenu = !showRootMenu"
            >
              <Icon name="more" />
            </button>
            <div class="root-menu" v-show="showRootMenu">
                <!-- A chapter belongs to a story, so a generic "New File" has no
                     meaning at the root of that space -- a one-shot is what a loose
                     file there is called, and gets its own, differently-worded entry. -->
                <div v-if="allowsRootFiles(activeSpace)" @click="handleRootAction('create-file')">New File</div>
                <div v-if="activeSpace === 'stories'" @click="handleRootAction('create-one-shot')">New One-Shot</div>
                <div @click="handleRootAction('create-dir')">
                  {{ activeSpace === 'stories' ? 'New Story' : 'New Directory' }}
                </div>
                <div @click="handleRootAction('logout')">Logout</div>
            </div>
        </div>
      </div>
    </div>

    <!-- One tab per root: the stories, and everything that is not a novel. -->
    <div class="space-tabs" role="tablist">
      <button
        v-for="space in SPACES"
        :key="space"
        class="space-tab"
        role="tab"
        :class="{ active: space === activeSpace }"
        :aria-selected="space === activeSpace"
        @click="selectSpace(space)"
      >{{ SPACE_LABELS[space] }}</button>
    </div>

    <div v-if="availableTags.length > 0" class="tag-filter" role="group" aria-label="Filter by tags">
      <button
        v-for="tag in availableTags"
        :key="tag"
        type="button"
        class="tag-chip"
        :class="{ on: activeChosen.includes(tag) }"
        :aria-pressed="activeChosen.includes(tag)"
        @click="toggleTag(tag)"
      >{{ tag }}</button>
      <button v-if="filtering" type="button" class="tag-clear" @click="clearTags">Clear</button>
    </div>

    <div class="tree-content" v-if="loading">Loading...</div>
    <div class="tree-content" v-else-if="error">{{ error }}</div>
    <ul class="tree-content" v-else>
      <!-- Recursively render the tree using TreeItem component -->
      <TreeItem
        v-for="node in visibleNodes"
        :key="node.id"
        :node="node"
        :level="0"
      />
      <li v-if="filtering && visibleNodes.length === 0" class="tree-empty">
        No file carries all of these tags.
      </li>
    </ul>

    <!-- Unified Modal for Forms -->
    <Modal
      :show="showModal"
      :title="modalTitle"
      :confirm-disabled="generatingTitle"
      @close="showModal = false"
      @confirm="submitModal"
    >
      <div class="form-group">
        <label>Name:</label>
        <input v-model="modalInputName" placeholder="Enter name" @keyup.enter="submitModal" />
      </div>
      <div v-if="modalContextVisible" class="form-group">
        <label>Context/Summary:</label>
        <textarea v-model="modalInputContext" placeholder="Enter context" rows="3"></textarea>
      </div>
      <div v-if="showTagsField" class="form-group" @focusin="refreshKnownTags">
        <label>Tags:</label>
        <TagEditor
          :tags="modalTags"
          :suggestions="knownTags"
          @change="(tags) => (modalTags = tags)"
        />
      </div>
      <!-- Instruction + Generate (frontend#30): only while editing a stories-space
           file, and only once the server has a small model configured. -->
      <div v-if="showTitleAssist" class="form-group">
        <label>Instruction (optional):</label>
        <textarea
          v-model="modalInstruction"
          placeholder="e.g. make it more ominous"
          rows="2"
          :maxlength="MAX_INSTRUCTION_LENGTH"
        ></textarea>
        <button
          type="button"
          class="generate-btn"
          :disabled="generatingTitle"
          @click="generateTitle"
        >
          <Icon name="dice" /> {{ generatingTitle ? 'Asking…' : 'Generate' }}
        </button>
      </div>
    </Modal>

    <!-- Unified Modal for Confirmation -->
    <Modal 
      :show="showConfirm"
      title="Confirm Action"
      confirm-text="Delete"
      :is-danger="true"
      @close="showConfirm = false"
      @confirm="confirmDelete"
    >
      <p>{{ confirmMessage }}</p>
    </Modal>

    <Modal
      :show="showResetConfirm"
      title="Discard changes"
      confirm-text="Discard"
      :is-danger="true"
      @close="showResetConfirm = false"
      @confirm="confirmReset"
    >
      <p>
        Discard the changes to "{{ nodeToReset?.name }}" since the last commit? The text goes
        back to what was committed, and this cannot be undone.
      </p>
    </Modal>

    <!-- Error Dialog -->
    <Modal
      :show="showError"
      title="Error"
      confirm-text="OK"
      hide-cancel
      @close="showError = false"
      @confirm="showError = false"
    >
      <p>{{ errorMessage }}</p>
    </Modal>

    <ModelSelector />
  </div>
</template>

<style scoped>
.file-system-container {
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: var(--color-panel);
}

.space-tabs {
  display: flex;
  border-bottom: 1px solid var(--color-divider);
  background-color: var(--color-panel);
}

.space-tab {
  flex: 1;
  padding: var(--space-2) 0;
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--color-text);
  font-size: 0.85rem;
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition: var(--transition);
}

.space-tab:hover {
  background-color: var(--color-background-mute);
}

.space-tab.active {
  color: var(--color-primary);
  border-bottom-color: var(--color-primary);
}

.space-tab:focus-visible {
  outline: var(--focus-ring);
  outline-offset: -2px;
}

.title-bar {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  height: 48px;
  padding: 0 8px 0 16px;
  border-bottom: 1px solid var(--color-divider);
  background-color: var(--color-panel);
  position: relative;
}

.title-bar .title {
  color: var(--color-text);
  font-weight: var(--font-weight-bold);
  text-decoration: none;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  border-radius: var(--radius-sm);
}

.title-bar .title:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

.icon-btn {
    background: none;
    border: none;
    cursor: pointer;
    font-size: 1.2rem;
    color: var(--color-text);
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-sm);
    transition: background-color var(--transition), color var(--transition);
}

.icon-btn:hover {
    background-color: var(--color-background-mute);
}

.icon-btn:focus-visible {
    outline: none;
    box-shadow: var(--focus-ring);
}

.root-menu-trigger {
    position: relative;
}

.root-menu {
    position: absolute;
    right: 0;
    top: 100%;
    margin-top: var(--space-1);
    background: var(--color-background);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    min-width: 150px;
    box-shadow: var(--shadow-strong);
    z-index: 200;
    overflow: hidden;
    padding: var(--space-1);
}

.root-menu div {
    padding: 10px;
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition: background-color var(--transition);
}
.root-menu div:hover {
    background-color: var(--color-background-mute);
}

.tag-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--color-divider);
}

.tag-chip,
.tag-clear {
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-background-mute);
  color: var(--color-text);
  font: inherit;
  font-size: 0.8rem;
  line-height: 1.6;
  cursor: pointer;
}

.tag-chip.on {
  background: var(--color-primary-soft);
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.tag-clear {
  background: none;
  border-style: dashed;
  color: var(--color-text-muted);
}

.tag-chip:hover,
.tag-clear:hover {
  border-color: var(--color-border-hover);
}

.tag-chip:focus-visible,
.tag-clear:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.tree-empty {
  list-style: none;
  padding: var(--space-3);
  color: var(--color-text-muted);
  font-size: 0.85rem;
}

.tree-content {
  flex: 1;
  overflow-y: auto;
  padding: 0;
  margin: 0;
}

/* The title-edit modal's Generate button (frontend#30) -- small and
   right-aligned under its own textarea, not styled like the modal's own
   Cancel/Rename pair below it. */
.generate-btn {
  align-self: flex-end;
  margin-top: var(--space-1);
  padding: 6px 12px;
  cursor: pointer;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-background-soft);
  color: var(--color-text);
  font-size: 0.9rem;
  transition: background-color var(--transition), border-color var(--transition);
}

.generate-btn:hover:not(:disabled) {
  border-color: var(--color-border-hover);
}

.generate-btn:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

/* A phone (frontend#54): a button a finger can hit. */
@media (max-width: 640px) {
    .icon-btn {
        width: 40px;
        height: 40px;
    }
}
</style>
