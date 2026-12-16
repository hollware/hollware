import { createApp, defineComponent, h, nextTick, ref, Suspense } from 'vue'
import { describe, expect, it } from 'vite-plus/test'

import { HollwareContent } from '../src/index.ts'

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

async function settled() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
}

describe('<HollwareContent> in the browser', () => {
  it.each([false, true])(
    'keeps the state of mapped components through an update of the page, blockIds %s',
    async (blockIds) => {
      let mounts = 0
      const Field = defineComponent({
        props: { name: { type: String, default: undefined } },
        setup(props) {
          const mount = ++mounts
          return () => h('input', { name: props.name, 'data-mount': mount })
        },
      })
      const count = ref(0)
      const Page = defineComponent({
        setup() {
          return () =>
            h('main', { 'data-count': count.value }, [
              h(Suspense, null, {
                default: () =>
                  h(HollwareContent, {
                    entry: { document: form },
                    components: { Field },
                    blocks,
                    blockIds,
                  }),
              }),
            ])
        },
      })
      const container = document.createElement('div')
      const app = createApp(Page)
      app.mount(container)
      await settled()
      const before = [...container.querySelectorAll('input')]
      for (const input of before) input.value = `typed ${input.name}`

      count.value += 1
      await settled()
      const after = [...container.querySelectorAll('input')]

      expect([
        container.querySelector('main')?.getAttribute('data-count'),
        mounts,
        after.length === 2 && after.every((input, at) => input === before[at]),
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
      app.unmount()
    },
  )
})
