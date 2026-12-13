import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import TreeItem from './TreeItem.vue'
import type { FileSystemNode } from '../services/filesManager'

const mockPush = vi.fn().mockResolvedValue(undefined)
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush })
}))

describe('TreeItem.vue', () => {
  const mockOnAction = vi.fn()
  const space = ref<'stories' | 'notes'>('stories')

  beforeEach(() => {
    mockPush.mockClear()
    mockOnAction.mockClear()
  })

  const treeContext = {
    space,
    onAction: mockOnAction
  }

  const fileNode: FileSystemNode = {
    id: '1abcdef012345678',
    name: 'test-file.txt',
    type: 'F'
  }

  const folderNode: FileSystemNode = {
    id: '2abcdef012345678',
    name: 'test-folder',
    type: 'D',
    children: [
      { id: '3a1b2c3d4e5f6071', name: 'child-file.txt', type: 'F' }
    ]
  }

  const mountTreeItem = (node: FileSystemNode, level = 0) => {
    return mount(TreeItem, {
      props: { node, level },
      global: {
        provide: {
          treeContext
        }
      }
    })
  }

  it('renders a file node correctly', () => {
    const wrapper = mountTreeItem(fileNode)
    expect(wrapper.text()).toContain('test-file.txt')
    expect(wrapper.find('.icon').attributes('data-icon')).toBe('page')
    expect(wrapper.find('.toggle-icon').exists()).toBe(false)
  })

  it('renders a folder node correctly', () => {
    const wrapper = mountTreeItem(folderNode)
    expect(wrapper.text()).toContain('test-folder')
    expect(wrapper.find('.toggle-icon').exists()).toBe(true)
    expect(wrapper.find('.toggle-icon').classes()).not.toContain('open')
  })

  it('draws a directory\'s disclosure arrow as one triangle icon, open or closed', async () => {
    const wrapper = mountTreeItem(folderNode)
    const arrow = () => wrapper.find('.toggle-icon')

    expect(arrow().find('svg').attributes('data-icon')).toBe('triangle')
    expect(arrow().classes()).not.toContain('open')

    await arrow().trigger('click')

    // The same icon rotated by CSS, not a second one swapped in.
    expect(arrow().find('svg').attributes('data-icon')).toBe('triangle')
    expect(arrow().classes()).toContain('open')
  })

  it('marks a directory as a story or as a plain folder, by space', () => {
    space.value = 'stories'
    expect(mountTreeItem(folderNode).find('.icon').attributes('data-icon')).toBe('book')

    space.value = 'notes'
    expect(mountTreeItem(folderNode).find('.icon').attributes('data-icon')).toBe('folder')
  })

  it('shows a file the same way in either space', () => {
    space.value = 'notes'
    expect(mountTreeItem(fileNode).find('.icon').attributes('data-icon')).toBe('page')
  })

  describe('while a tag filter is on', () => {
    const mountFiltering = (filtering: ReturnType<typeof ref<boolean>>) =>
      mount(TreeItem, {
        props: { node: folderNode, level: 0 },
        global: { provide: { treeContext: { space, filtering, onAction: mockOnAction } } }
      })

    it('draws a directory open and shows what is in it, without being clicked', () => {
      const wrapper = mountFiltering(ref(true))
      expect(wrapper.find('.toggle-icon').classes()).toContain('open')
      expect(wrapper.find('.tree-children').exists()).toBe(true)
    })

    it('draws it closed again once the filter is off', async () => {
      const filtering = ref(true)
      const wrapper = mountFiltering(filtering)
      filtering.value = false
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tree-children').exists()).toBe(false)
    })

    it('keeps a directory the writer opened open after the filter is off', async () => {
      const filtering = ref(false)
      const wrapper = mountFiltering(filtering)
      await wrapper.find('.toggle-icon').trigger('click')
      filtering.value = true
      await wrapper.vm.$nextTick()
      filtering.value = false
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.tree-children').exists()).toBe(true)
    })

    it('leaves a directory closed when no filter is provided at all', () => {
      expect(mountTreeItem(folderNode).find('.tree-children').exists()).toBe(false)
    })
  })

  it('toggles folder expansion when the disclosure triangle is clicked', async () => {
    const wrapper = mountTreeItem(folderNode)
    const toggle = wrapper.find('.toggle-icon')

    // Initially closed
    expect(wrapper.find('.tree-children').exists()).toBe(false)

    // Click to open
    await toggle.trigger('click')
    expect(wrapper.find('.toggle-icon').classes()).toContain('open')
    expect(wrapper.find('.tree-children').exists()).toBe(true)
    expect(wrapper.findComponent(TreeItem).exists()).toBe(true)

    // Click to close
    await toggle.trigger('click')
    expect(wrapper.find('.tree-children').exists()).toBe(false)
  })

  it('applies correct indentation based on level', () => {
    const level = 2
    const wrapper = mountTreeItem(fileNode, level)
    const content = wrapper.find('.tree-node-content')
    // padding-left: (level * 24 + 16)px => (2 * 24 + 16) = 64px
    expect(content.attributes('style')).toContain('padding-left: 64px')
  })

  it('shows and hides context menu', async () => {
    const wrapper = mountTreeItem(fileNode)
    const trigger = wrapper.find('.node-actions-trigger')
    
    expect(wrapper.find('.context-menu').exists()).toBe(false)
    
    await trigger.trigger('click')
    expect(wrapper.find('.context-menu').exists()).toBe(true)
    
    await trigger.trigger('click')
    expect(wrapper.find('.context-menu').exists()).toBe(false)
  })

  it('calls onAction for file edit', async () => {
    const wrapper = mountTreeItem(fileNode)
    await wrapper.find('.node-actions-trigger').trigger('click')
    
    const editAction = wrapper.findAll('.context-menu div').find(el => el.text() === 'Edit')
    await editAction?.trigger('click')
    
    expect(mockOnAction).toHaveBeenCalledWith('edit', fileNode)
  })

  it('calls onAction with parentId for creating file in folder', async () => {
    const wrapper = mountTreeItem(folderNode)
    await wrapper.find('.node-actions-trigger').trigger('click')
    
    const newFileAction = wrapper.findAll('.context-menu div').find(el => el.text() === 'New File')
    await newFileAction?.trigger('click')
    
    // handleAction uses onAction('create-file', null, props.node.id)
    expect(mockOnAction).toHaveBeenCalledWith('create-file', null, folderNode.id)
  })

  describe('in the stories space', () => {
    const chapterNode: FileSystemNode = {
      id: '4a1b2c3d4e5f6071',
      name: 'chapter-one.ink',
      type: 'F',
      parentId: '5a1b2c3d4e5f6071'
    }

    it('navigates to the dashboard on a directory click, without toggling', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(folderNode)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'dashboard',
        params: { space: 'stories', id: folderNode.id }
      })
      expect(wrapper.find('.tree-children').exists()).toBe(false)
    })

    it('still expands on a click on the disclosure triangle', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(folderNode)

      await wrapper.find('.toggle-icon').trigger('click')

      expect(wrapper.find('.tree-children').exists()).toBe(true)
      expect(mockPush).not.toHaveBeenCalled()
    })

    it('navigates to the editor on a chapter click', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(chapterNode)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'write',
        params: { space: 'stories', id: chapterNode.parentId, fileId: chapterNode.id }
      })
    })

    it('navigates to the root write route on a one-shot click, which has no directory', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(fileNode)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'write-root',
        params: { space: 'stories', fileId: fileNode.id }
      })
    })
  })

  describe('in the notes space', () => {
    it('navigates to a note in a folder by the folder and the note', async () => {
      space.value = 'notes'
      const note: FileSystemNode = { ...fileNode, parentId: folderNode.id }
      const wrapper = mountTreeItem(note)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'write',
        params: { space: 'notes', id: folderNode.id, fileId: note.id }
      })
    })

    it('navigates to a note at the root by the note alone', async () => {
      space.value = 'notes'
      const wrapper = mountTreeItem(fileNode)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'write-root',
        params: { space: 'notes', fileId: fileNode.id }
      })
    })

    it('navigates to a notes folder\'s page on a click, without expanding it', async () => {
      space.value = 'notes'
      const wrapper = mountTreeItem(folderNode)

      await wrapper.find('.tree-node-content').trigger('click')

      expect(mockPush).toHaveBeenCalledWith({
        name: 'dashboard',
        params: { space: 'notes', id: folderNode.id }
      })
      expect(wrapper.find('.tree-children').exists()).toBe(false)
    })

    it('omits Delete from a notes folder\'s menu too -- it is on the folder\'s page', async () => {
      space.value = 'notes'
      const wrapper = mountTreeItem(folderNode)

      await wrapper.find('.node-actions-trigger').trigger('click')

      const entries = wrapper.findAll('.context-menu div').map((el) => el.text())
      expect(entries).toEqual(['New File', 'Edit'])
    })
  })

  describe('deleting a story directory', () => {
    it('omits Delete from the sidebar menu -- it moved to the dashboard', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(folderNode)

      await wrapper.find('.node-actions-trigger').trigger('click')

      const entries = wrapper.findAll('.context-menu div').map((el) => el.text())
      expect(entries).toEqual(['New File', 'Edit'])
    })

    it('still offers Delete on a chapter', async () => {
      space.value = 'stories'
      const wrapper = mountTreeItem(fileNode)

      await wrapper.find('.node-actions-trigger').trigger('click')

      const entries = wrapper.findAll('.context-menu div').map((el) => el.text())
      expect(entries).toContain('Delete')
    })
  })

  describe('git marks', () => {
    const change = (over: Record<string, unknown>) => ({
      path: 'stories/example/chapters/one.ink', state: 'modified', staged: false, unstaged: true,
      id: fileNode.id, dir: 's1', committable: true, ...over,
    })

    const mountWith = (node: FileSystemNode, marks: Record<string, string>, changes: Record<string, unknown> = {}) =>
      mount(TreeItem, {
        props: { node, level: 0 },
        global: {
          provide: {
            treeContext: {
              space: ref('stories'),
              marks: ref(new Map(Object.entries(marks))),
              changes: ref(new Map(Object.entries(changes))),
              onAction: mockOnAction,
            },
          },
        },
      })

    const menuEntries = async (wrapper: ReturnType<typeof mountWith>) => {
      await wrapper.find('.node-actions-trigger').trigger('click')
      return wrapper.findAll('.context-menu div').map((d) => d.text())
    }

    it('draws no dot on a clean row', () => {
      expect(mountWith(fileNode, {}).find('.git-mark').exists()).toBe(false)
    })

    it('draws a hollow dot for a changed file and a filled one for a staged file, named in words', () => {
      const changed = mountWith(fileNode, { [fileNode.id]: 'changed' }).find('.git-mark')
      expect(changed.classes()).toContain('changed')
      expect(changed.attributes('title')).toBe('Changed since the last commit')
      expect(changed.attributes('aria-label')).toBe('Changed since the last commit')

      const staged = mountWith(fileNode, { [fileNode.id]: 'staged' }).find('.git-mark')
      expect(staged.classes()).toContain('staged')
      expect(staged.attributes('aria-label')).toBe('Staged for the next commit')
    })

    it("draws a story's dot, and offers a story no git entries", async () => {
      const wrapper = mountWith(folderNode, { [folderNode.id]: 'changed' })
      expect(wrapper.find('.git-mark').exists()).toBe(true)
      expect(await menuEntries(wrapper)).toEqual(['New File', 'Edit'])
    })

    it('offers Stage and Reset for a modified file that is not staged', async () => {
      const wrapper = mountWith(fileNode, { [fileNode.id]: 'changed' }, { [fileNode.id]: change({}) })
      expect(await menuEntries(wrapper)).toEqual(['Edit', 'Stage', 'Reset…', 'Delete'])
    })

    it('offers Unstage and Reset for a staged file, and both Stage and Unstage for one edited after staging', async () => {
      const staged = mountWith(fileNode, { [fileNode.id]: 'staged' }, { [fileNode.id]: change({ staged: true, unstaged: false }) })
      expect(await menuEntries(staged)).toEqual(['Edit', 'Unstage', 'Reset…', 'Delete'])

      const both = mountWith(fileNode, { [fileNode.id]: 'changed' }, { [fileNode.id]: change({ staged: true }) })
      expect(await menuEntries(both)).toEqual(['Edit', 'Stage', 'Unstage', 'Reset…', 'Delete'])
    })

    it('offers no Reset for a new file, which has no last commit to go back to', async () => {
      const wrapper = mountWith(fileNode, { [fileNode.id]: 'changed' }, { [fileNode.id]: change({ state: 'untracked' }) })
      expect(await menuEntries(wrapper)).toEqual(['Edit', 'Stage', 'Delete'])
    })

    it('offers Commit for a changed file when the tree says it can, and not while it runs', async () => {
      const mountCommit = (committing: Set<string>) =>
        mount(TreeItem, {
          props: { node: fileNode, level: 0 },
          global: {
            provide: {
              treeContext: {
                space: ref('stories'),
                marks: ref(new Map([[fileNode.id, 'changed']])),
                changes: ref(new Map([[fileNode.id, change({})]])),
                canCommit: ref(true),
                committing: ref(committing),
                onAction: mockOnAction,
              },
            },
          },
        })

      const idle = mountCommit(new Set())
      expect(await menuEntries(idle)).toEqual(['Edit', 'Stage', 'Commit', 'Reset…', 'Delete'])
      await idle.findAll('.context-menu div').find((d) => d.text() === 'Commit')!.trigger('click')
      expect(mockOnAction).toHaveBeenCalledWith('commit', fileNode)

      const running = mountCommit(new Set([fileNode.id]))
      expect(await menuEntries(running)).not.toContain('Commit')
      expect(running.find('.git-mark').classes()).toContain('committing')
      expect(running.find('.git-mark').attributes('aria-label')).toBe('Committing…')
    })

    it('offers no Commit for a clean file, even when the tree can commit', async () => {
      const wrapper = mount(TreeItem, {
        props: { node: fileNode, level: 0 },
        global: {
          provide: {
            treeContext: {
              space: ref('stories'), marks: ref(new Map()), changes: ref(new Map()),
              canCommit: ref(true), committing: ref(new Set()), onAction: mockOnAction,
            },
          },
        },
      })
      expect(await menuEntries(wrapper)).toEqual(['Edit', 'Delete'])
    })

    it('offers Summarise when the tree says it can, and marks even a clean file while it runs', async () => {
      const mountSummary = (summarising: Set<string>) =>
        mount(TreeItem, {
          props: { node: fileNode, level: 0 },
          global: {
            provide: {
              treeContext: {
                space: ref('notes'),
                canSummarise: ref(true),
                summarising: ref(summarising),
                onAction: mockOnAction,
              },
            },
          },
        })

      const idle = mountSummary(new Set())
      expect(await menuEntries(idle)).toEqual(['Edit', 'Summarise', 'Delete'])
      expect(idle.find('.git-mark').exists()).toBe(false)
      await idle.findAll('.context-menu div').find((d) => d.text() === 'Summarise')!.trigger('click')
      expect(mockOnAction).toHaveBeenCalledWith('summarise', fileNode)

      const running = mountSummary(new Set([fileNode.id]))
      expect(await menuEntries(running)).toEqual(['Edit', 'Delete'])
      expect(running.find('.git-mark').classes()).toContain('summarising')
      expect(running.find('.git-mark').attributes('aria-label')).toBe('Summarising…')
    })

    it('offers only Edit and Delete for a clean file', async () => {
      expect(await menuEntries(mountWith(fileNode, {}))).toEqual(['Edit', 'Delete'])
    })

    it('reports the chosen entry with the node', async () => {
      const wrapper = mountWith(fileNode, { [fileNode.id]: 'changed' }, { [fileNode.id]: change({}) })
      await wrapper.find('.node-actions-trigger').trigger('click')
      await wrapper.findAll('.context-menu div').find((d) => d.text() === 'Stage')!.trigger('click')
      expect(mockOnAction).toHaveBeenCalledWith('stage', fileNode)
    })
  })
})
