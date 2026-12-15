import { OPERATIONS } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import { INSTRUCTIONS } from '../../src/mcp/instructions.ts'
import { endpointWith, rpc } from './support.ts'

describe('the instructions of the server', () => {
  it('reach a client of either era when it starts', async () => {
    const { endpoint } = endpointWith()

    const legacy = await rpc(endpoint, 'legacy', 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'raw-client', version: '0.0.0' },
    })
    const modern = await rpc(endpoint, 'modern', 'server/discover')

    const text = String(legacy.result.instructions)
    expect(text.split('\n')[0]).toBe(
      'Hollware is the CMS of a site, and you write its content in Markdown.',
    )
    expect(modern.result.instructions).toBe(text)
  })

  it('lead an agent through a ChangeSet to a person, and to publish only when asked', () => {
    const lines = INSTRUCTIONS.split('\n')
    const at = (name: string) => lines.findIndex((line) => line.includes(name))

    expect([
      at('create_changeset'),
      at('get_changeset'),
      at('request_review'),
      at('rebase_changeset'),
      at('publish puts'),
    ]).toEqual([2, 6, 6, 7, 8])
    expect(lines[8]).toContain('only when you are asked to')
  })

  it('lead an agent to change one part of an entry by its hash, after the whole file', () => {
    const lines = INSTRUCTIONS.split('\n')
    const at = (name: string) => lines.findIndex((line) => line.includes(name))

    expect([at('update_draft and the version'), at('update_section'), at('update_fields')]).toEqual(
      [3, 4, 4],
    )
    expect(lines[4]).toContain(
      'read get_entry with outline first, which gives the id, heading and hash of each section of the body and no body, then get_entry with sections and the id of that one, instead of the whole entry',
    )
  })

  it('lead an agent to filter and order what the site publishes by its indexed fields', () => {
    const lines = INSTRUCTIONS.split('\n')

    expect(lines[10]).toContain(
      'list_entries with published lists what the site publishes: where filters it by the fields describe_site marks with x-hollware index',
    )
  })

  it('name only the tools the server has and the outcomes they answer', () => {
    const known = new Set(
      OPERATIONS.flatMap((operation) => [operation.name, ...Object.keys(operation.outcomes)]),
    )

    const named = INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []

    expect(named.filter((name) => !known.has(name))).toEqual([])
    expect([...new Set(named)]).toEqual([
      'describe_site',
      'create_changeset',
      'create_draft',
      'update_draft',
      'move_entry',
      'get_entry',
      'update_section',
      'insert_section',
      'move_section',
      'delete_section',
      'update_fields',
      'get_changeset',
      'preview_changeset',
      'request_review',
      'activate_changeset',
      'rebase_changeset',
      'resolve_item',
      'pending_review',
      'needs_acknowledgement',
      'upload_asset',
      'request_upload',
      'complete_upload',
      'list_entries',
    ])
  })
})
