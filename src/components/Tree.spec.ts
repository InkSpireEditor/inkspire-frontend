import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import Tree from './Tree.vue'
import TreeItem from './TreeItem.vue'
import Modal from './Modal.vue'
import TagEditor from './TagEditor.vue'
import { filesManagerService, type FileSystemNode, type TreeApiResponse } from '../services/filesManager'
import { llmService } from '../services/llm'
import { modelService } from '../services/model'
import { gitService } from '../services/git'
import { registerSave } from '../services/pendingSave'
import { useSharedFeatures, resetSharedFeatures } from '../services/sharedFeatures'
import { useSharedFiles } from '../services/sharedFiles'
import { resetSharedGit } from '../services/sharedGit'

// Tree and TreeItem both reach for the router unconditionally; without this,
// mounting a real tree crashes the moment a story row is clicked.
const mockReplace = vi.fn().mockResolvedValue(undefined)
const mockPush = vi.fn().mockResolvedValue(undefined)
const mockRoute = { name: 'home', params: {} as Record<string, string> }
vi.mock('vue-router', () => ({
    useRouter: () => ({ push: mockPush, replace: mockReplace }),
    useRoute: () => mockRoute
}))

// Helper to mount the component
function mountTree() {
    return mount(Tree, {
        global: {
            stubs: { teleport: true }
        }
    })
}

/** A root-menu entry by the text on it, since which entries there are depends on the tab. */
function rootMenuItem(wrapper: ReturnType<typeof mountTree>, label: string) {
    return wrapper.findAll('.root-menu div').find(d => d.text() === label)
}

/** Opens a tab by its label. */
async function openTab(wrapper: ReturnType<typeof mountTree>, label: string) {
    const tab = wrapper.findAll('.space-tab').find(t => t.text() === label)
    await tab?.trigger('click')
    await flushPromises()
    return tab
}

describe('Tree.vue', () => {

    beforeEach(() => {
        vi.restoreAllMocks() // Restore original implementations
        vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        document.cookie = 'auth_status=; Path=/; Max-Age=0'
        document.cookie = 'auth_status=1; Path=/'
        // Which tab was last open is remembered, so it must not leak between tests.
        localStorage.clear()
        useSharedFiles().clearSelectedFile()
        resetSharedGit()
        // Off by default -- the instruction+Generate tests below turn it on.
        resetSharedFeatures()

        // Spy on all service methods
        vi.spyOn(modelService, 'getModels').mockResolvedValue([])
        vi.spyOn(llmService, 'suggestTitle').mockResolvedValue('A Title')
        // The tree loads the features on mount; refused here, so what a test sets stays.
        vi.spyOn(llmService, 'getFeatures').mockRejectedValue(new Error('no features in these tests'))
        vi.spyOn(gitService, 'status').mockResolvedValue({
            branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0,
            fetched: false, clean: true, changes: [],
        })
        vi.spyOn(filesManagerService, 'getTree').mockResolvedValue({ dirs: [], files: [] })
        vi.spyOn(filesManagerService, 'getDirContent').mockResolvedValue(
            { id: '1', name: 'DirA', summary: '', files: [] },
        )
        vi.spyOn(filesManagerService, 'addFile').mockResolvedValue({})
        vi.spyOn(filesManagerService, 'addDir').mockResolvedValue({})
        vi.spyOn(filesManagerService, 'editFile').mockResolvedValue({})
        vi.spyOn(filesManagerService, 'editDir').mockResolvedValue({})
        vi.spyOn(filesManagerService, 'delFile').mockResolvedValue({})
        vi.spyOn(filesManagerService, 'delDir').mockResolvedValue({})
    })

    afterEach(() => {
        vi.clearAllMocks()
        document.cookie = 'auth_status=; Path=/; Max-Age=0'
    })

    // ------------------------------------
    // Functional tests
    // ------------------------------------

    it('should load directories and files correctly on initialization', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [
                {
                    id: "1", name: "DirA", summary: "", files: [
                        { id: "3", name: "NestedFileA", status: "" },
                    ],
                },
            ],
            files: [{ id: "2", name: "FileRoot", status: "" }],
        });

        const wrapper = mountTree()
        await flushPromises()

        expect(filesManagerService.getTree).toHaveBeenCalledWith('stories')
        // One request for the whole root: a directory's files arrive with it.
        expect(filesManagerService.getDirContent).not.toHaveBeenCalled()

        const treeItems = wrapper.findAllComponents(TreeItem)
        const dirA = treeItems.find(item => item.props('node').name === 'DirA')
        expect(dirA).toBeDefined()
        expect(dirA?.props('node').type).toBe('D')
        expect(dirA?.props('node').children?.[0]?.name).toBe('NestedFileA')

        const fileRoot = treeItems.find(item => item.props('node').name === 'FileRoot')
        expect(fileRoot).toBeDefined()
    })

    it('should not load the tree when there is no active session', async () => {
        document.cookie = 'auth_status=; Path=/; Max-Age=0'

        mountTree()
        await flushPromises()

        expect(filesManagerService.getTree).not.toHaveBeenCalled()
    })

    // ------------------------------------
    // Creation & Modal Tests
    // ------------------------------------

    it('should open modal for root file creation', async () => {
        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')

        const newFileBtn = rootMenuItem(wrapper, 'New File')
        expect(newFileBtn).toBeDefined()
        await newFileBtn?.trigger('click')

        const modal = wrapper.findComponent(Modal)
        expect(modal.props('show')).toBe(true)
        expect(modal.props('title')).toBe('Create New File')
    })

    it('should create a file and update tree', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] });
        vi.mocked(filesManagerService.addFile).mockResolvedValue({
            id: 'note-1', name: 'new-file.txt', dir: null,
        });

        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')
        vi.mocked(filesManagerService.getTree).mockClear()

        // Open modal
        const newFileBtn = rootMenuItem(wrapper, 'New File')
        expect(newFileBtn).toBeDefined()
        await newFileBtn?.trigger('click')

        const modal = wrapper.findComponent(Modal)
        const input = modal.find('input')
        await input.setValue('new-file.txt')

        await modal.vm.$emit('confirm')
        await flushPromises()

        expect(filesManagerService.addFile).toHaveBeenCalledWith('notes', 'new-file.txt', null)
        expect(filesManagerService.getTree).toHaveBeenCalledWith('notes')
    })

    describe('opening what was just created (frontend#31)', () => {
        it('routes straight to a newly created chapter', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 'story-1', name: 'Example Story', summary: '', files: [] }],
                files: [],
            })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'chapter-1', name: 'Chapter One', dir: 'story-1',
            })
            const wrapper = mountTree()
            await flushPromises()

            const story = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Example Story')
            await story?.find('.node-actions-trigger').trigger('click')
            const newFileBtn = story?.findAll('.context-menu div').find(d => d.text() === 'New File')
            await newFileBtn?.trigger('click')

            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('Chapter One')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).toHaveBeenCalledWith({
                name: 'write',
                params: { space: 'stories', id: 'story-1', fileId: 'chapter-1' },
            })
        })

        it('routes to a newly created one-shot, which has no directory in its URL', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'one-shot-1', name: 'a-solo-piece', dir: null,
            })
            const wrapper = mountTree()
            await flushPromises()

            const newOneShotBtn = rootMenuItem(wrapper, 'New One-Shot')
            await newOneShotBtn?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('a-solo-piece')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).toHaveBeenCalledWith({
                name: 'write-root',
                params: { space: 'stories', fileId: 'one-shot-1' },
            })
        })

        it('routes to a newly created note at the root, which has no directory in its URL', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'note-1', name: 'a-note.txt', dir: null,
            })
            const wrapper = mountTree()
            await flushPromises()
            await openTab(wrapper, 'Notes')

            const newFileBtn = rootMenuItem(wrapper, 'New File')
            await newFileBtn?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('a-note.txt')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).toHaveBeenCalledWith({
                name: 'write-root',
                params: { space: 'notes', fileId: 'note-1' },
            })
        })

        it('does not touch the selection or the route when creating a directory', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            const wrapper = mountTree()
            await flushPromises()

            const newDirBtn = rootMenuItem(wrapper, 'New Story')
            await newDirBtn?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('A New Story')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).not.toHaveBeenCalled()
            expect(filesManagerService.addDir).toHaveBeenCalled()
        })
    })

    it('should open edit modal for file, titled for a stories file', async () => {
        // The default active tab is Stories, so this edits a chapter -- "Edit
        // Title" rather than "Edit File", which only a note still gets (frontend#30).
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [],
            files: [{ id: "10", name: "edit-me.txt", status: "" }],
        });

        const wrapper = mountTree()
        await flushPromises()

        const fileItem = wrapper.findComponent(TreeItem)
        await fileItem.find('.node-actions-trigger').trigger('click')

        const editBtn = fileItem.findAll('.context-menu div').find(d => d.text() === 'Edit')
        await editBtn?.trigger('click')
        await flushPromises()

        const modal = wrapper.findComponent(Modal)
        expect(modal.props('show')).toBe(true)
        expect(modal.props('title')).toBe('Edit Title')
        expect((wrapper.vm as any).modalInputName).toBe('edit-me.txt')
    })

    it('titles the edit modal "Edit File" for a note', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [],
            files: [{ id: "10", name: "edit-me.txt", status: "" }],
        });

        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')

        const fileItem = wrapper.findComponent(TreeItem)
        await fileItem.find('.node-actions-trigger').trigger('click')
        const editBtn = fileItem.findAll('.context-menu div').find(d => d.text() === 'Edit')
        await editBtn?.trigger('click')
        await flushPromises()

        expect(wrapper.findComponent(Modal).props('title')).toBe('Edit File')
    })

    // ------------------------------------
    // Deletion Tests
    // ------------------------------------

    it('should open confirmation dialog on delete', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [],
            files: [{ id: "10", name: "delete-me.txt", status: "" }],
        });

        const wrapper = mountTree()
        await flushPromises()

        const fileItem = wrapper.findComponent(TreeItem)
        await fileItem.find('.node-actions-trigger').trigger('click')

        const deleteBtn = fileItem.findAll('.context-menu div').find(d => d.text() === 'Delete')
        await deleteBtn?.trigger('click')
        await flushPromises()

        const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
        expect(confirmModal?.props('show')).toBe(true)
    })

    // ------------------------------------
    // UI Tests
    // ------------------------------------
    it('no longer shows the git panel -- it moved to the dashboard', async () => {
        const wrapper = mountTree()
        await flushPromises()

        expect(wrapper.find('.git-panel').exists()).toBe(false)
    })

    it('toggles theme when theme button is clicked', async () => {
        const wrapper = mountTree()
        const themeBtn = wrapper.find('.icon-btn[title="Toggle Theme"]')

        const icon = () => themeBtn.find('svg').attributes('data-icon')
        const initialIcon = icon()
        await themeBtn.trigger('click')

        expect(icon()).not.toBe(initialIcon)
        expect(['sun', 'moon']).toContain(icon())
    })

    it('revokes the session and dispatches auth:expired on logout', async () => {
        // logout() posts to /auth/logout; the server clears the httpOnly cookies.
        const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(
            new Response(null, { status: 200 }),
        )
        const expiredHandler = vi.fn()
        window.addEventListener('auth:expired', expiredHandler)

        const wrapper = mountTree()
        await flushPromises()

        await rootMenuItem(wrapper, 'Logout')?.trigger('click')
        await flushPromises()

        expect(fetchSpy).toHaveBeenCalledWith(
            expect.stringContaining('/auth/logout'),
            expect.objectContaining({ method: 'POST', credentials: 'include' }),
        )
        expect(document.cookie).not.toContain('auth_status=1')
        expect(expiredHandler).toHaveBeenCalledOnce()

        window.removeEventListener('auth:expired', expiredHandler)
    })

    // ------------------------------------
    // The two spaces
    // ------------------------------------

    it('shows one tab per space, with the stories open first', async () => {
        const wrapper = mountTree()
        await flushPromises()

        const tabs = wrapper.findAll('.space-tab')
        expect(tabs.map(t => t.text())).toEqual(['Stories', 'Notes'])
        expect(tabs[0]?.classes()).toContain('active')
        expect(filesManagerService.getTree).toHaveBeenCalledWith('stories')
        expect(filesManagerService.getTree).not.toHaveBeenCalledWith('notes')
    })

    it('fetches the other space when its tab is first opened, and not again', async () => {
        const wrapper = mountTree()
        await flushPromises()

        await openTab(wrapper, 'Notes')
        expect(filesManagerService.getTree).toHaveBeenCalledWith('notes')

        await openTab(wrapper, 'Stories')
        await openTab(wrapper, 'Notes')
        expect(vi.mocked(filesManagerService.getTree).mock.calls.filter(c => c[0] === 'notes')).toHaveLength(1)
    })

    it('offers no generic file at the root of the stories, where a one-shot is what that is called', async () => {
        const wrapper = mountTree()
        await flushPromises()

        expect(rootMenuItem(wrapper, 'New File')).toBeUndefined()
        expect(rootMenuItem(wrapper, 'New One-Shot')).toBeDefined()
        expect(rootMenuItem(wrapper, 'New Story')).toBeDefined()

        await openTab(wrapper, 'Notes')
        expect(rootMenuItem(wrapper, 'New File')).toBeDefined()
        expect(rootMenuItem(wrapper, 'New One-Shot')).toBeUndefined()
        expect(rootMenuItem(wrapper, 'New Directory')).toBeDefined()
    })

    it('creates a one-shot at the stories root, and does not touch a dashboard', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
        vi.mocked(filesManagerService.addFile).mockResolvedValue({})
        const notifySpy = vi.fn()
        window.addEventListener('stories:changed', notifySpy)

        const wrapper = mountTree()
        await flushPromises()
        vi.mocked(filesManagerService.getTree).mockClear()

        const newOneShotBtn = rootMenuItem(wrapper, 'New One-Shot')
        await newOneShotBtn?.trigger('click')

        const modal = wrapper.findComponent(Modal)
        expect(modal.props('title')).toBe('Create One-Shot')
        await modal.find('input').setValue('a-solo-piece')
        await modal.vm.$emit('confirm')
        await flushPromises()

        expect(filesManagerService.addFile).toHaveBeenCalledWith('stories', 'a-solo-piece', null)
        expect(filesManagerService.getTree).toHaveBeenCalledWith('stories')
        expect(notifySpy).not.toHaveBeenCalled()

        window.removeEventListener('stories:changed', notifySpy)
    })

    it('lists each space from its own tree, keeping both', async () => {
        vi.mocked(filesManagerService.getTree).mockImplementation(async (space): Promise<TreeApiResponse> => ({
            dirs: space === 'stories'
                ? [{ id: "1", name: "Example Story", summary: "", files: [] }]
                : [],
            files: space === 'stories' ? [] : [{ id: "2", name: "scratch", status: "" }],
        }))

        const wrapper = mountTree()
        await flushPromises()
        expect(wrapper.text()).toContain('Example Story')
        expect(wrapper.text()).not.toContain('scratch')

        await openTab(wrapper, 'Notes')
        expect(wrapper.text()).toContain('scratch')
        expect(wrapper.text()).not.toContain('Example Story')
    })

    it('opens a file under the space it is in', async () => {
        vi.mocked(filesManagerService.getTree).mockImplementation(async (space): Promise<TreeApiResponse> => ({
            dirs: [],
            files: space === 'notes'
                ? [{ id: "2f3e4d5c6b7a8991", name: "scratch", status: "" }]
                : [],
        }))

        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')

        await wrapper.findComponent(TreeItem).find('.tree-node-content').trigger('click')

        expect(mockPush).toHaveBeenCalledWith({
            name: 'write-root',
            params: { space: 'notes', fileId: '2f3e4d5c6b7a8991' },
        })
    })

    it('remembers which tab was open', async () => {
        const first = mountTree()
        await flushPromises()
        await openTab(first, 'Notes')

        const second = mountTree()
        await flushPromises()

        expect(second.findAll('.space-tab')[1]?.classes()).toContain('active')
    })

    it('draws a directory\'s files in the order the API sent them', async () => {
        // `story.yaml` decides the order, so sorting here would override the writer.
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [{
                id: '1', name: 'Example Story', summary: '', files: [
                    { id: '30', name: 'Gamma', status: '' },
                    { id: '10', name: 'Alpha', status: '' },
                    { id: '20', name: 'Beta', status: '' },
                ],
            }],
            files: [],
        })

        const wrapper = mountTree()
        await flushPromises()

        const dir = wrapper.findAllComponents(TreeItem)
            .find(item => item.props('node').name === 'Example Story')
        expect(dir?.props('node').children?.map((c: FileSystemNode) => c.name))
            .toEqual(['Gamma', 'Alpha', 'Beta'])
    })

    it('carries a file\'s status onto its node', async () => {
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [],
            files: [{ id: '10', name: 'scratch', status: 'draft' }],
        })

        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')

        expect(wrapper.findComponent(TreeItem).props('node').status).toBe('draft')
    })

    it('edits a directory without fetching it again', async () => {
        // Its summary arrived with the tree, so the modal has nothing to go and ask for.
        vi.mocked(filesManagerService.getTree).mockResolvedValue({
            dirs: [{ id: '1', name: 'Research', summary: 'Background reading.', files: [] }],
            files: [],
        })

        const wrapper = mountTree()
        await flushPromises()
        await openTab(wrapper, 'Notes')
        vi.mocked(filesManagerService.getDirContent).mockClear()

        const dirItem = wrapper.findComponent(TreeItem)
        await dirItem.find('.node-actions-trigger').trigger('click')
        const editBtn = dirItem.findAll('.context-menu div').find(d => d.text() === 'Edit')
        await editBtn?.trigger('click')
        await flushPromises()

        expect(filesManagerService.getDirContent).not.toHaveBeenCalled()
        expect((wrapper.vm as any).modalInputContext).toBe('Background reading.')
    })

    it('refetches the stories tree on a stories:changed event, from outside the component', async () => {
        // DashboardView.vue dispatches this after deleting a story -- a change this
        // component did not make and so cannot know about through its own actions.
        mountTree()
        await flushPromises()
        vi.mocked(filesManagerService.getTree).mockClear()

        window.dispatchEvent(new Event('stories:changed'))
        await flushPromises()

        expect(filesManagerService.getTree).toHaveBeenCalledWith('stories')
    })

    it('refetches the notes tree when the event names the notes space', async () => {
        // DashboardView.vue edits or deletes a notes folder from its own page.
        mountTree()
        await flushPromises()
        vi.mocked(filesManagerService.getTree).mockClear()

        window.dispatchEvent(new CustomEvent('stories:changed', { detail: { space: 'notes' } }))
        await flushPromises()

        expect(filesManagerService.getTree).toHaveBeenCalledWith('notes')
        expect(filesManagerService.getTree).not.toHaveBeenCalledWith('stories')
    })

    describe('telling a story\'s dashboard about a change made from the sidebar', () => {
        function listenForStoriesChanged() {
            const listener = vi.fn()
            window.addEventListener('stories:changed', listener)
            return listener
        }

        it('names the story when a chapter is added to it', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 'story-1', name: 'Example Story', summary: '', files: [] }],
                files: []
            })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'chapter-1', name: 'Chapter One', dir: 'story-1',
            })
            const wrapper = mountTree()
            await flushPromises()
            const listener = listenForStoriesChanged()

            const story = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Example Story')
            await story?.find('.node-actions-trigger').trigger('click')
            const newFileBtn = story?.findAll('.context-menu div').find(d => d.text() === 'New File')
            await newFileBtn?.trigger('click')

            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('Chapter One')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(filesManagerService.addFile).toHaveBeenCalledWith('stories', 'Chapter One', 'story-1')
            expect(listener).toHaveBeenCalledTimes(1)
            const event = listener.mock.calls[0]?.[0] as CustomEvent<{ storyId?: string }>
            expect(event.detail.storyId).toBe('story-1')
            window.removeEventListener('stories:changed', listener)
        })

        it('names the story when one of its chapters is deleted', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{
                    id: 'story-1', name: 'Example Story', summary: '',
                    files: [{ id: 'chapter-1', name: 'Chapter One', status: '' }]
                }],
                files: []
            })
            vi.mocked(filesManagerService.delFile).mockResolvedValue(null)
            const wrapper = mountTree()
            await flushPromises()
            const listener = listenForStoriesChanged()

            const story = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Example Story')
            await story?.find('.toggle-icon').trigger('click')
            const chapter = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Chapter One')
            await chapter?.find('.node-actions-trigger').trigger('click')
            const deleteBtn = chapter?.findAll('.context-menu div').find(d => d.text() === 'Delete')
            await deleteBtn?.trigger('click')
            const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
            await confirmModal?.vm.$emit('confirm')
            await flushPromises()

            expect(filesManagerService.delFile).toHaveBeenCalledWith('stories', 'chapter-1')
            const event = listener.mock.calls[0]?.[0] as CustomEvent<{ storyId?: string }>
            expect(event.detail.storyId).toBe('story-1')
            window.removeEventListener('stories:changed', listener)
        })

        it('names the story itself when its own synopsis is edited', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 'story-1', name: 'Example Story', summary: 'Old.', files: [] }],
                files: []
            })
            vi.mocked(filesManagerService.editDir).mockResolvedValue({})
            const wrapper = mountTree()
            await flushPromises()
            const listener = listenForStoriesChanged()

            const story = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Example Story')
            await story?.find('.node-actions-trigger').trigger('click')
            const editBtn = story?.findAll('.context-menu div').find(d => d.text() === 'Edit')
            await editBtn?.trigger('click')

            const modal = wrapper.findComponent(Modal)
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(filesManagerService.editDir).toHaveBeenCalled()
            const event = listener.mock.calls[0]?.[0] as CustomEvent<{ storyId?: string }>
            expect(event.detail.storyId).toBe('story-1')
            window.removeEventListener('stories:changed', listener)
        })

        it('names the folder and the space when a note is added to a notes folder', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 'folder-1', name: 'Research', summary: '', files: [] }],
                files: []
            })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'note-1', name: 'a-note.txt', dir: 'folder-1',
            })
            const wrapper = mountTree()
            await flushPromises()
            await openTab(wrapper, 'Notes')
            const listener = listenForStoriesChanged()

            const folder = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Research')
            await folder?.find('.node-actions-trigger').trigger('click')
            const newFileBtn = folder?.findAll('.context-menu div').find(d => d.text() === 'New File')
            await newFileBtn?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('a-note.txt')
            await modal.vm.$emit('confirm')
            await flushPromises()

            const event = listener.mock.calls[0]?.[0] as CustomEvent<{ storyId?: string; space?: string }>
            expect(event.detail).toEqual({ storyId: 'folder-1', space: 'notes' })
            window.removeEventListener('stories:changed', listener)
        })

        it('does not dispatch for a note outside every folder, which no page shows', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({})
            const wrapper = mountTree()
            await flushPromises()
            await openTab(wrapper, 'Notes')
            const listener = listenForStoriesChanged()

            const newFileBtn = rootMenuItem(wrapper, 'New File')
            await newFileBtn?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('a-note.txt')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(listener).not.toHaveBeenCalled()
            window.removeEventListener('stories:changed', listener)
        })
    })

    describe('the homepage', () => {
        it('goes to the homepage from the INKSPIRE title and clears the selection', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            useSharedFiles().setSelectedFile('notes', 'f1f1f1f1f1f1f1f1')
            const wrapper = mountTree()
            await flushPromises()

            await wrapper.find('.title-bar .title').trigger('click')

            expect(mockPush).toHaveBeenCalledWith({ name: 'home' })
            expect(useSharedFiles().selectedFile.value).toBeNull()
        })

        it('tells the homepage when a file is created, in either space', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({ dirs: [], files: [] })
            vi.mocked(filesManagerService.addFile).mockResolvedValue({
                id: 'note-1', name: 'a-note.txt', dir: null,
            })
            const heard = vi.fn()
            window.addEventListener('tree:changed', heard)
            const wrapper = mountTree()
            await flushPromises()
            await openTab(wrapper, 'Notes')

            await rootMenuItem(wrapper, 'New File')?.trigger('click')
            const modal = wrapper.findComponent(Modal)
            await modal.find('input').setValue('a-note.txt')
            await modal.vm.$emit('confirm')
            await flushPromises()
            window.removeEventListener('tree:changed', heard)

            expect(heard).toHaveBeenCalledTimes(1)
        })

        it('tells the homepage when a file is deleted', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [],
                files: [{ id: 'loose-1', name: 'Loose', status: '' }]
            })
            vi.mocked(filesManagerService.delFile).mockResolvedValue(null)
            const heard = vi.fn()
            window.addEventListener('tree:changed', heard)
            const wrapper = mountTree()
            await flushPromises()
            const file = wrapper.findAllComponents(TreeItem).find(item => item.props('node').name === 'Loose')
            await file?.find('.node-actions-trigger').trigger('click')
            await file?.findAll('.context-menu div').find(d => d.text() === 'Delete')?.trigger('click')

            const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
            await confirmModal?.vm.$emit('confirm')
            await flushPromises()
            window.removeEventListener('tree:changed', heard)

            expect(heard).toHaveBeenCalledTimes(1)
        })
    })

    describe('renaming a file', () => {
        /** Opens the rename dialog on the one file in the notes tree. */
        async function openRenameOn(wrapper: ReturnType<typeof mountTree>) {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [],
                files: [{ id: 'f1f1f1f1f1f1f1f1', name: 'scratch', status: '' }],
            })
            await openTab(wrapper, 'Notes')

            const item = wrapper.findComponent(TreeItem)
            await item.find('.node-actions-trigger').trigger('click')
            const edit = item.findAll('.context-menu div').find(d => d.text() === 'Edit')
            await edit?.trigger('click')
            return wrapper
        }

        it('follows the selection to the new id, since a rename changes it', async () => {
            // Without this the selection names a file the API no longer has, and the
            // next autosave fails against it.
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'new0000000000000' })
            const wrapper = mountTree()
            await flushPromises()
            await openRenameOn(wrapper)

            useSharedFiles().setSelectedFile('notes', 'f1f1f1f1f1f1f1f1')
            ;(wrapper.vm as any).modalInputName = 'renamed'
            await (wrapper.vm as any).submitModal()
            await flushPromises()

            expect(useSharedFiles().selectedFile.value).toEqual({
                space: 'notes',
                id: 'new0000000000000',
            })
        })

        it('re-assigns the selection even when the rename leaves the id alone', async () => {
            // "first chapter" and "First Chapter" are one filename and two names: the
            // API answers the same id, but the open file's title still changed, so
            // Text.vue has to be told to re-read it.
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'f1f1f1f1f1f1f1f1' })
            const wrapper = mountTree()
            await flushPromises()
            await openRenameOn(wrapper)

            useSharedFiles().setSelectedFile('notes', 'f1f1f1f1f1f1f1f1')
            const before = useSharedFiles().selectedFile.value
            ;(wrapper.vm as any).modalInputName = 'First Chapter'
            await (wrapper.vm as any).submitModal()
            await flushPromises()

            expect(useSharedFiles().selectedFile.value).toEqual({
                space: 'notes',
                id: 'f1f1f1f1f1f1f1f1',
            })
            expect(useSharedFiles().selectedFile.value).not.toBe(before)
        })

        it('leaves a selection on some other file alone', async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'new0000000000000' })
            const wrapper = mountTree()
            await flushPromises()
            await openRenameOn(wrapper)

            useSharedFiles().setSelectedFile('notes', 'elsewhere00000000')
            ;(wrapper.vm as any).modalInputName = 'renamed'
            await (wrapper.vm as any).submitModal()
            await flushPromises()

            expect(useSharedFiles().selectedFileId.value).toBe('elsewhere00000000')
        })

        it('replaces the editor URL when it is the renamed file that is open', async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'new0000000000000' })
            mockRoute.name = 'write'
            mockRoute.params = { space: 'stories', id: 'story00000000000', fileId: 'f1f1f1f1f1f1f1f1' }
            const wrapper = mountTree()
            await flushPromises()
            await openRenameOn(wrapper)

            ;(wrapper.vm as any).modalInputName = 'renamed'
            await (wrapper.vm as any).submitModal()
            await flushPromises()

            expect(mockReplace).toHaveBeenCalledWith({
                name: 'write',
                params: { space: 'stories', id: 'story00000000000', fileId: 'new0000000000000' },
            })
            mockRoute.name = 'home'
            mockRoute.params = {}
        })
    })

    describe('deleting the file open in the editor', () => {
        /** Mounts a tree with one story holding one chapter, and opens Delete on it. */
        async function mountWithChapterAndOpenDelete() {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{
                    id: 'story00000000000', name: 'Example Story', summary: '',
                    files: [{ id: 'chapter-1', name: 'Chapter One', status: '' }]
                }],
                files: []
            })
            const wrapper = mountTree()
            await flushPromises()

            const story = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Example Story')
            await story?.find('.toggle-icon').trigger('click')
            const chapter = wrapper.findAllComponents(TreeItem)
                .find(item => item.props('node').name === 'Chapter One')
            await chapter?.find('.node-actions-trigger').trigger('click')
            const deleteBtn = chapter?.findAll('.context-menu div').find(d => d.text() === 'Delete')
            await deleteBtn?.trigger('click')
            return wrapper
        }

        it('leaves the write route for the story dashboard when the deleted chapter is open', async () => {
            mockRoute.name = 'write'
            mockRoute.params = { space: 'stories', id: 'story00000000000', fileId: 'chapter-1' }
            const wrapper = await mountWithChapterAndOpenDelete()

            const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
            await confirmModal?.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).toHaveBeenCalledWith({
                name: 'dashboard',
                params: { space: 'stories', id: 'story00000000000' },
            })
            mockRoute.name = 'home'
            mockRoute.params = {}
        })

        it('leaves the root write route for the homepage when the deleted file is open', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [],
                files: [{ id: 'loose-1', name: 'Loose', status: '' }]
            })
            mockRoute.name = 'write-root'
            mockRoute.params = { space: 'stories', fileId: 'loose-1' }
            const wrapper = mountTree()
            await flushPromises()
            const file = wrapper.findAllComponents(TreeItem).find(item => item.props('node').name === 'Loose')
            await file?.find('.node-actions-trigger').trigger('click')
            await file?.findAll('.context-menu div').find(d => d.text() === 'Delete')?.trigger('click')

            const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
            await confirmModal?.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).toHaveBeenCalledWith({ name: 'home' })
            mockRoute.name = 'home'
            mockRoute.params = {}
        })

        it('does not navigate when the deleted chapter is not the one open', async () => {
            mockRoute.name = 'write'
            mockRoute.params = { space: 'stories', id: 'story00000000000', fileId: 'some-other-chapter' }
            const wrapper = await mountWithChapterAndOpenDelete()

            const confirmModal = wrapper.findAllComponents(Modal).find(m => m.props('title') === 'Confirm Action')
            await confirmModal?.vm.$emit('confirm')
            await flushPromises()

            expect(mockPush).not.toHaveBeenCalled()
            mockRoute.name = 'home'
            mockRoute.params = {}
        })
    })

    describe('the title-edit modal, reached from Text.vue (frontend#30)', () => {
        /** Dispatches the request `Text.vue`'s title click sends, then flushes. */
        const requestEdit = async (detail: Record<string, unknown>) => {
            window.dispatchEvent(new CustomEvent('text:edit-title', { detail }))
            await flushPromises()
        }

        it('opens the edit modal pre-filled with the dispatched name', async () => {
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            const modal = wrapper.findComponent(Modal)
            expect(modal.props('show')).toBe(true)
            expect(modal.props('title')).toBe('Edit Title')
            expect((wrapper.vm as any).modalInputName).toBe('Chapter One')
        })

        it("uses the request's own space, not the sidebar's active tab, when renaming", async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'new-id' })
            const wrapper = mountTree()
            await flushPromises()
            await openTab(wrapper, 'Notes') // the sidebar sits on Notes...

            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' }) // ...but this is a chapter

            const modal = wrapper.findComponent(Modal)
            const input = modal.find('input')
            await input.setValue('New Chapter Name')
            await modal.vm.$emit('confirm')
            await flushPromises()

            expect(filesManagerService.editFile).toHaveBeenCalledWith(
                'stories',
                'chapter-1',
                'New Chapter Name',
            )
        })

        it('offers the instruction and Generate once the small-model feature is on', async () => {
            useSharedFeatures().title.value = true
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            expect(wrapper.text()).toContain('Instruction (optional)')
            expect(wrapper.find('.generate-btn').exists()).toBe(true)
        })

        it('offers nothing extra with the small-model feature off', async () => {
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            expect(wrapper.find('.generate-btn').exists()).toBe(false)
        })

        it('offers nothing extra for a note, even with the feature on', async () => {
            useSharedFeatures().title.value = true
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'notes', id: 'note-1', name: 'Some Note' })

            expect(wrapper.find('.generate-btn').exists()).toBe(false)
            expect(wrapper.findComponent(Modal).props('title')).toBe('Edit File')
        })

        it('offers nothing extra for a directory, even with the feature on', async () => {
            useSharedFeatures().title.value = true
            const wrapper = mountTree()
            await flushPromises()

            const dirNode: FileSystemNode = { id: 'dir-1', name: 'A Story', type: 'D', summary: '' }
            ;(wrapper.vm as any).openModal('edit', dirNode.id, dirNode, 'stories')
            await flushPromises()

            expect(wrapper.find('.generate-btn').exists()).toBe(false)
        })

        it('Generate fills the name field and leaves the modal open', async () => {
            useSharedFeatures().title.value = true
            vi.mocked(llmService.suggestTitle).mockResolvedValue('The Wax Still Held')
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            await wrapper.find('.generate-btn').trigger('click')
            await flushPromises()

            expect(llmService.suggestTitle).toHaveBeenCalledWith('chapter-1', undefined)
            expect((wrapper.vm as any).modalInputName).toBe('The Wax Still Held')
            expect(wrapper.findComponent(Modal).props('show')).toBe(true)
            expect(filesManagerService.editFile).not.toHaveBeenCalled()
        })

        it('sends the typed instruction to suggestTitle', async () => {
            useSharedFeatures().title.value = true
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            const textarea = wrapper.findAll('textarea').find((t) =>
                t.attributes('placeholder')?.includes('ominous'),
            )!
            await textarea.setValue('make it ominous')
            await wrapper.find('.generate-btn').trigger('click')
            await flushPromises()

            expect(llmService.suggestTitle).toHaveBeenCalledWith('chapter-1', 'make it ominous')
        })

        it('shows the real failure message and leaves the name field untouched', async () => {
            useSharedFeatures().title.value = true
            vi.mocked(llmService.suggestTitle).mockRejectedValue(
                new Error('No small model is configured.'),
            )
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'chapter-1', name: 'Chapter One' })

            await wrapper.find('.generate-btn').trigger('click')
            await flushPromises()

            expect((wrapper.vm as any).modalInputName).toBe('Chapter One')
            expect((wrapper.vm as any).errorMessage).toBe('No small model is configured.')
            expect((wrapper.vm as any).showError).toBe(true)
        })
    })

    describe('tags in the edit modal', () => {
        const requestEdit = async (detail: Record<string, unknown>) => {
            window.dispatchEvent(new CustomEvent('text:edit-title', { detail }))
            await flushPromises()
        }

        const tagEditor = (wrapper: ReturnType<typeof mountTree>) => wrapper.findComponent(TagEditor)

        const confirm = async (wrapper: ReturnType<typeof mountTree>) => {
            await wrapper.findComponent(Modal).vm.$emit('confirm')
            await flushPromises()
        }

        it("offers the file's tags beside its name", async () => {
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'stories', id: 'c1', name: 'One', tags: ['perso', 'idea'] })

            expect(tagEditor(wrapper).exists()).toBe(true)
            expect(tagEditor(wrapper).props('tags')).toEqual(['perso', 'idea'])
        })

        it('offers an empty editor for a file whose event carries no tags', async () => {
            const wrapper = mountTree()
            await flushPromises()

            await requestEdit({ space: 'stories', id: 'c1', name: 'One' })

            expect(tagEditor(wrapper).props('tags')).toEqual([])
        })

        it('offers no tags for a directory', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 'd1', name: 'DirA', summary: '', files: [] }],
                files: [],
            })
            const wrapper = mountTree()
            await flushPromises()
            const item = wrapper.findComponent(TreeItem)
            await item.find('.node-actions-trigger').trigger('click')
            await item.findAll('.context-menu div').find((d) => d.text() === 'Edit')?.trigger('click')

            expect(wrapper.findComponent(Modal).props('title')).toBe('Edit Directory')
            expect(tagEditor(wrapper).exists()).toBe(false)
        })

        it('offers none while creating', async () => {
            const wrapper = mountTree()
            await flushPromises()
            ;(wrapper.vm as any).openModal('create-file', null)
            await flushPromises()

            expect(tagEditor(wrapper).exists()).toBe(false)
        })

        it('reads the tags from the tree row it was opened on', async () => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [],
                files: [{ id: 'f1', name: 'Solo', status: '', tags: ['perso'] }],
            })
            const wrapper = mountTree()
            await flushPromises()
            const item = wrapper.findComponent(TreeItem)
            await item.find('.node-actions-trigger').trigger('click')
            await item.findAll('.context-menu div').find((d) => d.text() === 'Edit')?.trigger('click')

            expect(tagEditor(wrapper).props('tags')).toEqual(['perso'])
        })

        it('sends the new tags in the same request as the name', async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'c1' })
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'c1', name: 'One', tags: ['perso'] })

            tagEditor(wrapper).vm.$emit('change', ['perso', 'idea'])
            await wrapper.findComponent(Modal).find('input').setValue('Renamed')
            await confirm(wrapper)

            expect(filesManagerService.editFile).toHaveBeenCalledTimes(1)
            expect(filesManagerService.editFile).toHaveBeenCalledWith('stories', 'c1', 'Renamed', [
                'perso',
                'idea',
            ])
        })

        it('sends an empty list when the last tag was removed', async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'c1' })
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'notes', id: 'n1', name: 'Note', tags: ['perso'] })

            tagEditor(wrapper).vm.$emit('change', [])
            await confirm(wrapper)

            expect(filesManagerService.editFile).toHaveBeenCalledWith('notes', 'n1', 'Note', [])
        })

        it('sends the name alone when the tags were not changed', async () => {
            vi.mocked(filesManagerService.editFile).mockResolvedValue({ id: 'c1' })
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'c1', name: 'One', tags: ['perso'] })

            await wrapper.findComponent(Modal).find('input').setValue('Renamed')
            await confirm(wrapper)

            expect(filesManagerService.editFile).toHaveBeenCalledWith('stories', 'c1', 'Renamed')
        })

        it('changes nothing on the file when the modal is closed without confirming', async () => {
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'c1', name: 'One', tags: ['perso'] })

            tagEditor(wrapper).vm.$emit('change', [])
            await wrapper.findComponent(Modal).vm.$emit('close')

            expect(filesManagerService.editFile).not.toHaveBeenCalled()
        })

        it("starts the next file from its own tags, not the previous modal's", async () => {
            const wrapper = mountTree()
            await flushPromises()
            await requestEdit({ space: 'stories', id: 'c1', name: 'One', tags: ['perso'] })
            tagEditor(wrapper).vm.$emit('change', ['perso', 'idea'])

            await requestEdit({ space: 'stories', id: 'c2', name: 'Two', tags: ['other'] })

            expect(tagEditor(wrapper).props('tags')).toEqual(['other'])
        })
    })

    describe('filtering by tags', () => {
        const TREE: TreeApiResponse = {
            dirs: [
                {
                    id: 'd1',
                    name: 'DirA',
                    summary: '',
                    files: [
                        { id: 'f1', name: 'Alpha', status: '', tags: ['perso', 'idea'] },
                        { id: 'f2', name: 'Beta', status: '', tags: ['idea'] },
                    ],
                },
                {
                    id: 'd2',
                    name: 'DirB',
                    summary: '',
                    files: [{ id: 'f3', name: 'Gamma', status: '' }],
                },
            ],
            files: [{ id: 'f4', name: 'Solo', status: '', tags: ['perso'] }],
        }

        const names = (wrapper: ReturnType<typeof mountTree>) =>
            wrapper.findAllComponents(TreeItem).map((item) => item.props('node').name)

        const chip = (wrapper: ReturnType<typeof mountTree>, tag: string) =>
            wrapper.findAll('.tag-chip').find((c) => c.text() === tag)!

        const mountWith = async (tree: TreeApiResponse = TREE) => {
            vi.mocked(filesManagerService.getTree).mockResolvedValue(tree)
            const wrapper = mountTree()
            await flushPromises()
            return wrapper
        }

        it("offers the tags of the tab's own files, each once", async () => {
            const wrapper = await mountWith()
            expect(wrapper.findAll('.tag-chip').map((c) => c.text())).toEqual(['idea', 'perso'])
        })

        it('offers no filter while no file has a tag', async () => {
            const wrapper = await mountWith({ dirs: [], files: [{ id: 'x', name: 'X', status: '' }] })
            expect(wrapper.find('.tag-filter').exists()).toBe(false)
        })

        it('shows everything while no tag is chosen', async () => {
            const wrapper = await mountWith()
            expect(names(wrapper)).toEqual(['DirA', 'DirB', 'Solo'])
        })

        it('shows only the files with the chosen tag, and the directories holding one', async () => {
            const wrapper = await mountWith()

            await chip(wrapper, 'idea').trigger('click')

            expect(chip(wrapper, 'idea').attributes('aria-pressed')).toBe('true')
            expect(names(wrapper)).toEqual(['DirA', 'Alpha', 'Beta'])
        })

        it('needs every chosen tag on one file', async () => {
            const wrapper = await mountWith()

            await chip(wrapper, 'idea').trigger('click')
            await chip(wrapper, 'perso').trigger('click')

            expect(names(wrapper)).toEqual(['DirA', 'Alpha'])
        })

        it('keeps a file at the root that has the tag', async () => {
            const wrapper = await mountWith()
            await chip(wrapper, 'perso').trigger('click')
            expect(names(wrapper)).toEqual(['DirA', 'Alpha', 'Solo'])
        })

        it("keeps each tab's choice to itself", async () => {
            const wrapper = await mountWith()
            await chip(wrapper, 'idea').trigger('click')

            await openTab(wrapper, 'Notes')
            expect(wrapper.find('.tag-clear').exists()).toBe(false)

            await openTab(wrapper, 'Stories')
            expect(chip(wrapper, 'idea').attributes('aria-pressed')).toBe('true')
        })

        it('shows everything again on a second click of the same tag', async () => {
            const wrapper = await mountWith()

            await chip(wrapper, 'idea').trigger('click')
            await chip(wrapper, 'idea').trigger('click')

            expect(names(wrapper)).toEqual(['DirA', 'DirB', 'Solo'])
            expect(wrapper.find('.tag-clear').exists()).toBe(false)
        })

        it('shows everything again on Clear', async () => {
            const wrapper = await mountWith()
            await chip(wrapper, 'idea').trigger('click')
            await chip(wrapper, 'perso').trigger('click')

            await wrapper.find('.tag-clear').trigger('click')

            expect(names(wrapper)).toEqual(['DirA', 'DirB', 'Solo'])
            expect(wrapper.findAll('.tag-chip').every((c) => c.attributes('aria-pressed') === 'false')).toBe(true)
        })

        it('says so when nothing carries every chosen tag', async () => {
            const wrapper = await mountWith({
                dirs: [],
                files: [
                    { id: 'a', name: 'A', status: '', tags: ['x'] },
                    { id: 'b', name: 'B', status: '', tags: ['y'] },
                ],
            })

            await chip(wrapper, 'x').trigger('click')
            await chip(wrapper, 'y').trigger('click')

            expect(names(wrapper)).toEqual([])
            expect(wrapper.find('.tree-empty').text()).toContain('No file carries all of these tags')
        })

        it('drops a chosen tag that no file has any more after the tree is read again', async () => {
            const wrapper = await mountWith()
            await chip(wrapper, 'perso').trigger('click')

            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: TREE.dirs.map((d) => ({
                    ...d,
                    files: d.files.map((f) => ({ ...f, tags: (f.tags ?? []).filter((t) => t !== 'perso') })),
                })),
                files: [{ id: 'f4', name: 'Solo', status: '', tags: [] }],
            })
            window.dispatchEvent(new CustomEvent('stories:changed', { detail: { space: 'stories' } }))
            await flushPromises()

            expect(wrapper.find('.tag-clear').exists()).toBe(false)
            expect(names(wrapper)).toContain('DirB')
        })

        it('opens the directories it keeps, and lets them close again afterwards', async () => {
            const wrapper = await mountWith()
            await chip(wrapper, 'idea').trigger('click')
            expect(wrapper.findAll('.tree-children').length).toBe(1)

            await chip(wrapper, 'idea').trigger('click')
            expect(wrapper.findAll('.tree-children').length).toBe(0)
        })
    })

    // ------------------------------------
    // Git marks, stage, unstage and reset
    // ------------------------------------

    describe('git marks', () => {
        const CHANGE = {
            path: 'stories/example/chapters/one.ink', state: 'modified' as const, staged: false,
            unstaged: true, id: 'c1', dir: 's1', committable: true,
        }
        const status = (...changes: typeof CHANGE[]) => ({
            branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0,
            fetched: false, clean: changes.length === 0, changes,
        })

        const mountWithChange = async (...changes: typeof CHANGE[]) => {
            vi.mocked(gitService.status).mockResolvedValue(status(...changes))
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 's1', name: 'Story', summary: '', files: [{ id: 'c1', name: 'Chapter', status: '' }] }],
                files: [],
            })
            const wrapper = mountTree()
            await flushPromises()
            // The chapter is inside a closed story.
            await wrapper.find('.toggle-icon').trigger('click')
            return wrapper
        }

        const rowOf = (wrapper: ReturnType<typeof mountTree>, name: string) =>
            wrapper.findAll('.tree-node-content').find((row) => row.text().includes(name))!

        const choose = async (wrapper: ReturnType<typeof mountTree>, entry: string) => {
            const row = rowOf(wrapper, 'Chapter')
            await row.find('.node-actions-trigger').trigger('click')
            await row.findAll('.context-menu div').find((d) => d.text() === entry)!.trigger('click')
            await flushPromises()
        }

        it('asks for the status on its own, and draws a dot on the changed chapter and on its story', async () => {
            const wrapper = await mountWithChange(CHANGE)

            expect(gitService.status).toHaveBeenCalled()
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).toContain('changed')
            expect(rowOf(wrapper, 'Story').find('.git-mark').exists()).toBe(true)
        })

        it('draws no dot on a clean tree', async () => {
            const wrapper = await mountWithChange()
            expect(wrapper.find('.git-mark').exists()).toBe(false)
        })

        it('draws no dot in the notes tab, which is not in git', async () => {
            const wrapper = await mountWithChange(CHANGE)
            vi.mocked(filesManagerService.getTree).mockResolvedValue({
                dirs: [{ id: 's1', name: 'Folder', summary: '', files: [{ id: 'c1', name: 'Note', status: '' }] }],
                files: [],
            })
            await openTab(wrapper, 'Notes')

            expect(wrapper.find('.git-mark').exists()).toBe(false)
        })

        it('stages a file from its menu and fills its dot', async () => {
            vi.spyOn(gitService, 'stage').mockResolvedValue(
                status({ ...CHANGE, staged: true, unstaged: false }),
            )
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Stage')

            expect(gitService.stage).toHaveBeenCalledWith({ files: ['c1'] })
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).toContain('staged')
        })

        it('unstages a staged file from its menu', async () => {
            vi.spyOn(gitService, 'unstage').mockResolvedValue(status(CHANGE))
            const wrapper = await mountWithChange({ ...CHANGE, staged: true, unstaged: false })

            await choose(wrapper, 'Unstage')

            expect(gitService.unstage).toHaveBeenCalledWith({ files: ['c1'] })
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).toContain('changed')
        })

        it('resets only after a confirmation that names the file, then tells the editor and the pages', async () => {
            vi.spyOn(gitService, 'reset').mockResolvedValue(status())
            const events: string[] = []
            const record = (event: Event) => events.push(`${event.type}:${JSON.stringify((event as CustomEvent).detail ?? null)}`)
            for (const type of ['git:reset', 'tree:changed', 'stories:changed']) window.addEventListener(type, record)
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Reset…')
            const modal = wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Discard changes')!
            expect(modal.props('show')).toBe(true)
            expect(modal.text()).toContain('"Chapter"')
            expect(gitService.reset).not.toHaveBeenCalled()

            modal.vm.$emit('confirm')
            await flushPromises()

            expect(gitService.reset).toHaveBeenCalledWith({ files: ['c1'] })
            expect(events).toContain('git:reset:{"ids":["c1"]}')
            expect(events).toContain('tree:changed:null')
            expect(events).toContain('stories:changed:{"storyId":"s1","space":"stories"}')
            expect(wrapper.find('.git-mark').exists()).toBe(false)
            for (const type of ['git:reset', 'tree:changed', 'stories:changed']) window.removeEventListener(type, record)
        })

        it('resets nothing when the confirmation is cancelled', async () => {
            vi.spyOn(gitService, 'reset').mockResolvedValue(status())
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Reset…')
            wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Discard changes')!.vm.$emit('close')
            await flushPromises()

            expect(gitService.reset).not.toHaveBeenCalled()
        })

        it('offers Commit only once the server can propose a message', async () => {
            const wrapper = await mountWithChange(CHANGE)
            const entries = async () => {
                const row = rowOf(wrapper, 'Chapter')
                await row.find('.node-actions-trigger').trigger('click')
                const found = row.findAll('.context-menu div').map((d) => d.text())
                await row.find('.node-actions-trigger').trigger('click')
                return found
            }
            expect(await entries()).not.toContain('Commit')

            useSharedFeatures().commitMessage.value = true
            await flushPromises()
            expect(await entries()).toContain('Commit')
        })

        it('commits a file alone with the proposed message, its dot pulsing meanwhile', async () => {
            useSharedFeatures().commitMessage.value = true
            let answer!: (message: string) => void
            vi.spyOn(gitService, 'proposeMessage').mockReturnValue(
                new Promise((resolve) => (answer = resolve)),
            )
            vi.spyOn(gitService, 'commit').mockResolvedValue({
                ...status(), sha: 'abc123', message: 'Updated: chapter 1 of Story',
                committed: ['stories/example/chapters/one.ink'],
            })
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Commit')
            const mark = rowOf(wrapper, 'Chapter').find('.git-mark')
            expect(mark.classes()).toContain('committing')
            expect(mark.attributes('title')).toBe('Committing…')

            answer('Updated: chapter 1 of Story')
            await flushPromises()

            expect(gitService.proposeMessage).toHaveBeenCalledWith(undefined, undefined, ['c1'])
            expect(gitService.commit).toHaveBeenCalledWith('Updated: chapter 1 of Story', ['c1'])
            expect(wrapper.find('.git-mark').exists()).toBe(false)
        })

        it('shows a failed commit in the error dialog', async () => {
            useSharedFeatures().commitMessage.value = true
            vi.spyOn(gitService, 'proposeMessage').mockRejectedValue(
                new Error('No message could be proposed: Too many requests'),
            )
            const commit = vi.spyOn(gitService, 'commit')
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Commit')

            const error = wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Error')!
            expect(error.props('show')).toBe(true)
            expect(error.text()).toContain('Too many requests')
            expect(commit).not.toHaveBeenCalled()
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).not.toContain('committing')
        })

        it('offers Summarise only once the server has a small model', async () => {
            const wrapper = await mountWithChange(CHANGE)
            const row = rowOf(wrapper, 'Chapter')
            await row.find('.node-actions-trigger').trigger('click')
            expect(row.text()).not.toContain('Summarise')

            useSharedFeatures().summary.value = true
            await flushPromises()
            expect(row.text()).toContain('Summarise')
        })

        it('saves the open file, then summarises it, its dot pulsing meanwhile', async () => {
            useSharedFeatures().summary.value = true
            const calls: string[] = []
            const unregister = registerSave('stories', 'c1', async () => {
                calls.push('save')
                return true
            })
            let answer!: (summary: string) => void
            const summarise = vi.spyOn(llmService, 'summarise').mockImplementation(() => {
                calls.push('summarise')
                return new Promise((resolve) => (answer = resolve))
            })
            const events: string[] = []
            const record = (event: Event) => events.push(event.type)
            for (const type of ['tree:changed', 'stories:changed']) window.addEventListener(type, record)
            const wrapper = await mountWithChange(CHANGE)
            vi.mocked(gitService.status).mockClear()

            await choose(wrapper, 'Summarise')
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).toContain('summarising')

            answer('Jane Doe walks.')
            await flushPromises()

            expect(calls).toEqual(['save', 'summarise'])
            expect(summarise).toHaveBeenCalledWith('stories', 'c1')
            expect(events).toEqual(['stories:changed', 'tree:changed'])
            expect(gitService.status).toHaveBeenCalled()
            expect(rowOf(wrapper, 'Chapter').find('.git-mark').classes()).not.toContain('summarising')
            for (const type of ['tree:changed', 'stories:changed']) window.removeEventListener(type, record)
            unregister()
        })

        it('does not summarise a file whose save failed', async () => {
            useSharedFeatures().summary.value = true
            const unregister = registerSave('stories', 'c1', async () => false)
            const summarise = vi.spyOn(llmService, 'summarise')
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Summarise')

            const error = wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Error')!
            expect(error.props('show')).toBe(true)
            expect(error.text()).toContain('Could not save the file')
            expect(summarise).not.toHaveBeenCalled()
            unregister()
        })

        it('shows a failed summary in the error dialog', async () => {
            useSharedFeatures().summary.value = true
            vi.spyOn(llmService, 'summarise').mockRejectedValue(new Error('Too many requests'))
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Summarise')

            const error = wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Error')!
            expect(error.props('show')).toBe(true)
            expect(error.text()).toContain('Too many requests')
        })

        it('shows the API refusal in the error dialog', async () => {
            vi.spyOn(gitService, 'stage').mockRejectedValue(new Error('Stage failed: Nothing to stage.'))
            const wrapper = await mountWithChange(CHANGE)

            await choose(wrapper, 'Stage')

            const error = wrapper.findAllComponents(Modal).find((m) => m.props('title') === 'Error')!
            expect(error.props('show')).toBe(true)
            expect(error.text()).toContain('Nothing to stage.')
        })
    })
})
