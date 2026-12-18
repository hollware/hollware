import { commonmarkLanguage, markdownKeymap, pasteURLAsLink } from '@codemirror/lang-markdown'
import type { Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'

export const markdownLanguage: Extension = commonmarkLanguage
export const markdownEditing: Extension = [keymap.of([...markdownKeymap]), pasteURLAsLink]
