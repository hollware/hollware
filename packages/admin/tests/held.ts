import { createDraft, type Held } from '../app/lib/draft.ts'

export function heldOf<Read>(read: Read): Held<Read> {
  const draft = createDraft<Read, null>({
    read: () => read,
    part: () => null,
    fill: () => {},
    values: () => null,
  })
  draft.settle()
  const held = draft.held()
  if (held === null) {
    throw new Error('A draft that was settled on nothing holds nothing')
  }
  return held
}
