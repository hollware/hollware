import type { TextFile, Violation } from './types.ts'

export const PLACED = 'packages/server/src/site/near.ts'

const OPENS =
  /\b(?:idFromName|idFromString|newUniqueId|getByName)\b|(?<!['"`])\bSITES\b(?!\s*:)(?!['"`])|\[\s*['"`]SITES\b/

export function checkPlacedStores(sources: readonly TextFile[]): Violation[] {
  return sources
    .filter((source) => source.path !== PLACED && OPENS.test(source.text))
    .map((source) => ({
      rule: 'placed-stores/unplaced',
      file: source.path,
      message: `opens the store of a site outside atSite() of ${PLACED}: Cloudflare makes a Durable Object for good near its first caller, which may be a cron on another continent, and atSite() asks for the region of the database`,
    }))
}
