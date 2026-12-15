import type { Scope } from '@hollware/core'
import type { ScopeChallengeHandler } from '@modelcontextprotocol/server'
import { authorize } from '../boundary.ts'
import type { Tool } from './tools.ts'

export function scopeChallenge(tool: Tool, onDenied: () => void): ScopeChallengeHandler {
  return ({ authInfo }) => {
    const scopes = (authInfo?.scopes ?? []) as readonly Scope[]
    if (authorize(tool, { scopes }).allowed) return undefined
    onDenied()
    return {
      scopes: tool.scopes,
      errorDescription: `${tool.spec.name} requires: ${tool.scopes.join(' ')}`,
    }
  }
}
