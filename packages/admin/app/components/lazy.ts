import { parseForEditing, stringifyBody } from '@hollware/core'
import { defineAsyncComponent } from 'vue'

const loadEntryEditor = async () => {
  const [editor] = await Promise.all([
    import('./EntryEditor.vue'),
    parseForEditing(''),
    stringifyBody({ nodes: [], frontmatter: {}, meta: {} }),
  ])
  return editor
}
const loadMarkdownEditor = () => import('./MarkdownEditor.vue')

export const DiffView = defineAsyncComponent(() => import('./DiffView.vue'))
export const EntryEditor = defineAsyncComponent(loadEntryEditor)
export const MarkdownEditor = defineAsyncComponent(loadMarkdownEditor)

export const loadEditor = (markdown: boolean): Promise<unknown> =>
  markdown ? loadMarkdownEditor() : loadEntryEditor()
