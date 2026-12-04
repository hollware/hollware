import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { blogPost, warmUpComark } from './support.ts'
import { createPost, newWorld, snapshotOf } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const english = { collection: 'blog', locale: 'en', slug: 'edge-caching-guide' }

describe('validate', () => {
  it('checks a file in the publish phase, where the rules that read other entries run: the translation pair', async () => {
    const world = await newWorld(env.DB, 'validate')
    const markdown = blogPost()

    const alone = await world.agent.validate({ ...english, markdown })
    await createPost(world, {
      slug: 'guia-de-cache',
      locale: 'es',
      group: 'edge-caching-guide',
    })
    const paired = await world.agent.validate({ ...english, markdown })

    expect(alone).toEqual({
      outcome: 'ok',
      verdict: {
        ok: false,
        phase: 'publish',
        errors: [
          {
            contract: 'translation-pair',
            severity: 'error',
            path: '/frontmatter/translationGroup',
            message: 'The es version of the translation group "edge-caching-guide" does not exist.',
            fix: 'Create the entry in es with translationGroup: "edge-caching-guide" in its frontmatter before publishing.',
            code: 'translation-pair.missing',
            params: { field: 'translationGroup', group: 'edge-caching-guide', locale: 'es' },
          },
        ],
        warnings: [],
        contractsHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    })
    expect(paired.verdict).toMatchObject({ ok: true, phase: 'publish', errors: [], warnings: [] })
  })

  it('knows the links of the entries of every collection of the site, and which of them are published', async () => {
    const world = await newWorld(env.DB, 'links')
    const markdown = blogPost(
      {},
      '\nSee [the note](/en/notes/my-note/) and [the post](/en/blog/other-post/).\n',
    )
    await createPost(world, { slug: 'guia-de-cache', locale: 'es', group: 'edge-caching-guide' })

    const broken = await world.agent.validate({ ...english, markdown })
    const note = await world.agent.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'my-note',
      markdown: '---\ntitle: A note\n---\n\nText\n',
    })
    const draft = await world.agent.validate({ ...english, markdown })
    await world.agent.publish({ id: note.entry?.id ?? '', version: 1 })
    const published = await world.agent.validate({ ...english, markdown })

    const links = (answer: typeof broken) =>
      answer.verdict.errors.map((error) => [error.contract, error.message, error.line])
    expect(links(broken)).toEqual([
      [
        'internal-links-resolve',
        'The link "/en/notes/my-note/" points at the entry notes/en/my-note, which does not exist.',
        11,
      ],
      [
        'internal-links-resolve',
        'The link "/en/blog/other-post/" points at the entry blog/en/other-post, which does not exist.',
        11,
      ],
    ])
    expect(links(draft)).toEqual([
      [
        'internal-links-resolve',
        'The link "/en/notes/my-note/" points at the entry notes/en/my-note, which is not published yet (draft).',
        11,
      ],
      [
        'internal-links-resolve',
        'The link "/en/blog/other-post/" points at the entry blog/en/other-post, which does not exist.',
        11,
      ],
    ])
    expect(links(published)).toEqual([
      [
        'internal-links-resolve',
        'The link "/en/blog/other-post/" points at the entry blog/en/other-post, which does not exist.',
        11,
      ],
    ])
  })

  it('answers what publish would answer for the same file', async () => {
    const world = await newWorld(env.DB, 'same')
    const markdown = blogPost(
      { title: 'A guide to caching at the edge of the network with Workers and D1 tonight' },
      '\n![](/images/edge.png)\n',
    )
    const created = await world.agent.createDraft({ ...english, markdown })

    const validated = await world.agent.validate({
      ...english,
      markdown,
      id: created.entry?.id ?? '',
    })
    const published = await world.agent.publish({ id: created.entry?.id ?? '', version: 1 })

    expect(validated.verdict.errors.map((error) => error.contract)).toEqual([
      'translation-pair',
      'images-have-alt',
    ])
    expect(published.outcome).toBe('blocked')
    expect(published.verdict).toEqual(validated.verdict)
  })

  it('writes nothing, for an entry that exists and for one that does not', async () => {
    const world = await newWorld(env.DB, 'writes')
    const existing = await createPost(world, { slug: 'edge-caching-guide', group: 'guide' })
    const before = await snapshotOf(world.db, world.tenant.key)

    await world.agent.validate({
      ...english,
      markdown: blogPost({ title: 'Another title' }),
      id: existing.id,
    })
    await world.agent.validate({
      collection: 'blog',
      locale: 'es',
      slug: 'a-new-post',
      markdown: blogPost({ translationGroup: 'guide' }),
    })

    expect(await snapshotOf(world.db, world.tenant.key)).toEqual(before)
    expect((await world.agent.getEntry(english)).entry?.version).toBe(existing.version)
  })

  it('answers ok, with the refusal as its verdict, for a file that cannot be stored', async () => {
    const world = await newWorld(env.DB, 'refused')

    const answer = await world.agent.validate({
      ...english,
      markdown: '---\ntitle: [an unclosed list\n---\n',
    })

    expect(answer).toEqual({
      outcome: 'ok',
      verdict: {
        ok: false,
        phase: 'publish',
        errors: [
          expect.objectContaining({
            contract: 'frontmatter-syntax',
            severity: 'error',
            path: '/frontmatter',
            line: 2,
          }),
        ],
        warnings: [],
        contractsHash: '',
      },
    })
  })

  it('tells the contracts the id of the entry it changes, and none for a new one', async () => {
    const world = await newWorld(env.DB, 'probe')
    const markdown = '---\ntitle: A note\nprobe: true\n---\n\nText\n'
    const note = { collection: 'notes', locale: 'en', slug: 'a-note', markdown }
    const messages = async (id?: string) =>
      (await world.agent.validate(id === undefined ? note : { ...note, id })).verdict.warnings.map(
        (warning) => warning.message,
      )

    expect(await messages()).toEqual(['Run for the entry null.'])
    const created = await world.agent.createDraft(note)
    expect(await messages(created.entry?.id)).toEqual([`Run for the entry ${created.entry?.id}.`])
  })

  it('refuses, as create_draft would, a new file whose slug or translation group another entry holds', async () => {
    const world = await newWorld(env.DB, 'taken')
    const held = await createPost(world, { slug: 'edge-caching-guide', group: 'guide' })

    const slug = await world.agent.validate({ ...english, markdown: blogPost() })
    const group = await world.agent.validate({
      ...english,
      slug: 'another-guide',
      markdown: blogPost({ translationGroup: 'guide' }),
    })
    const own = await world.agent.validate({
      ...english,
      markdown: blogPost({ translationGroup: 'guide' }),
      id: held.id,
    })

    expect(slug.verdict).toEqual({
      ok: false,
      phase: 'publish',
      errors: [expect.objectContaining({ contract: 'unique-slug', params: { holder: held.id } })],
      warnings: [],
      contractsHash: '',
    })
    expect(group.verdict.errors).toEqual([
      expect.objectContaining({
        contract: 'unique-translation',
        path: '/frontmatter/translationGroup',
        params: { holder: held.id, field: 'translationGroup' },
      }),
    ])
    expect(own.verdict.errors.map((error) => error.contract)).not.toContain('unique-slug')
    expect(own.verdict.errors.map((error) => error.contract)).not.toContain('unique-translation')
  })

  it('refuses, with id, a change to an entry of another collection or locale', async () => {
    const world = await newWorld(env.DB, 'elsewhere')
    const held = await createPost(world, { slug: 'guia', locale: 'es', group: 'guide' })

    await expect(
      world.agent.validate({ ...english, markdown: blogPost(), id: held.id }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
