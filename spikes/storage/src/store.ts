export interface Pointer {
  readonly releaseId: string | null
  readonly seq: number
}

export interface Sealed {
  readonly generation: number
  readonly root: string
}

export type Activation =
  | { readonly ok: true; readonly releaseId: string; readonly seq: number }
  | { readonly ok: false }

export interface ReleaseStore {
  ensureSite(site: string): Promise<void>
  writeDraft(site: string, changeset: string, path: string, body: string | null): Promise<number>
  seal(site: string, changeset: string): Promise<Sealed>
  activate(
    site: string,
    changeset: string,
    generation: number,
    expected: Pointer,
  ): Promise<Activation>
  readPublished(site: string, path: string): Promise<string | null>
  pointer(site: string): Promise<Pointer>
  events(site: string): Promise<number>
  seed(site: string, from: number, count: number): Promise<void>
  size(site: string): Promise<number>
}

const encoder = new TextEncoder()

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function rootText(items: readonly { path: string; blob_hash: string | null }[]): string {
  return items.map((item) => `${item.path}\u0000${item.blob_hash ?? '-'}\n`).join('')
}

export const SEED_RELEASE = 'genesis'

export function pathOf(index: number): string {
  return `/pages/${index}`
}

const FILLER =
  'Hollware keeps every published page in a release, and a release only moves when an approved generation wins the pointer. '

export function bodyOf(index: number, salt = ''): string {
  return `# Page ${index}${salt}\n\n${FILLER.repeat(16)}`
}

export function chunks<Item>(items: readonly Item[], size: number): Item[][] {
  const out: Item[][] = []
  for (let start = 0; start < items.length; start += size)
    out.push(items.slice(start, start + size))
  return out
}
