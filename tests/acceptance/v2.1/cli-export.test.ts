import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

import { connectAgent, type Agent } from '../v0.1/support/agent.ts'
import { createProject, setUpProject, type Project } from '../v0.1/support/project.ts'

const CORPUS = join(import.meta.dirname, '..', '..', 'fixtures', 'content', 'blog')
const POST = 'blog/en/edge-caching-basics.md'

let project: Project
let agent: Agent
let url = ''
let tokenFile = ''

beforeAll(async () => {
  project = createProject()
  const token = await setUpProject(project)
  url = await project.start()
  tokenFile = project.writeSecret('token', `${token}\n`)
  agent = await connectAgent(url, token, { era: '2026' })
})

afterAll(async () => {
  await agent.close()
  await project.close()
})

const cli = (...args: string[]) =>
  project.hollware(...args, '--url', url, '--token-file', tokenFile)

const lastLines = (output: string, count: number) => output.trimEnd().split('\n').slice(-count)

function filesOf(directory: string): Record<string, string> {
  const files: Record<string, string> = {}
  for (const locale of readdirSync(join(directory, 'blog'))) {
    for (const name of readdirSync(join(directory, 'blog', locale))) {
      files[`blog/${locale}/${name}`] = readFileSync(join(directory, 'blog', locale, name), 'utf8')
    }
  }
  return files
}

function manifestOf(directory: string) {
  return JSON.parse(readFileSync(join(directory, '_export.json'), 'utf8'))
}

it('AC-2.1-12: an export of one version, edited and imported, changes that version and leaves the other as it was', async () => {
  const content = join(project.scratch, 'content')
  mkdirSync(content)
  cpSync(CORPUS, join(content, 'blog'), { recursive: true })
  expect((await cli('import', content)).code).toBe(0)
  const enabled = await agent.call('enable_content_versions', { collection: 'blog', key: '1.x' })
  expect(enabled.output['outcome']).toBe('updated')
  const created = await agent.call('create_content_version', { collection: 'blog', key: '2.x' })
  expect(created.output['outcome']).toBe('updated')

  const unnamed = await cli('export', join(project.scratch, 'unnamed'))
  expect(unnamed.code).toBe(1)
  expect(unnamed.output).toContain(
    'the collection blog has versions, 1.x (stable), 2.x: name one with --content-version <key>',
  )
  const into = await cli('import', content, '--content-version', '2.x')
  expect(lastLines(into.output, 1)).toEqual(['Drafts: 10 created, 0 updated, 0 unchanged.'])

  const one = join(project.scratch, 'one')
  const two = join(project.scratch, 'two')
  expect(
    (await cli('export', one, '--collection', 'blog', '--content-version', 'stable')).code,
  ).toBe(0)
  expect((await cli('export', two, '--collection', 'blog', '--content-version', '2.x')).code).toBe(
    0,
  )
  expect(manifestOf(one).contentVersion).toEqual({ collection: 'blog', key: '1.x' })
  expect(manifestOf(two).contentVersion).toEqual({ collection: 'blog', key: '2.x' })
  expect(filesOf(one)).toEqual(filesOf(two))

  const markdown = readFileSync(join(one, POST), 'utf8')
  expect(markdown).toContain('needs **fast reads**')
  writeFileSync(join(one, POST), markdown.replace('needs **fast reads**', 'needs **1.x reads**'))
  const edited = await cli('import', one)
  expect(edited.code).toBe(0)
  expect(lastLines(edited.output, 1)).toEqual(['Drafts: 0 created, 1 updated, 9 unchanged.'])

  const oneAfter = join(project.scratch, 'one-after')
  const twoAfter = join(project.scratch, 'two-after')
  expect(
    (await cli('export', oneAfter, '--collection', 'blog', '--content-version', '1.x')).code,
  ).toBe(0)
  expect(
    (await cli('export', twoAfter, '--collection', 'blog', '--content-version', '2.x')).code,
  ).toBe(0)
  expect(readFileSync(join(oneAfter, POST), 'utf8')).toContain('needs **1.x reads**')
  expect(filesOf(twoAfter)).toEqual(filesOf(two))
  expect(manifestOf(twoAfter).entries).toEqual(manifestOf(two).entries)
})
