const IN_CI = 'eval-mcp-local: refuses to run in CI, where it would spend the API key on every push'

async function main(): Promise<void> {
  const { parseArgs } = await import('node:util')
  const { commonOf, preflightOf, revisionOf, runAgainst, SHARED } = await import('./eval-mcp.ts')
  const { values } = parseArgs({
    options: { ...SHARED, 'skip-build': { type: 'boolean', default: false } },
  })
  const common = commonOf(values)
  process.stdout.write(`${preflightOf(common).join('\n')}\n`)
  if (common.preflight) return
  const { bootLocal } = await import('./eval-mcp/local.ts')
  const { server, provision, corpus } = await bootLocal(!values['skip-build'])
  try {
    await runAgainst({ ...common, provision, corpus, revision: await revisionOf() })
  } finally {
    await server.close()
  }
}

if (process.env['CI'] !== undefined) {
  process.stderr.write(`${IN_CI}\n`)
  process.exitCode = 1
} else {
  main().catch(async (error: unknown) => {
    const { safely } = await import('./eval-mcp/provider.ts')
    process.stderr.write(`eval-mcp-local: ${safely(error)}\n`)
    process.exitCode = 1
  })
}
