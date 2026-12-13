import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

import { createProject, setUpProject, type Project } from '../v0.1/support/project.ts'

const CORPUS = join(import.meta.dirname, '..', '..', 'fixtures', 'content', 'blog')
const POST = 'blog/en/edge-caching-basics.md'

let project: Project
let url = ''
let tokenFile = ''

beforeAll(async () => {
  project = createProject()
  const token = await setUpProject(project)
  url = await project.start()
  tokenFile = project.writeSecret('token', `${token}\n`)
})

afterAll(async () => {
  await project.close()
})

interface Section {
  id: string
  heading: string | null
  hash: string
}

function sectionsOf(directory: string): Section[] {
  const manifest = JSON.parse(readFileSync(join(directory, '_export.json'), 'utf8'))
  return manifest.entries[POST].sections
}

function editPost(directory: string, find: string, replace: string): void {
  const path = join(directory, POST)
  const markdown = readFileSync(path, 'utf8')
  expect(markdown).toContain(find)
  writeFileSync(path, markdown.replace(find, replace))
}

const cli = (...args: string[]) =>
  project.hollware(...args, '--url', url, '--token-file', tokenFile)

const lastLines = (output: string, count: number) => output.trimEnd().split('\n').slice(-count)

it('AC-2.0-23: an export edited outside Hollware goes back section by section, keeping the ids, and never over a change of the site', async () => {
  const content = join(project.scratch, 'content')
  mkdirSync(content)
  cpSync(CORPUS, join(content, 'blog'), { recursive: true })
  expect((await cli('import', content)).code).toBe(0)

  const first = join(project.scratch, 'first')
  expect((await cli('export', first)).code).toBe(0)
  const unchanged = await cli('import', first)
  expect(lastLines(unchanged.output, 1)).toEqual(['Drafts: 0 created, 0 updated, 10 unchanged.'])
  expect(project.siteQuery('SELECT count(*) AS n FROM revisions')[0]).toEqual([{ n: 10 }])

  const before = sectionsOf(first)
  editPost(
    first,
    '3. A publish makes the page public.',
    '3. A publish makes the page public at once.',
  )
  const edited = await cli('import', first)
  expect(edited.code).toBe(0)
  expect(lastLines(edited.output, 1)).toEqual(['Drafts: 0 created, 1 updated, 9 unchanged.'])

  const second = join(project.scratch, 'second')
  expect((await cli('export', second)).code).toBe(0)
  const after = sectionsOf(second)
  expect(after.map((section) => section.id)).toEqual(before.map((section) => section.id))
  expect(
    after.filter((section, at) => section.hash !== before[at]?.hash).map((one) => one.heading),
  ).toEqual(['How it works'])
  expect(sectionsOf(first)).toEqual(after)

  editPost(first, 'needs **fast reads**', 'needs **very fast reads**')
  const again = await cli('import', first)
  expect(again.code).toBe(0)
  expect(lastLines(again.output, 1)).toEqual(['Drafts: 0 created, 1 updated, 9 unchanged.'])
  expect(project.siteQuery('SELECT count(*) AS n FROM revisions')[0]).toEqual([{ n: 12 }])

  editPost(second, 'needs **fast reads**', 'needs **quick reads**')
  const late = await cli('import', second)
  expect(late.code).toBe(1)
  expect(late.output).toContain(
    'conflict   blog/en/edge-caching-basics  the site is at version 3, and the export was of version 2',
  )
  expect(project.siteQuery('SELECT count(*) AS n FROM revisions')[0]).toEqual([{ n: 12 }])

  const third = join(project.scratch, 'third')
  expect((await cli('export', third)).code).toBe(0)
  const published = sectionsOf(third)
  const opened = await cli('changeset', 'create', 'Copy edits')
  const changeset = /chs_[0-9A-HJKMNP-TV-Z]{26}/.exec(opened.output)?.[0] ?? ''
  editPost(third, 'public at once.', 'public at once, everywhere.')
  const proposed = await cli('import', third, '--changeset', changeset)
  expect(proposed.code).toBe(0)
  expect(lastLines(proposed.output, 2)).toEqual([
    'Drafts: 0 created, 1 updated, 9 unchanged.',
    `Wrote into the ChangeSet ${changeset}: the site sees nothing of it until a person activates it in the admin.`,
  ])
  const fourth = join(project.scratch, 'fourth')
  expect((await cli('export', fourth)).code).toBe(0)
  expect(readFileSync(join(fourth, POST), 'utf8')).not.toContain('everywhere')
  expect(sectionsOf(fourth)).toEqual(published)
})
