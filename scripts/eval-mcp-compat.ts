import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { inventoryOf, markdownOf } from './eval-mcp/compat.ts'
import { bootLocal } from './eval-mcp/local.ts'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'eval-mcp-compat' },
      'skip-build': { type: 'boolean', default: false },
    },
  })
  const { server, provision } = await bootLocal(!values['skip-build'])
  try {
    const key = { model: 'none', task: 'compat', run: 1, pair: 'compat' }
    const full = await (await provision({ ...key, profile: 'full' })).mcp.list()
    const editorial = await (await provision({ ...key, profile: 'editorial' })).mcp.list()
    const inventory = inventoryOf(full.tools, editorial.tools)
    writeFileSync(`${values.out}.json`, `${JSON.stringify(inventory, null, 2)}\n`)
    writeFileSync(`${values.out}.md`, markdownOf(inventory))
    process.stdout.write(`${markdownOf(inventory).split('\n')[0]}\n`)
  } finally {
    await server.close()
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `eval-mcp-compat: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
