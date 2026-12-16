import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vite-plus/test'

import { HollwareContent } from '../src/index.ts'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const form = {
  nodes: [
    ['field', { name: 'first' }],
    ['field', { name: 'second' }],
  ],
  frontmatter: {},
  meta: {},
}
const blocks = [
  { id: 'blk_first', name: 'field', parent: null, slot: null, path: [0], hash: 'h' },
  { id: 'blk_second', name: 'field', parent: null, slot: null, path: [1], hash: 'h' },
]

describe('<HollwareContent> in the browser', () => {
  it.each([false, true])(
    'keeps the state of mapped components through an update of the page, blockIds %s',
    async (blockIds) => {
      let mounts = 0
      function Field(props: { readonly name?: string; readonly 'data-hw-block'?: string }) {
        const [mount] = useState(() => ++mounts)
        return <input name={props.name} data-mount={mount} data-hw-block={props['data-hw-block']} />
      }
      let update = () => {}
      function Page() {
        const [count, setCount] = useState(0)
        update = () => setCount(count + 1)
        return (
          <main data-count={count}>
            <HollwareContent
              entry={{ document: form }}
              components={{ Field }}
              blocks={blocks}
              blockIds={blockIds}
            />
          </main>
        )
      }
      const container = document.createElement('div')
      const root = createRoot(container)
      await act(async () => {
        root.render(<Page />)
      })
      const before = [...container.querySelectorAll('input')]
      for (const input of before) input.value = `typed ${input.name}`

      await act(async () => {
        update()
      })
      const after = [...container.querySelectorAll('input')]

      expect([
        container.querySelector('main')?.getAttribute('data-count'),
        mounts,
        after.every((input, at) => input === before[at]),
        after.map((input) => [input.value, input.getAttribute('data-hw-block')]),
      ]).toEqual([
        '1',
        2,
        true,
        [
          ['typed first', blockIds ? 'blk_first' : null],
          ['typed second', blockIds ? 'blk_second' : null],
        ],
      ])
      await act(async () => {
        root.unmount()
      })
    },
  )
})
