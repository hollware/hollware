import { readProjectConfig } from './cloudflare-config.ts'
import { UsageError } from './errors.ts'
import type { Io } from './io.ts'

export async function publicUrlOf(
  io: Pick<Io, 'cwd' | 'mode'>,
  flag: string | undefined,
): Promise<string | undefined> {
  if (flag !== undefined) {
    if (!URL.canParse(flag)) throw new UsageError(`--url is no URL: ${flag}`)
    return new URL(flag).origin
  }
  const project = await readProjectConfig(io.cwd, io.mode)
  const vars = project?.wrangler['vars']
  const url =
    typeof vars === 'object' && vars !== null && 'HOLLWARE_PUBLIC_URL' in vars
      ? vars.HOLLWARE_PUBLIC_URL
      : undefined
  return typeof url === 'string' && URL.canParse(url) ? new URL(url).origin : undefined
}

export function setupLink(url: string | undefined, secret: string): string {
  return `${url ?? '<your Hollware URL>'}/setup#invitation=${secret}`
}
