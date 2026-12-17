import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import {
  acceptedBreaks,
  asksForMajor,
  carriersOf,
  coreVersionOf,
  inPreMode,
  majorsSince,
  partsAt,
  promisedTag,
  verdictOf,
} from './api-check.ts'

describe('the public API a commit kept', () => {
  it('reads each part whole, however large, leaves out one it lacks, and fails on one it cannot read', () => {
    const root = mkdtempSync(join(tmpdir(), 'api-parts-'))
    const git = (...argv: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...argv], {
        cwd: root,
      })
    try {
      const large = { text: 'a'.repeat(2_000_000) }
      mkdirSync(join(root, 'api'))
      writeFileSync(join(root, 'api', 'mcp.json'), JSON.stringify(large))
      writeFileSync(join(root, 'api', 'broken.json'), '{')
      git('init', '-q')
      git('add', '.')
      git('commit', '-qm', 'one')

      expect(partsAt(root, 'HEAD', ['mcp.json', 'ops.json'])).toEqual({ 'mcp.json': large })
      expect(partsAt(root, 'HEAD', ['ops.json'])).toBeNull()
      expect(() => partsAt(root, 'HEAD', ['broken.json'])).toThrow(SyntaxError)
      expect(() => partsAt(root, 'no-such-ref', ['mcp.json'])).toThrow('no-such-ref')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the release that holds the promise of the public API', () => {
  it('is none before 1.0.0-rc.0, whatever 0.x says', () => {
    expect(promisedTag(['@hollware/core@0.10.0', '@hollware/core@0.11.0', 'hollware@1.0.0'])).toBe(
      null,
    )
  })

  it('is the newest candidate, by number, before 1.0.0', () => {
    expect(
      promisedTag([
        '@hollware/core@0.11.0',
        '@hollware/core@1.0.0-rc.2',
        '@hollware/core@1.0.0-rc.10',
        '@hollware/core@1.0.0-rc.9',
      ]),
    ).toBe('@hollware/core@1.0.0-rc.10')
  })

  it('is the release over its candidates, and the newest minor after it', () => {
    expect(promisedTag(['@hollware/core@1.0.0-rc.3', '@hollware/core@1.0.0'])).toBe(
      '@hollware/core@1.0.0',
    )
    expect(
      promisedTag(['@hollware/core@1.0.0', '@hollware/core@1.2.0', '@hollware/core@1.10.1']),
    ).toBe('@hollware/core@1.10.1')
  })
})

describe('a break of the public API carried by a major version', () => {
  const major = "---\n'@hollware/server': major\n'@hollware/nuxt': major\n---\n\nThe beacon goes.\n"
  const minor = "---\n'@hollware/admin': minor\n---\n\nA new section.\n"

  it('reads the bump of each package in the front matter, and only there', () => {
    expect(asksForMajor(major)).toBe(true)
    expect(asksForMajor('---\n"hollware": major\n---\n')).toBe(true)
    expect(asksForMajor(minor)).toBe(false)
    expect(asksForMajor("---\n'@hollware/core': patch\n---\n\nNot a major version: major\n")).toBe(
      false,
    )
  })

  it('counts a major changeset made since the release, pending or moved to pre/ by a version commit', () => {
    const changesets = [
      { name: 'beacon.md', text: major },
      { name: 'admin.md', text: minor },
      { name: 'old-major.md', text: major },
    ]
    expect(majorsSince(changesets, new Set(['old-major.md']))).toEqual(['beacon.md'])
    expect(majorsSince(changesets, new Set(['beacon.md', 'old-major.md']))).toEqual([])
  })
})

describe('a break of the public API carried by the version of the packages', () => {
  const major = "---\n'@hollware/core': major\n---\n\nHollware 2.0.\n"

  it('is a major version above the release, once Version Packages consumed the major changeset', () => {
    expect([
      carriersOf([], new Set(), '2.0.0', '@hollware/core@1.15.0'),
      carriersOf([], new Set(), '2.0.0-rc.1', '@hollware/core@1.15.0'),
      carriersOf([], new Set(), '1.16.0', '@hollware/core@1.15.0'),
      carriersOf([], new Set(), '2.0.0', '@hollware/core@2.0.0-rc.1'),
      carriersOf([], new Set(), '2.0.0', 'main'),
      carriersOf([{ name: 'two.md', text: major }], new Set(), '1.15.0', '@hollware/core@1.15.0'),
    ]).toEqual([['@hollware/core@2.0.0'], ['@hollware/core@2.0.0-rc.1'], [], [], [], ['two.md']])
  })

  it('reads the version from the manifest of @hollware/core', () => {
    const root = mkdtempSync(join(tmpdir(), 'api-check-'))
    try {
      mkdirSync(join(root, 'packages', 'core'), { recursive: true })
      writeFileSync(join(root, 'packages', 'core', 'package.json'), '{ "version": "2.0.0" }')
      expect(coreVersionOf(root)).toBe('2.0.0')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('what the check answers to a change of the public API', () => {
  it('lets through what breaks nothing, in pre mode or not', () => {
    expect([verdictOf([], [], false), verdictOf([], [], true)]).toEqual(['fits', 'fits'])
  })

  it('takes a break with a major changeset, and refuses one without it', () => {
    expect(verdictOf(['exports a: is gone'], ['beacon.md'], false)).toBe('carried')
    expect(verdictOf(['exports a: is gone'], [], false)).toBe('refused')
  })

  it('refuses every break of a release candidate, whatever its changesets say', () => {
    expect(verdictOf(['exports a: is gone'], ['beacon.md'], true)).toBe('frozen')
    expect(verdictOf(['exports a: is gone'], [], true)).toBe('frozen')
  })

  it('reads pre mode from .changeset/pre.json, and nothing else', () => {
    expect([
      inPreMode('{ "mode": "pre", "tag": "rc" }'),
      inPreMode('{ "mode": "exit", "tag": "rc" }'),
      inPreMode(null),
      inPreMode('not json'),
    ]).toEqual([true, false, false, false])
  })
})

describe('a break the maintainer accepted for one minor version', () => {
  const accepted = JSON.stringify({
    against: '@hollware/core@1.4.0',
    reason: 'Only the maintainer runs Hollware.',
    breaks: ['mcp delete_site: now asks for site:owner'],
  })

  it('is each line it lists, against the release it names, with a reason', () => {
    expect([...acceptedBreaks(accepted, '@hollware/core@1.4.0')]).toEqual([
      'mcp delete_site: now asks for site:owner',
    ])
  })

  it('is nothing against another release, without a reason, or from a file that is no JSON', () => {
    const unreasoned = JSON.stringify({ ...JSON.parse(accepted), reason: ' ' })
    expect(
      [
        acceptedBreaks(accepted, '@hollware/core@1.5.0'),
        acceptedBreaks(unreasoned, '@hollware/core@1.4.0'),
        acceptedBreaks('{', '@hollware/core@1.4.0'),
        acceptedBreaks(null, '@hollware/core@1.4.0'),
      ].map((set) => set.size),
    ).toEqual([0, 0, 0, 0])
  })
})
