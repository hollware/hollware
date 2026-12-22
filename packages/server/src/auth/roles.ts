import type { Role, Scope } from '@hollware/core'

export { effectiveScopes, isRole, ROLE_SCOPES, ROLES, type Role } from '@hollware/core'

export function mayAssign(scopes: readonly Scope[], role: Role): boolean {
  if (role === 'owner') return scopes.includes('site:owner')
  return scopes.includes('schema:admin')
}

export function legacyRoleOf(role: Role): 'owner' | 'editor' | 'reviewer' {
  if (role === 'owner' || role === 'admin') return 'owner'
  return role === 'editor' ? 'editor' : 'reviewer'
}
