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
}

const encoder = new TextEncoder()

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function rootText(items: readonly { path: string; blob_hash: string | null }[]): string {
  return items.map((item) => `${item.path}\u0000${item.blob_hash ?? '-'}\n`).join('')
}
