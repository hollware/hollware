export type AccountApp = {
  readonly grantId: string
  readonly name: string
  readonly scopes: string[]
  readonly site: string | null
  readonly createdAt: string
  readonly admin: boolean | null
}

export type AppKind = 'admin' | 'app' | 'unclassified'

export type AppRow = AccountApp & { readonly id: string; readonly kind: AppKind }

const kindOf = (app: AccountApp): AppKind =>
  app.admin === null ? 'unclassified' : app.admin ? 'admin' : 'app'

export function appRows(all: readonly AccountApp[]): AppRow[] {
  const admin = all.find((app) => app.admin === true)
  return [
    ...(admin === undefined ? [] : [{ ...admin, id: 'admin', kind: 'admin' as const }]),
    ...all
      .filter((app) => app.admin !== true)
      .map((app) => ({ ...app, id: app.grantId, kind: kindOf(app) })),
  ]
}

export const revocable = (row: AppRow) => row.kind === 'app'

export const publishesAlone = (row: AppRow) =>
  row.kind !== 'admin' && row.scopes.includes('content:publish')
