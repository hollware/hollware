import { Buffer } from 'node:buffer'
import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import manifest from '../../packages/server/package.json' with { type: 'json' }
import { connectAgent } from '../acceptance/v0.1/support/agent.ts'
import {
  entryAction,
  expectAccessible,
  openImagePicker,
  post,
  saveNow,
  setUp,
  shot,
  target,
  writeMarkdown,
} from './support.ts'

test.describe.configure({ mode: 'serial' })

let owner: Page

const keptCopies = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('hollware:working-copy:'))
      .map((key) => [key, JSON.parse(localStorage.getItem(key) ?? '{}')]),
  )

async function newEntry(page: Page, locale: 'es' | 'en', title: string, slug: string) {
  await page.goto('/admin/entries/new')
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible()
  await expectAccessible(page)
  if (locale === 'en') {
    await page.getByRole('combobox', { name: 'Locale' }).click()
    await page.getByRole('option', { name: 'en' }).click()
  }
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Slug').fill(slug)
  await page.getByRole('button', { name: 'Create the draft' }).click()
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await writeMarkdown(page, post(title, 'hello-world'))
  await saveNow(page)
  await shot(page, `editor-${locale}`)
}

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ baseURL: target().url })).newPage()
})

test('AC-0.3-3: the owner writes a post in the editor and publishes it', async () => {
  await setUp(owner, target().setup, 'Olga')
  await expectAccessible(owner)

  await newEntry(owner, 'en', 'Hello world', 'hello-world')
  await newEntry(owner, 'es', 'Hola mundo', 'hola-mundo')
  await expectAccessible(owner)
  await owner.getByRole('button', { name: 'Publish', exact: true }).click()

  await expect(owner.getByText('Published', { exact: true }).first()).toBeVisible()
  await owner.goto('/admin/entries')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toContainText('published')
  await expectAccessible(owner)
  await shot(owner, 'entries')
})

test('the owner reads the history of an entry and goes back to an earlier version', async () => {
  const entry = '**/v1/ops/get_entry'
  const initial = owner.waitForResponse(entry)
  await owner.goto('/admin/entries/blog/en/hello-world')
  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()
  await expect(owner).toHaveTitle('Hello world · playground · Hollware')
  const before = await (await initial).json()
  await writeMarkdown(owner, post('Hello again', 'hello-world'))
  await owner.route(entry, (route) => route.fulfill({ json: before }), { times: 1 })
  const stale = owner.waitForResponse(entry)
  await saveNow(owner)
  await (await stale).finished()
  await expect(owner.locator('dd').filter({ hasText: /^v3$/ })).toBeVisible()
  await owner.getByRole('tab', { name: 'History' }).click()
  const history = owner.getByRole('list', { name: 'History of the entry' })
  await expect(history.getByRole('button').first()).toContainText('Latest')
  await expect(history.getByRole('button').first()).toContainText('Hello again')
  await expect(owner.getByRole('heading', { name: 'Hello again', level: 1 })).toBeVisible()
  await history
    .getByRole('button', { name: /Hello world/ })
    .first()
    .click()
  await expect(owner.getByRole('dialog')).toContainText('This revision, on the left')
  await expectAccessible(owner)
  await shot(owner, 'history')
  await owner.getByRole('dialog').getByRole('button', { name: 'Restore this version' }).click()

  await expect(owner.getByText('Restored as a new revision', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()
  await expect(history.getByRole('button').first()).toContainText('Hello world')
  await expect(history.getByRole('button', { name: /Hello again/ })).toHaveCount(1)
})

test('a diff folds the lines that did not change into a flat band of the admin', async () => {
  const paragraphs = Array.from({ length: 20 }, (_, n) => `Paragraph ${n + 1} stays as it is.`)
  const long = (last: string) =>
    `${post('A long post', 'a-long-post')}\n${paragraphs.join('\n\n')}\n\n${last}\n`
  await owner.goto('/admin/entries/new')
  await owner.getByRole('combobox', { name: 'Locale' }).click()
  await owner.getByRole('option', { name: 'en' }).click()
  await owner.getByLabel('Title').fill('A long post')
  await owner.getByLabel('Slug').fill('a-long-post')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await writeMarkdown(owner, long('The last paragraph, first.'))
  await saveNow(owner)
  await writeMarkdown(owner, long('The last paragraph, changed.'))
  await saveNow(owner)
  await owner.getByRole('tab', { name: 'History' }).click()
  await owner.getByRole('list', { name: 'History of the entry' }).getByRole('button').nth(1).click()
  const band = owner.getByRole('dialog').locator('.cm-collapsedLines').first()
  await expect(band).toBeVisible()
  await expect(band).toHaveText(/^\d+ unchanged lines: show them$/)
  await expect(band).toHaveCSS('background-image', 'none')
  await shot(owner, 'diff-collapsed')
  await band.click()
  await expect(owner.getByRole('dialog').locator('.cm-collapsedLines')).toHaveCount(0)
  await owner.keyboard.press('Escape')
})

test('the owner writes in the visual editor, and finds the Markdown an agent writes', async () => {
  await owner.goto('/admin/entries/blog/en/a-long-post')
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  await body.getByText('The last paragraph, changed.').click()
  await expect(body).toBeFocused()
  await owner.keyboard.press('End')
  await owner.waitForTimeout(150)
  await owner.keyboard.press('Enter')
  await owner.keyboard.type('/')
  await owner.getByRole('option', { name: /Heading 2/ }).click()
  await owner.keyboard.type('Written in the editor')
  await owner.keyboard.press('Enter')
  await owner.keyboard.type('One word')
  for (let step = 0; step < 4; step++) await owner.keyboard.press('Shift+ArrowLeft')
  await owner.getByRole('button', { name: 'Bold' }).click()

  await expect(body.getByRole('heading', { name: 'Written in the editor', level: 2 })).toBeVisible()
  await expect(body.locator('strong')).toHaveText('word')
  await expectAccessible(owner)
  await shot(owner, 'editor-write')

  await body.getByText('The last paragraph, changed.').hover()
  await owner.getByRole('button', { name: 'Actions of the block' }).click()
  await expect(owner.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible()
  await owner.keyboard.press('Escape')

  await saveNow(owner)
  await owner.getByRole('button', { name: 'View Markdown' }).click()
  const markdown = owner.locator('.cm-content').first()
  await markdown.click()
  await owner.keyboard.press('ControlOrMeta+End')
  await markdown.evaluate((element) => element.scrollIntoView({ block: 'end' }))
  await expect(markdown).toContainText('## Written in the editor')
  await expect(markdown).toContainText('One **word**')
  await shot(owner, 'editor-markdown')
  await owner.getByRole('button', { name: 'Edit visually' }).click()
})

test('the owner types in bursts, which this browser keeps until they save, and gets kept changes back', async ({
  browser,
}) => {
  await owner.goto('/admin/entries/blog/en/a-long-post?panel=history')
  const history = owner.getByRole('list', { name: 'History of the entry' })
  await expect(history.getByRole('button').first()).toContainText('Latest')
  const revisions = await history.getByRole('button').count()
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  await body.getByText('The last paragraph, changed.').click()
  await owner.keyboard.press('End')
  for (const word of [' One.', ' Two.', ' Three.']) {
    await owner.keyboard.type(word)
    await owner.waitForTimeout(3_000)
  }

  await expect(
    owner.getByRole('status').filter({ hasText: /^\s*Unsaved changes\s*$/ }),
  ).toBeVisible()
  await expect(history.getByRole('button')).toHaveCount(revisions)
  const copies = await keptCopies(owner)
  expect(copies).toHaveLength(1)
  const [key, copy] = copies[0] ?? []
  expect(copy.markdown).toContain('One. Two. Three.')
  await saveNow(owner)
  await expect(history.getByRole('button')).toHaveCount(revisions + 1)
  expect(await keptCopies(owner)).toEqual([])
  await owner.getByRole('button', { name: 'View Markdown' }).click()
  await owner.locator('.cm-content').first().click()
  await owner.keyboard.press('ControlOrMeta+End')
  await owner.keyboard.type('X')
  await owner.keyboard.press('Backspace')
  await owner.waitForTimeout(600)
  expect(await keptCopies(owner)).toEqual([])
  await owner.keyboard.type('X')
  await owner.waitForTimeout(600)
  expect((await keptCopies(owner)).map(([, kept]) => kept.markdown.endsWith('X'))).toEqual([true])
  await owner.keyboard.press('Backspace')
  await owner.waitForTimeout(600)
  expect(await keptCopies(owner)).toEqual([])
  await owner.getByRole('button', { name: 'Edit visually' }).click()
  await owner.waitForTimeout(600)
  expect(await keptCopies(owner)).toEqual([])
  await expect(owner.getByRole('status').filter({ hasText: /^\s*Saved\s*$/ })).toBeVisible()

  await owner.evaluate(
    ([name, markdown, version]) =>
      localStorage.setItem(String(name), JSON.stringify({ markdown, version })),
    [key, `${copy.markdown.trimEnd()} Four.\n`, copy.version + 1],
  )
  await owner.reload()
  const restored = owner.getByText('Restored the changes this browser kept since the last save')
  await expect(restored).toBeVisible()
  await expect(body).toContainText('Four.')
  await expectAccessible(owner)
  await owner.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(restored).toBeHidden()
  await expect(body).not.toContainText('Four.')
  await owner.waitForTimeout(600)
  expect(await keptCopies(owner)).toEqual([])

  await owner.evaluate(
    ([name, markdown, version]) =>
      localStorage.setItem(String(name), JSON.stringify({ markdown, version })),
    [key, `${copy.markdown.trimEnd()} Five.\n`, copy.version],
  )
  await owner.route(
    '**/v1/admin/me',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      await route.continue()
    },
    { times: 1 },
  )
  await owner.reload()
  const offered = owner.getByText(/^This browser kept changes made to version \d+/)
  await expect(offered).toBeVisible()
  await expect(body).not.toContainText('Five.')
  expect(await keptCopies(owner)).toHaveLength(1)
  const elsewhere = await browser.newContext({
    baseURL: target().url,
    storageState: await owner.context().storageState(),
  })
  await elsewhere.clock.install()
  const paused = await elsewhere.newPage()
  await paused.goto('/admin/entries/blog/en/a-long-post')
  await expect(paused.getByText(/^This browser kept changes made to version \d+/)).toBeVisible()
  const stillOffered = async () => {
    await paused.waitForTimeout(600)
    await expect(paused.getByRole('status').filter({ hasText: /^\s*Saved\s*$/ })).toBeVisible()
    expect((await keptCopies(paused)).map(([, kept]) => kept.markdown.includes('Five.'))).toEqual([
      true,
    ])
  }
  await stillOffered()
  await paused.getByRole('button', { name: 'View Markdown' }).click()
  await paused.locator('.cm-content').first().click()
  await stillOffered()
  await paused.clock.pauseAt(await paused.evaluate(() => Date.now() + 1_000))
  await paused.keyboard.press('ControlOrMeta+End')
  await paused.keyboard.type('Y')
  await paused.keyboard.press('Backspace')
  await paused.clock.runFor(1_000)
  expect((await keptCopies(paused)).map(([, kept]) => kept.markdown.includes('Five.'))).toEqual([
    true,
  ])
  await elsewhere.close()
  await owner.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(offered).toBeHidden()
  expect(await keptCopies(owner)).toEqual([])
})

test('the editor saves only when the owner asks, and asks before it leaves an entry with changes', async () => {
  await owner.goto('/admin/entries/blog/es/hola-mundo?panel=history')
  const history = owner.getByRole('list', { name: 'History of the entry' })
  await expect(history.getByRole('button').first()).toContainText('Latest')
  const revisions = await history.getByRole('button').count()
  const save = owner.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  await body.getByText('Plain words, one idea, and nothing that links anywhere.').click()
  await owner.keyboard.press('End')
  await owner.keyboard.type(' Y algo más.')
  await expect(save).toBeEnabled()
  await owner.getByRole('tab', { name: 'Properties' }).click()
  await owner.getByRole('tab', { name: 'History' }).click()
  await expect(history.getByRole('button').first()).toContainText('Latest')
  await owner.waitForTimeout(600)
  await expect(history.getByRole('button')).toHaveCount(revisions)
  await owner.getByRole('tab', { name: 'Properties' }).click()
  const english = owner.getByRole('link', { name: 'en · Hello world', exact: true })
  await english.click()
  const unsaved = owner.getByRole('dialog', { name: 'You have unsaved changes' })
  await expect(unsaved).toBeVisible()
  await expectAccessible(owner)
  await unsaved.getByRole('button', { name: 'Keep editing' }).click()
  await expect(owner).toHaveURL(/\/admin\/entries\/blog\/es\/hola-mundo$/)
  await english.click()
  await unsaved.getByRole('button', { name: 'Save and leave' }).click()
  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()
  expect(await keptCopies(owner)).toEqual([])
  await owner.getByRole('link', { name: 'es · Hola mundo', exact: true }).click()
  await expect(owner.getByRole('heading', { name: 'Hola mundo', level: 1 })).toBeVisible()
  await expect(body).toContainText('nothing that links anywhere. Y algo más.')
  await owner.getByRole('tab', { name: 'History' }).click()
  await expect(history.getByRole('button')).toHaveCount(revisions + 1)
  await expect(
    owner.getByText('Restored the changes this browser kept since the last save'),
  ).toBeHidden()
  expect(await keptCopies(owner)).toEqual([])
  await body.getByText('nothing that links anywhere. Y algo más.').click()
  await owner.keyboard.press('End')
  await owner.keyboard.type(' Con el botón.')
  await save.click()
  await expect(save).toBeDisabled()
  await expect(history.getByRole('button')).toHaveCount(revisions + 2)
})

test('the editor keeps the owner on an entry it could not save, until they choose to leave', async () => {
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  await body.getByText('Con el botón.').click()
  await owner.route('**/v1/ops/update_section', (route) => route.abort('internetdisconnected'))
  await owner.keyboard.press('End')
  await owner.keyboard.type(' Sin red.')
  const entries = owner
    .getByRole('navigation', { name: 'Admin' })
    .getByRole('link', { name: 'Entries' })
  await entries.click()
  const unsaved = owner.getByRole('dialog', { name: 'You have unsaved changes' })
  await unsaved.getByRole('button', { name: 'Save and leave' }).click()
  await expect(owner.getByText('Not saved').first()).toBeVisible()
  await expect(owner).toHaveURL(/\/admin\/entries\/blog\/es\/hola-mundo$/)
  await expect(body).toContainText('Con el botón. Sin red.')
  await entries.click()
  await unsaved.getByRole('button', { name: 'Leave without saving' }).click()
  await expect(owner).toHaveURL(/\/admin\/entries$/)
  expect(await keptCopies(owner)).toEqual([])
  await owner.unroute('**/v1/ops/update_section')
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await expect(body).toContainText('Con el botón.')
  await expect(body).not.toContainText('Sin red.')
})

test('the owner deletes a draft of the trash for ever, and the activity log keeps that', async () => {
  await owner.goto('/admin/entries/new')
  await owner.getByRole('combobox', { name: 'Locale' }).click()
  await owner.getByRole('option', { name: 'en' }).click()
  await owner.getByLabel('Title').fill('Short lived')
  await owner.getByLabel('Slug').fill('short-lived')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await entryAction(owner, 'Move to trash')
  await owner.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click()
  await expect(owner.getByText('Moved to the trash', { exact: true }).first()).toBeVisible()

  await owner.getByRole('tab', { name: 'Trash' }).click()
  await owner.getByRole('checkbox', { name: 'Select Short lived' }).click()
  const bar = owner.getByRole('toolbar', { name: 'Actions on the selected rows' })
  await bar.getByRole('button', { name: 'Delete 1 for ever' }).click()
  await expect(owner.getByRole('dialog')).toContainText('Delete 1 entry for ever?')
  await expectAccessible(owner)
  await owner.getByRole('dialog').getByRole('button', { name: 'Delete 1 for ever' }).click()
  await expect(owner.getByText('1 deleted for ever', { exact: true }).first()).toBeVisible()
  await expect(owner.getByText('Done', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Short lived/ })).toHaveCount(0)
  await owner.goto('/admin/settings/activity')
  await expect(owner.getByRole('row', { name: /Deleted an entry for ever/ }).first()).toBeVisible()
})

test('AC-0.3-2: an author publishes through review, and the owner approves it', async ({
  browser,
}) => {
  await owner.goto('/admin/settings/people')
  await expect(owner.getByRole('heading', { name: 'Members' })).toBeVisible()
  await expectAccessible(owner)
  await owner.getByRole('textbox', { name: 'Email' }).fill('ana@example.org')
  await owner.getByRole('button', { name: 'Invite' }).click()
  const link = (await owner.getByText(/\/setup#invitation=/).textContent()) ?? ''

  const author = await (await browser.newContext({ baseURL: target().url })).newPage()
  await setUp(author, link.trim(), 'Ana')
  await author.goto('/admin/entries/blog/es/hola-mundo')
  await expect(author.getByRole('heading', { name: 'Hola mundo', level: 1 }).first()).toBeVisible()
  await writeMarkdown(author, post('Hola mundo, otra vez', 'hello-world'))
  await saveNow(author)
  await author.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(author.getByText('Sent for review').first()).toBeVisible()

  await owner.goto('/admin/reviews')
  await expect(owner.getByRole('heading', { name: 'Reviews', level: 1 })).toBeVisible()
  await expect(
    owner.getByRole('button', { name: /Hola mundo, otra vez.*asked by Ana/ }),
  ).toBeVisible()
  await expect(owner.getByRole('link', { name: /^Reviews\s*1$/ })).toBeVisible()
  await expect(owner.getByText('Choose a review to read its changes.')).toBeVisible()
  await owner.keyboard.press('?')
  const help = owner.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(help.getByRole('region', { name: 'Reviews' })).toContainText(
    'Ask for changes, or reject',
  )
  await owner.keyboard.press('Escape')
  await expect(help).toBeHidden()
  await owner.keyboard.press('j')
  const review = owner.getByRole('region', { name: 'The review' })
  await expect(
    review.getByRole('heading', { name: 'Hola mundo, otra vez', level: 2 }),
  ).toBeVisible()
  await expect(owner.getByText('No comments yet.')).toBeVisible()
  await review.getByRole('tab', { name: 'Preview' }).click()
  await expect(review.getByRole('heading', { name: 'In short' })).toBeVisible()
  await expectAccessible(owner)
  await owner.evaluate(
    'window.open = (url) => { document.body.dataset.opened = String(url); return null }',
  )
  await review.getByRole('button', { name: 'Open on the site' }).click()
  await expect(owner.locator('body')).toHaveAttribute(
    'data-opened',
    /\?hollware-preview=hw_pvt_[0-9a-z]{52}$/,
  )
  await review.getByRole('tab', { name: 'Changes' }).click()
  await owner.getByRole('textbox', { name: 'Comment', exact: true }).fill('The title reads well.')
  await owner.getByRole('button', { name: 'Comment', exact: true }).click()
  await expect(owner.getByText('The title reads well.')).toBeVisible()
  await shot(owner, 'review')
  await expectAccessible(owner)
  await owner.keyboard.press('a')

  await expect(owner.getByText('Approved and published').first()).toBeVisible()
  await expect(owner.getByText('Nothing waits for review.')).toBeVisible()
  await expect(owner.getByRole('link', { name: 'Reviews', exact: true })).toBeVisible()

  await author.reload()
  await writeMarkdown(author, post('Hola mundo, rechazado', 'hello-world'))
  await saveNow(author)
  await author.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(author.getByText('Sent for review').first()).toBeVisible()
  await owner.goto('/admin/reviews')
  await owner.getByRole('button', { name: /Hola mundo, rechazado.*asked by Ana/ }).click()
  await owner.keyboard.press('r')
  const note = owner.getByRole('dialog', { name: 'A note for the author' })
  await note.getByRole('textbox', { name: 'Note for the author' }).fill('Not this one.')
  await expectAccessible(owner)
  await note.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(owner.getByText('Rejected: it will not be published').first()).toBeVisible()
  await expect(owner.getByText('Nothing waits for review.')).toBeVisible()
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await owner.getByRole('tab', { name: 'History' }).click()
  await owner
    .getByRole('list', { name: 'History of the entry' })
    .getByRole('button', { name: /Hola mundo, otra vez/ })
    .first()
    .click()
  await owner.getByRole('dialog').getByRole('button', { name: 'Restore this version' }).click()
  await expect(owner.getByRole('heading', { name: 'Hola mundo, otra vez', level: 1 })).toBeVisible()
})

test('the owner who changes an entry that waits for review is asked first, and the request stays until they choose', async ({
  browser,
}) => {
  await owner.goto('/admin/settings/people')
  await owner.getByRole('textbox', { name: 'Email' }).fill('bea@example.org')
  await owner.getByRole('button', { name: 'Invite' }).click()
  const link = (await owner.getByText(/\/setup#invitation=/).textContent()) ?? ''
  const author = await (await browser.newContext({ baseURL: target().url })).newPage()
  await setUp(author, link.trim(), 'Bea')
  await author.goto('/admin/entries/blog/es/hola-mundo')
  await writeMarkdown(author, post('Hola mundo, de Bea', 'hello-world'))
  await saveNow(author)
  await author.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(author.getByText('Sent for review').first()).toBeVisible()

  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await expect(owner.getByText(/^Bea asked to publish this version/)).toBeVisible()
  await writeMarkdown(owner, post('Hola mundo, de la dueña', 'hello-world'))
  await owner.keyboard.press('Control+s')
  const held = owner.getByRole('dialog', { name: 'This version waits for review' })
  await expect(held).toBeVisible()
  await expectAccessible(owner)
  await held.getByRole('button', { name: 'Discard my change' }).click()
  await expect(held).toBeHidden()
  await expect(owner.locator('.cm-content').first()).toContainText('title: Hola mundo, de Bea')
  await owner.goto('/admin/reviews')
  await expect(
    owner.getByRole('button', { name: /Hola mundo, de Bea.*asked by Bea/ }),
  ).toBeVisible()

  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await writeMarkdown(owner, post('Hola mundo, de paso', 'hello-world'))
  await owner.getByRole('link', { name: 'Reviews' }).first().click()
  await owner
    .getByRole('dialog', { name: 'You have unsaved changes' })
    .getByRole('button', { name: 'Leave without saving' })
    .click()
  await expect(
    owner.getByRole('button', { name: /Hola mundo, de Bea.*asked by Bea/ }),
  ).toBeVisible()

  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await owner.getByRole('button', { name: 'Review it' }).click()
  await expect(
    owner
      .getByRole('region', { name: 'The review' })
      .getByRole('heading', { name: 'Hola mundo, de Bea', level: 2 }),
  ).toBeVisible()

  await owner.setViewportSize({ width: 390, height: 844 })
  const review = owner.getByRole('region', { name: 'The review' })
  const reviewTitle = await review
    .getByRole('heading', { name: 'Hola mundo, de Bea', level: 2 })
    .boundingBox()
  expect(reviewTitle?.width ?? 0).toBeGreaterThan(300)
  await expect(review.locator('.cm-mergeView')).toHaveCount(0)
  await expect(review.locator('.cm-editor')).toHaveCount(1)
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  const publish = owner.getByRole('button', { name: 'Publish', exact: true })
  await expect(publish).toBeVisible()
  await expect(owner.getByRole('complementary')).toHaveCount(0)
  await expect(owner.getByRole('navigation', { name: 'Where you are' })).toBeHidden()
  const [title, button] = [
    await owner.getByRole('heading', { level: 1 }).boundingBox(),
    await publish.boundingBox(),
  ]
  expect(
    title !== null &&
      button !== null &&
      title.x < button.x + button.width &&
      button.x < title.x + title.width &&
      title.y < button.y + button.height &&
      button.y < title.y + title.height,
  ).toBe(false)
  await owner.getByRole('button', { name: 'Properties' }).click()
  await expect(owner.getByRole('complementary', { name: 'Properties' })).toBeVisible()
  await expect(publish).toBeHidden()
  await owner.getByRole('button', { name: 'Close the panel' }).click()
  await expect(owner.getByRole('complementary')).toHaveCount(0)
  await expect(publish).toBeVisible()
  await owner.setViewportSize({ width: 1280, height: 720 })

  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await writeMarkdown(owner, post('Hola mundo, otra vez', 'hello-world'))
  await owner.keyboard.press('Control+s')
  await held.getByRole('button', { name: 'Save and cancel the request' }).click()
  await expect(owner.getByRole('status').filter({ hasText: /^\s*Saved\s*$/ })).toBeVisible()
  await owner.goto('/admin/reviews')
  await expect(owner.getByText('Nothing waits for review.')).toBeVisible()
})

test('the owner revokes an invitation, whose link then works no more', async ({ browser }) => {
  await owner.goto('/admin/settings/people')
  await owner.getByRole('textbox', { name: 'Email' }).fill('dan@example.org')
  await owner.getByRole('button', { name: 'Invite' }).click()
  const link = (await owner.getByText(/\/setup#invitation=/).textContent()) ?? ''
  const waiting = owner.getByRole('region', { name: 'Invitations' })
  await waiting.getByRole('button', { name: 'Revoke the invitation (author)' }).click()
  await owner.getByRole('dialog').getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(owner.getByText('Invitation revoked').first()).toBeVisible()
  await expect(waiting).toHaveCount(0)

  const stranger = await (await browser.newContext({ baseURL: target().url })).newPage()
  await stranger.goto(link.trim())
  await stranger.getByLabel('Your name').fill('Eve')
  await stranger.getByRole('button', { name: 'Create the passkey' }).click()
  await expect(stranger.getByRole('alert')).toContainText(
    'Ask an owner or an admin of the site for a new invitation.',
  )
})

test('the owner anonymizes a person they removed, whose name then leaves what they wrote', async ({
  browser,
}) => {
  await owner.goto('/admin/settings/people')
  await owner.getByRole('textbox', { name: 'Email' }).fill('carla@example.org')
  await owner.getByRole('button', { name: 'Invite' }).click()
  const link = (await owner.getByText(/\/setup#invitation=/).textContent()) ?? ''
  const leaving = await (await browser.newContext({ baseURL: target().url })).newPage()
  await setUp(leaving, link.trim(), 'Carla')
  await leaving.goto('/admin/entries/new')
  await leaving.getByRole('combobox', { name: 'Locale' }).click()
  await leaving.getByRole('option', { name: 'en' }).click()
  await leaving.getByLabel('Title').fill('A post that stays')
  await leaving.getByLabel('Slug').fill('a-post-that-stays')
  await leaving.getByRole('button', { name: 'Create the draft' }).click()
  await writeMarkdown(leaving, post('A post that stays', 'a-post-that-stays'))
  await saveNow(leaving)

  await owner.goto('/admin/settings/people')
  await owner
    .getByRole('region', { name: 'Members' })
    .getByRole('button', { name: 'Remove Carla' })
    .click()
  await owner.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(owner.getByText('Carla is out of this site', { exact: true }).first()).toBeVisible()
  const former = owner.getByRole('region', { name: 'Former members' })
  await expect(former).toContainText('Carla')
  await expectAccessible(owner)
  await former.getByRole('button', { name: 'Anonymize Carla' }).click()
  await expect(owner.getByRole('dialog')).toContainText('Nothing brings their name back.')
  await owner.getByRole('dialog').getByRole('button', { name: 'Anonymize', exact: true }).click()
  await expect(owner.getByText('Carla is anonymized', { exact: true }).first()).toBeVisible()
  await expect(former).toHaveCount(0)

  await owner.goto('/admin/entries/blog/en/a-post-that-stays?panel=history')
  const history = owner.getByRole('list', { name: 'History of the entry' })
  await expect(history.getByRole('button').first()).toContainText('A former member')
  await expect(history).not.toContainText('Carla')
  await owner.goto('/admin/settings/activity')
  await expect(owner.getByRole('row', { name: /Anonymized a former member/ }).first()).toBeVisible()
  await expect(owner.getByRole('row', { name: /A former member/ }).first()).toBeVisible()
})

test('the owner schedules the end of an entry, unpublishes it, then schedules it', async () => {
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await expect(owner.getByRole('heading', { name: 'Hola mundo, otra vez', level: 1 })).toBeVisible()
  await expect(owner.getByRole('navigation', { name: 'Translations' })).toContainText('en')
  await entryAction(owner, 'Schedule unpublishing')
  await expect(owner.getByRole('dialog')).toContainText('Take it off the site at a time')
  await owner.getByRole('dialog').getByRole('button', { name: 'Unpublish later' }).click()
  await expect(owner.getByText('It will leave the site at that time').first()).toBeVisible()
  await expect(owner.getByText(/^Leaves the site on /)).toBeVisible()
  await owner.getByRole('button', { name: 'Keep it published' }).click()
  await expect(owner.getByText('It stays published').first()).toBeVisible()
  await expect(owner.getByText(/^Leaves the site on /)).toHaveCount(0)

  await entryAction(owner, 'Unpublish')
  await expect(owner.getByRole('dialog')).toContainText('Unpublish this entry?')
  await expectAccessible(owner)
  await owner.getByRole('dialog').getByRole('button', { name: 'Unpublish', exact: true }).click()
  await expect(owner.getByText('Unpublished', { exact: true }).first()).toBeVisible()

  await entryAction(owner, 'Schedule publishing')
  await owner.getByRole('dialog').getByRole('button', { name: 'Schedule', exact: true }).click()
  await expect(owner.getByText('Scheduled', { exact: true }).first()).toBeVisible()
  await owner.getByRole('button', { name: 'More actions' }).click()
  await expect(
    owner.getByRole('menuitem', { name: 'Cancel the scheduled publishing' }),
  ).toBeVisible()
  await owner.keyboard.press('Escape')
  await shot(owner, 'scheduled')

  await owner.goto('/admin/entries?status=scheduled')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo, otra vez/ })).toContainText(
    'scheduled',
  )
})

test('AC-0.8-2: the owner shapes the site in the admin, and it applies with no deploy', async () => {
  await owner.goto('/admin/settings/collections')
  await expect(owner.getByRole('heading', { name: 'Collections', level: 1 })).toBeVisible()
  await expectAccessible(owner)
  await owner.getByRole('textbox', { name: 'Name', exact: true }).fill('talks')
  await owner.getByRole('combobox', { name: 'Start from' }).click()
  await owner.getByRole('option', { name: 'Empty: a title alone' }).click()
  await owner.getByRole('button', { name: 'Create the collection' }).click()
  await expect(owner.getByRole('heading', { name: 'talks', level: 1 })).toBeVisible()
  await expectAccessible(owner)

  await owner.getByRole('button', { name: 'Add a rule' }).click()
  await owner.getByRole('combobox', { name: 'field*', exact: true }).click()
  await owner.getByRole('option', { name: 'title', exact: true }).click()
  await owner.getByRole('spinbutton', { name: 'max', exact: true }).fill('10')
  await owner.getByRole('combobox', { name: 'Severity' }).click()
  await owner.getByRole('option', { name: 'error', exact: true }).click()
  await shot(owner, 'collection')
  await owner.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(owner.getByText('Saved: it applies at once').first()).toBeVisible()

  await owner.goto('/admin/entries/new?collection=talks&locale=en')
  await owner.getByLabel('Title').fill('A talk with a long title')
  await owner.getByLabel('Slug').fill('a-long-talk')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await owner.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(owner.getByText('Blocked', { exact: true }).first()).toBeVisible()

  await writeMarkdown(owner, '---\ntitle: A talk\n---\n\nShort and plain.\n')
  await saveNow(owner)
  await owner.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(owner.getByText('Published', { exact: true }).first()).toBeVisible()
})

test('the owner lets Hollware fill the date of the blog, which nobody writes then', async () => {
  await owner.goto('/admin/settings/collections/blog')
  await expect(owner.getByRole('heading', { name: 'blog', level: 1 })).toBeVisible()
  const who = owner.getByRole('combobox', { name: 'Who writes it' }).first()
  await who.click()
  await owner.getByRole('option', { name: 'Hollware: the date it was first published' }).click()
  await owner.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(owner.getByText('Saved: it applies at once').first()).toBeVisible()
  await owner.reload()
  await expect(owner.getByRole('combobox', { name: 'Who writes it' }).first()).toContainText(
    'Hollware: the date it was first published',
  )
  await expectAccessible(owner)
})

test('the owner adds a webhook, whose secret Hollware makes and shows once', async () => {
  await owner.goto('/admin/settings')
  await expect(owner).toHaveURL(/\/admin\/settings\/site$/)
  const settings = owner.getByRole('navigation').filter({ hasText: 'Danger zone' })
  await settings.getByRole('link', { name: 'Webhooks', exact: true }).click()
  await expect(owner).toHaveURL(/\/admin\/settings\/site\/webhooks$/)
  await expect(owner.getByRole('heading', { name: 'Webhooks', level: 1 })).toBeVisible()
  await owner.getByRole('textbox', { name: 'Name', exact: true }).last().fill('site')
  await owner.getByLabel('URL', { exact: true }).fill('https://hooks.invalid/hollware')
  await owner.getByRole('button', { name: 'Add', exact: true }).click()

  await expect(
    owner.getByText('The secret of site: give it to the receiver now, it is shown once'),
  ).toBeVisible()
  await expect(owner.getByText(/^whsec_[0-9a-f]{64}$/)).toBeVisible()
  await expect(owner.getByText("signed by Hollware's secret")).toBeVisible()
  await expectAccessible(owner)
})

test('the owner finds the delivery to a webhook that failed, and sends its event again', async () => {
  const failed = owner.getByRole('region', { name: 'Deliveries that failed' })
  const row = failed.getByRole('listitem').filter({ hasText: 'site.changed' }).first()
  await expect(async () => {
    await owner.reload()
    await expect(row).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 60_000 })
  await expect(row).toContainText('site · site.changed')
  await row.getByRole('button', { name: 'Send again' }).click()
  await expect(owner.getByText('Sent to the Queue again', { exact: true })).toBeVisible()
  await expectAccessible(owner)
  await owner.goto('/admin/settings/activity')
  await expect(owner.getByRole('row', { name: /Sent an event again/ }).first()).toBeVisible()
})

test('the owner connects analytics in Analytics, and the provider is asked before anything is kept', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByText('No analytics connected.')).toBeVisible()
  await expect(owner.getByRole('list', { name: 'Get started' }).getByRole('listitem')).toHaveText([
    /^Connect an agent, done.*claude mcp add --transport http hollware http:\/\/localhost:\d+\/mcp/,
    /^Write the first entry, done/,
    /^Invite a person, done/,
    /^Connect the analytics of your site, to do/,
  ])
  await owner.getByRole('button', { name: 'Mark as done' }).click()
  await expect(owner.getByRole('list', { name: 'Get started' })).toHaveCount(0)
  await owner.reload()
  await expect(owner.getByText('No analytics connected.')).toBeVisible()
  await expect(owner.getByRole('list', { name: 'Get started' })).toHaveCount(0)
  await expect(owner.getByRole('heading', { name: 'Last audit' })).toHaveCount(0)
  await owner.getByRole('link', { name: 'Connect analytics' }).click()

  await expect(owner.getByRole('heading', { name: 'Analytics' })).toBeVisible()
  await owner.getByRole('combobox', { name: 'Provider' }).click()
  await owner.getByRole('option', { name: 'Google Analytics 4' }).click()
  await owner.getByLabel('JSON key of the service account').fill('not a json key')
  await owner.getByLabel('Property id').fill('123456789')
  await owner.getByRole('button', { name: 'Connect', exact: true }).click()

  await expect(owner.getByText('Could not connect')).toBeVisible()
  await expect(owner.getByText(/The credential is not JSON\./)).toBeVisible()
  await expectAccessible(owner)
  await shot(owner, 'analytics')
})

test('finds an entry from ⌘K, and filters the table of entries', async () => {
  await owner.goto('/admin/entries')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toBeVisible()
  await owner.getByRole('textbox', { name: 'Filter by title, slug or tag' }).fill('hello')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toHaveCount(0)
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toBeVisible()
  await owner.getByRole('textbox', { name: 'Filter by title, slug or tag' }).fill('')
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toContainText(
    'behind its source',
  )
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).not.toContainText(
    'behind its source',
  )
  await expect(owner.getByRole('tab', { name: /behind/i })).toHaveCount(0)

  await owner.getByRole('button', { name: /^Search/ }).click()
  await owner.getByPlaceholder('Search entries, or go anywhere…').fill('hello')
  await owner
    .getByRole('option', { name: /Hello world/ })
    .first()
    .click()
  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()

  await owner.getByRole('button', { name: /^Search/ }).click()
  await owner.getByPlaceholder('Search entries, or go anywhere…').fill('markdown')
  await expect(owner.getByRole('group', { name: 'This entry' })).toBeVisible()
  await owner.getByRole('option', { name: /^View Markdown/ }).click()
  await expect(owner).toHaveURL(/[?&]view=markdown/)
  await expect(owner.locator('.cm-content').first()).toBeVisible()
})

test('Home lists a translation behind its source, the entry shows what changed in the source since, and marks it up to date', async () => {
  await owner.goto('/admin/')
  const behind = owner.getByRole('region', { name: 'Translations behind their source' })
  await expect(behind.getByRole('listitem')).toHaveText([/^Hello world\s*en$/])
  await behind.getByRole('link', { name: 'Hello world' }).click()

  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()
  await owner.getByRole('button', { name: 'See what changed' }).click()
  const dialog = owner.getByRole('dialog', { name: 'What changed in the source, es' })
  await expect(dialog).toContainText('as it is now, on the right')
  await expect(dialog.locator('.cm-changedLine')).toHaveText([
    'title: Hola mundo',
    'title: Hola mundo, otra vez',
  ])
  await expect(dialog.getByRole('list', { name: 'What changed in the source' })).toContainText(
    'Field changed: title',
  )
  await expectAccessible(owner)
  await shot(owner, 'source-changes')
  await expect(dialog.getByRole('link', { name: 'Open the source, es' })).toHaveAttribute(
    'href',
    '/admin/entries/blog/es/hola-mundo',
  )
  await dialog.getByRole('button', { name: 'Mark as up to date' }).click()
  await expect(
    owner.getByText('The translation is up to date with its source').first(),
  ).toBeVisible()
  await expect(owner.getByRole('button', { name: 'See what changed' })).toHaveCount(0)
  await owner.goto('/admin/')
  await expect(owner.getByRole('region', { name: 'Translations behind their source' })).toHaveCount(
    0,
  )
})

test('AC-0.3-4: the other pages of the admin and the sign-in page', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible()
  await owner.keyboard.press('Tab')
  await expect(owner.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await owner.keyboard.press('Enter')
  await expect(owner.getByRole('main')).toBeFocused()
  for (const [path, heading, title] of [
    ['/admin/', 'Home', 'Home · playground · Hollware'],
    ['/admin/settings/site', 'General', 'General · playground · Hollware'],
    ['/admin/settings/site/redirects', 'Redirects', 'Redirects · playground · Hollware'],
    ['/admin/settings/site/danger', 'Danger zone', 'Danger zone · playground · Hollware'],
    ['/admin/settings/tokens', 'Tokens', 'Tokens · playground · Hollware'],
    ['/admin/settings/activity', 'Activity', 'Activity · playground · Hollware'],
    ['/signin', 'Sign in', 'Sign in · Hollware'],
  ] as const) {
    await owner.goto(path)
    await expect(owner.getByRole('heading', { name: heading, level: 1 })).toBeVisible()
    await expect(owner).toHaveTitle(title)
    if (heading === 'Activity') {
      await expect(owner.getByRole('row', { name: /Published an entry/ }).first()).toBeVisible()
    }
    await expectAccessible(owner)
    await shot(owner, heading.toLowerCase().replaceAll(' ', '-'))
  }
})

test('the owner uploads an image, sees it in the library and copies its reference', async () => {
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64',
  )
  await owner.goto('/admin/images')
  await expect(owner.getByRole('heading', { name: 'Images', level: 1 })).toBeVisible()
  await owner.locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: pixel,
  })
  await owner.getByLabel('What it shows').fill('One red pixel')
  await owner.getByRole('button', { name: 'Upload' }).click()

  const card = owner.getByRole('listitem').filter({ hasText: 'One red pixel' })
  await expect(card).toBeVisible()
  await expect(card.getByRole('img', { name: 'One red pixel' })).toHaveAttribute(
    'src',
    /\/assets\/[a-z0-9-]+\/ast_[0-9a-f]{26}$/,
  )
  await expectAccessible(owner)
  await shot(owner, 'images')

  await card.getByRole('button', { name: 'Edit what it shows: pixel.png' }).click()
  await owner.getByRole('dialog').getByRole('textbox').fill('A single red pixel')
  await owner.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(
    owner.getByRole('listitem').getByRole('img', { name: 'A single red pixel' }),
  ).toBeVisible()
})

test('the owner inserts an image of the library and uploads another, from the editor', async () => {
  const blue = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
    'base64',
  )
  await owner.goto('/admin/entries/blog/en/hello-world')
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  const last = 'Plain words, one idea, and nothing that links anywhere.'

  const library = await openImagePicker(owner, last)
  await expectAccessible(owner)
  await library.getByRole('button', { name: 'Insert A single red pixel' }).click()
  await expect(library).toBeHidden()
  await expect(body.getByRole('img', { name: 'A single red pixel' })).toHaveAttribute(
    'src',
    /\/assets\/[a-z0-9-]+\/ast_[0-9a-f]{26}$/,
  )

  const upload = await openImagePicker(owner, last)
  await upload.getByRole('tab', { name: 'Upload' }).click()
  await upload.locator('input[type="file"]').setInputFiles({
    name: 'blue.png',
    mimeType: 'image/png',
    buffer: blue,
  })
  await upload.getByLabel('What it shows').fill('One blue pixel')
  await expectAccessible(owner)
  await upload.getByRole('button', { name: 'Upload and insert' }).click()
  await expect(upload).toBeHidden()
  await expect(body.getByRole('img', { name: 'One blue pixel' })).toHaveAttribute(
    'src',
    /\/assets\/[a-z0-9-]+\/ast_[0-9a-f]{26}$/,
  )

  await saveNow(owner)
  await owner.getByRole('button', { name: 'View Markdown' }).click()
  const markdown = owner.locator('.cm-content').first()
  await expect(markdown).toContainText(
    /## In shortPlain words, one idea, and nothing that links anywhere\.!\[One blue pixel\]\(asset:ast_[0-9a-f]{26}\)!\[A single red pixel\]\(asset:ast_[0-9a-f]{26}\)$/,
  )
  await expectAccessible(owner)
  await shot(owner, 'editor-images')
  await owner.getByRole('button', { name: 'Edit visually' }).click()

  await owner.goto('/admin/images')
  await expect(
    owner.getByRole('listitem').getByRole('img', { name: 'One blue pixel' }),
  ).toBeVisible()
})

test('the owner uploads a PDF to the library, opens it and copies a link to it', async () => {
  await owner.goto('/admin/images')
  await owner.locator('input[type="file"]').setInputFiles({
    name: 'policy.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\n%\u00e2\u00e3\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n'),
  })
  await owner.getByRole('textbox', { name: 'What it shows' }).fill('The privacy policy')
  await owner.getByRole('button', { name: 'Upload' }).click()

  const card = owner.getByRole('listitem').filter({ hasText: 'The privacy policy' })
  await expect(card.getByRole('link', { name: 'Open the PDF' })).toHaveAttribute(
    'href',
    /\/assets\/[a-z0-9-]+\/ast_[0-9a-f]{26}$/,
  )
  await expect(card).toContainText('policy.pdf')
  await expectAccessible(owner)
})

test('the owner gives a collection an image, a reference and a field of JSON, and edits each in the editor', async () => {
  await owner.goto('/admin/settings/collections/talks')
  await expect(owner.getByRole('heading', { name: 'talks', level: 1 })).toBeVisible()
  for (const [key, kind] of [
    ['cover', 'Image of the library'],
    ['related', 'List of texts'],
    ['extra', 'Other (JSON Schema)'],
  ] as const) {
    await owner.getByRole('button', { name: 'Add a field' }).click()
    await owner.getByRole('textbox', { name: 'Name', exact: true }).last().fill(key)
    await owner.getByRole('combobox', { name: 'Kind' }).last().click()
    await owner.getByRole('option', { name: kind, exact: true }).click()
  }
  await owner.getByRole('button', { name: 'Add a rule' }).click()
  await owner.getByRole('combobox', { name: 'Rule' }).last().click()
  await owner.getByRole('option', { name: 'reference', exact: true }).click()
  await owner.getByRole('combobox', { name: 'field*', exact: true }).last().click()
  await owner.getByRole('option', { name: 'related', exact: true }).click()
  await owner.getByRole('textbox', { name: 'collection*', exact: true }).fill('blog')
  await owner.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(owner.getByText('Saved: it applies at once').first()).toBeVisible()

  await owner.goto('/admin/entries/talks/en/a-long-talk')
  const fields = owner.getByRole('region', { name: 'Fields' })
  await expect(
    fields.getByText('The form does not show extra: edit them in the Markdown of the entry.'),
  ).toBeVisible()
  await fields.getByRole('button', { name: 'Choose an image' }).click()
  await owner.getByRole('dialog').getByRole('button', { name: 'Insert A single red pixel' }).click()
  await expect(fields.getByRole('textbox', { name: 'cover' })).toHaveValue(
    /^asset:ast_[0-9a-f]{26}$/,
  )
  await fields.getByRole('button', { name: 'related' }).click()
  await owner.getByRole('option').first().click()
  await owner.keyboard.press('Escape')
  await expect(owner.locator('[data-reka-popper-content-wrapper]')).toHaveCount(0)
  await expectAccessible(owner)
  await saveNow(owner)
  await fields.getByRole('button', { name: 'Open the Markdown' }).click()
  await expect(owner.locator('.cm-content').first()).toContainText(
    /cover: asset:ast_[0-9a-f]{26}related:\s*- [a-z0-9-]+/,
  )
})

test('the owner sets how each field merges, translates, sorts and points, and where sections start, and the server judges it', async () => {
  await owner.goto('/admin/settings/collections/talks')
  await expect(owner.getByRole('heading', { name: 'talks', level: 1 })).toBeVisible()
  const titleSettings = owner.getByRole('button', { name: 'Settings of title' })
  await expect(titleSettings).toHaveAttribute('aria-expanded', 'false')
  await titleSettings.click()
  await expect(titleSettings).toHaveAttribute('aria-expanded', 'true')
  await owner.getByRole('switch', { name: 'Filter and sort by it' }).click()
  await owner.getByRole('combobox', { name: 'Points to' }).click()
  await owner.getByRole('option', { name: 'blog', exact: true }).click()
  await owner.getByRole('combobox', { name: 'Kind' }).first().click()
  await owner.getByRole('option', { name: 'Other (JSON Schema)', exact: true }).click()
  await owner.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(owner.getByText('Not saved: fix these first')).toBeVisible()
  await expect(owner.getByText(/indexes a field that is not a string/)).toBeVisible()
  await expect(owner.getByText(/points to entries, but the field is not a string/)).toBeVisible()
  await expect(owner.getByRole('switch', { name: 'Filter and sort by it' })).toBeChecked()
  await expect(owner.getByRole('combobox', { name: 'Points to' })).toContainText('blog')
  await expectAccessible(owner)

  await owner.reload()
  await owner.getByRole('button', { name: 'Settings of title' }).click()
  await owner.getByRole('switch', { name: 'Filter and sort by it' }).click()
  await owner.getByRole('combobox', { name: 'When two changes meet' }).click()
  await expect(owner.getByRole('option', { name: 'Both lists, joined' })).toHaveCount(0)
  await owner.getByRole('option', { name: 'What the site has now' }).click()
  await owner.getByRole('button', { name: 'Settings of title' }).click()
  await owner.getByRole('button', { name: 'Settings of related' }).click()
  await owner.getByRole('combobox', { name: 'When two changes meet' }).click()
  await owner.getByRole('option', { name: 'Both lists, joined' }).click()
  await owner.getByRole('switch', { name: 'Filter and sort by it' }).click()
  await owner.getByRole('combobox', { name: 'Points to' }).click()
  await owner.getByRole('option', { name: 'blog', exact: true }).click()
  await expect(owner.getByRole('combobox', { name: 'Named by' })).toContainText('Its slug')
  await owner.getByRole('combobox', { name: 'Named by' }).click()
  await owner.getByRole('option', { name: 'Its id' }).click()
  await owner.getByRole('combobox', { name: 'A section starts at' }).click()
  await owner.getByRole('option', { name: 'Heading 3 (###)' }).click()
  await owner.getByRole('textbox', { name: 'Headings every entry has' }).fill('Summary')
  await owner.keyboard.press('Enter')
  await expectAccessible(owner)
  await shot(owner, 'collection-settings')
  await owner.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(owner.getByText('Saved: it applies at once').first()).toBeVisible()

  await owner.reload()
  await expect(owner.getByRole('combobox', { name: 'A section starts at' })).toContainText(
    'Heading 3 (###)',
  )
  await expect(owner.getByText('Summary', { exact: true })).toBeVisible()
  await owner.getByRole('button', { name: 'Settings of related' }).click()
  await expect(owner.getByRole('combobox', { name: 'When two changes meet' })).toContainText(
    'Both lists, joined',
  )
  await expect(owner.getByRole('combobox', { name: 'Points to' })).toContainText('blog')
  await expect(owner.getByRole('combobox', { name: 'Named by' })).toContainText('Its id')
  await expect(owner.getByRole('switch', { name: 'Filter and sort by it' })).toBeChecked()
  await owner.getByRole('button', { name: 'Settings of related' }).click()
  await owner.getByRole('button', { name: 'Settings of title' }).click()
  await expect(owner.getByRole('combobox', { name: 'When two changes meet' })).toContainText(
    'What the site has now',
  )
  await expect(owner.getByRole('switch', { name: 'Filter and sort by it' })).toBeChecked()
})

test('the owner goes to, moves and deletes the sections of an entry, and loads it again when an agent changed one', async () => {
  const filler = Array.from({ length: 20 }, (_, n) => `Paragraph ${n + 1} of the part.`).join(
    '\n\n',
  )
  const part = (heading: string) => `## ${heading}\n\n${filler}\n\n`
  await owner.goto('/admin/entries/new?collection=talks&locale=en')
  await owner.getByLabel('Title').fill('Parts')
  await owner.getByLabel('Slug').fill('parts')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await writeMarkdown(
    owner,
    `---\ntitle: Parts\n---\n\nThe opening.\n\n${filler}\n\n## In short\n\nShort.\n\n${part('Alpha')}### Detail\n\nA detail.\n\n${part('Beta').replace('\n\n', '\n\n#### Note\n\n')}${part('Gamma')}`,
  )
  await saveNow(owner)

  await owner.getByRole('tab', { name: 'Sections' }).click()
  await expect(owner.getByRole('complementary', { name: 'Sections' })).toBeVisible()
  const outline = owner.getByRole('list', { name: 'Sections of the entry' })
  await expect(outline.locator('li')).toContainText([
    'In short',
    'Alpha',
    'Detail',
    'Beta',
    'Gamma',
  ])
  await expect(outline.locator('li').filter({ hasText: 'Gamma' })).toContainText(/sec_\S+/)
  await expect(outline.getByRole('button', { name: 'Move In short up' })).toBeDisabled()
  await expect(outline.getByRole('button', { name: 'Move Gamma down' })).toBeDisabled()
  await expectAccessible(owner)

  await outline.getByRole('button', { name: 'Detail', exact: true }).click()
  await expect(owner.locator('.cm-activeLine')).toHaveText('### Detail')
  await expect(owner.locator('.cm-activeLine')).toBeInViewport()
  await expect(owner.locator('.cm-content')).toBeFocused()
  await owner.getByRole('button', { name: 'Edit visually' }).click()
  const gamma = owner
    .getByRole('textbox', { name: 'Body of the entry' })
    .getByRole('heading', { name: 'Gamma' })
  await outline.getByRole('button', { name: 'Before the first heading', exact: true }).click()
  await expect(
    owner.getByRole('textbox', { name: 'Body of the entry' }).getByText('The opening.'),
  ).toBeInViewport()
  await expect(gamma).not.toBeInViewport()
  await outline.getByRole('button', { name: 'Gamma', exact: true }).click()
  await expect(gamma).toBeInViewport()

  await outline.getByRole('button', { name: 'Move Gamma up' }).click()
  await expect(owner.getByText('Section moved', { exact: true }).first()).toBeVisible()
  await expect(outline.locator('li')).toContainText([
    'In short',
    'Alpha',
    'Detail',
    'Gamma',
    'Beta',
  ])

  await outline.getByRole('button', { name: 'Delete Alpha' }).click()
  const confirm = owner.getByRole('dialog', { name: 'Delete the section Alpha?' })
  await expect(confirm).toBeVisible()
  await expectAccessible(owner)
  await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(owner.getByText('Section deleted', { exact: true }).first()).toBeVisible()
  await expect(outline.getByRole('button', { name: 'Alpha', exact: true })).toHaveCount(0)
  await expect(
    owner
      .getByRole('textbox', { name: 'Body of the entry' })
      .getByRole('heading', { name: 'Alpha' }),
  ).toHaveCount(0)

  await owner.getByRole('tab', { name: 'History' }).click()
  await owner.getByRole('list', { name: 'History of the entry' }).getByRole('button').nth(1).click()
  const revision = owner.getByRole('dialog')
  await expect(
    revision.getByRole('region', { name: 'Sections that differ from the latest revision' }),
  ).toContainText('Alpha · only in this one')
  await expectAccessible(owner)
  await owner.keyboard.press('Escape')

  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('section agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  await owner.route('**/v1/admin/presence', (route) => route.abort())
  await owner.goto('/admin/entries/talks/en/parts?panel=sections')
  await expect(outline.getByRole('button', { name: 'Beta', exact: true })).toBeVisible()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  try {
    const read = await agent.call('get_entry', {
      collection: 'talks',
      locale: 'en',
      slug: 'parts',
      outline: true,
    })
    const entry = Object(read.output['entry'])
    const sections: unknown[] = Array.isArray(entry['sections']) ? entry['sections'] : []
    const beta = Object(sections.find((section) => Object(section)['heading'] === 'Beta'))
    const changed = await agent.call('update_section', {
      id: entry['id'],
      section: beta['id'],
      hash: beta['hash'],
      markdown: '## Beta\n\nAn agent wrote this part again.\n',
    })
    expect(changed.output['outcome']).toBe('saved')
  } finally {
    await agent.close()
  }

  await outline.getByRole('button', { name: 'Move Beta up' }).click()
  await expect(owner.getByText('Someone changed this entry since you opened it')).toBeVisible()
  await expect(
    owner.getByText('Changed: Beta. Load it again to see their change, then decide.'),
  ).toBeVisible()
  await expect(outline.getByRole('button', { name: 'Delete Beta' })).toBeDisabled()
  await expectAccessible(owner)
  await owner.getByRole('button', { name: 'Load again' }).click()
  await expect(owner.getByText('Someone changed this entry since you opened it')).toHaveCount(0)
  await expect(owner.getByText('An agent wrote this part again.')).toBeVisible()
  await owner.unroute('**/v1/admin/presence')

  await owner.getByRole('textbox', { name: 'Body of the entry' }).getByText('Short.').click()
  await owner.keyboard.press('End')
  await owner.keyboard.type(' More.')
  await expect(
    owner.getByText('Save or undo your changes first: a section changes as it was saved.'),
  ).toBeVisible()
  await expect(outline.getByRole('button', { name: 'Delete Beta' })).toBeDisabled()
  await saveNow(owner)
  await expect(outline.getByRole('button', { name: 'Delete Beta' })).toBeEnabled()
})

test('the owner reads the activity log: what was done, by whom, and the detail of a line', async () => {
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('campaign agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  let parent = ''
  try {
    const run = { 'com.hollware/run': 'campana-verano' }
    const markdown = post('Summer run', 'summer-run')
    const drafted = await agent.call(
      'create_draft',
      { collection: 'blog', locale: 'en', slug: 'summer-run', markdown },
      run,
    )
    const entry = Object(drafted.output['entry'])
    parent = String(Object(drafted.output['receipt'])['id'])
    const first = Object((await agent.call('get_operation', { id: parent })).output['operation'])
    const edited = await agent.call(
      'update_draft',
      { id: entry['id'], version: entry['version'], markdown: `${markdown}\nMore.\n` },
      { ...run, 'com.hollware/parent': parent, 'com.hollware/onBehalfOf': first['actor'] },
    )
    expect(edited.output['outcome']).toBe('saved')
  } finally {
    await agent.close()
  }

  await owner.goto('/admin/settings/activity')
  await expect(owner.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible()
  const published = owner.getByRole('row', { name: /Published an entry/ }).first()
  await expect(published).toContainText('Olga')
  await expect(published).toContainText('person')
  await expect(published).toContainText('ok')

  await published.getByRole('button', { name: 'Show the detail of publish' }).click()
  await expect(owner.getByRole('dialog').getByText('Declared by the client')).toBeVisible()
  await expectAccessible(owner)
  await owner.keyboard.press('Escape')

  await owner.getByRole('combobox', { name: 'Action' }).click()
  await owner.getByRole('option', { name: 'Approved a review' }).click()
  await expect(owner.getByRole('row', { name: /Approved a review/ }).first()).toBeVisible()
  await expect(owner.getByRole('row', { name: /Published an entry/ })).toHaveCount(0)
  await shot(owner, 'activity-filtered')

  await owner.getByRole('tab', { name: 'Operations' }).click()
  const inRun = owner.getByRole('row', { name: /campana-verano/ })
  await expect(inRun).toHaveCount(2)
  const edit = inRun.filter({ hasText: 'Edited a draft' })
  await expect(edit).toContainText(/Olga\s*via tok_/)
  await expect(edit.getByRole('cell').nth(4)).toHaveText('Olga')
  await expect(inRun.filter({ hasText: 'Created a draft' }).getByRole('cell').nth(4)).toHaveText('')
  await edit.getByRole('button', { name: 'Show the detail of Edited a draft' }).click()
  const detail = owner.getByRole('dialog')
  await expect(detail.getByText('campana-verano')).toBeVisible()
  await expect(detail.getByText(parent, { exact: true })).toBeVisible()
  await expectAccessible(owner)
  await shot(owner, 'operation-run')
  await owner.keyboard.press('Escape')

  const receipt = owner.getByRole('row', { name: /Published an entry/ }).first()
  await expect(receipt).toContainText('Olga')
  await expect(receipt).toContainText('succeeded')
  await receipt.getByRole('button', { name: 'Show the detail of Published an entry' }).click()
  await expect(owner.getByRole('dialog').getByText('Key', { exact: true })).toBeVisible()
  await expectAccessible(owner)
  await owner.keyboard.press('Escape')
})

test('the owner nests the pages of a help center, and moves them in the tree with the keyboard and by dragging', async () => {
  for (const [slug, title, parent] of [
    ['facturacion', 'Facturación', null],
    ['pagos', 'Pagos', 'facturacion'],
    ['tarjetas', 'Tarjetas', 'facturacion'],
  ] as const) {
    await owner.goto(
      `/admin/entries/new?collection=help&locale=es${parent === null ? '' : `&parent=${parent}`}`,
    )
    await owner.getByLabel('Title').fill(title)
    await owner.getByLabel('Slug').fill(slug)
    await owner.getByRole('button', { name: 'Create the draft' }).click()
    await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  }
  await expect(owner.getByRole('navigation', { name: 'Where you are' })).toContainText(
    'Facturación',
  )

  await owner.goto('/admin/entries?collection=help&locale=es')
  const tree = owner.getByRole('tree', { name: 'Entries as a tree' })
  const order = () =>
    tree
      .getByRole('treeitem')
      .evaluateAll((items) =>
        items.map(
          (item) => `${item.getAttribute('aria-level')} ${item.querySelector('a')?.textContent}`,
        ),
      )
      .catch(() => [])
  await expect.poll(order).toEqual(['1 Facturación', '2 Pagos', '2 Tarjetas'])
  await expectAccessible(owner)
  await shot(owner, 'entries-tree')

  await tree.getByRole('button', { name: 'Move Tarjetas' }).click()
  await owner.getByRole('menuitem', { name: 'Move up' }).click()
  await expect.poll(order).toEqual(['1 Facturación', '2 Tarjetas', '2 Pagos'])

  await tree.locator('[data-slug="pagos"]').dragTo(tree.locator('[data-slug="facturacion"]'), {
    targetPosition: { x: 80, y: 2 },
  })
  await expect.poll(order).toEqual(['1 Pagos', '1 Facturación', '2 Tarjetas'])
})

test('the owner reviews a ChangeSet an agent wrote, approves it with their passkey, puts it live and goes back', async () => {
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('changeset agent')
  const publishes = owner.getByRole('note').filter({ hasText: 'past any person' })
  await owner.getByRole('checkbox', { name: 'content:publish' }).check()
  await expect(publishes).toBeVisible()
  await owner.getByRole('checkbox', { name: 'content:publish' }).uncheck()
  await expect(publishes).toHaveCount(0)
  const grants = owner.getByRole('status').filter({ hasText: 'What it may do:' })
  const write = owner.getByRole('checkbox', { name: 'content:write', exact: true })
  const menus = owner.getByRole('checkbox', { name: 'menus:manage', exact: true })
  await expect(grants).toHaveText(
    'What it may do: content:read, content:write, review:read, review:comment, entries:write, changesets:write, menus:manage, layouts:manage, media:write',
  )
  await owner.getByText('One primitive only').click()
  await menus.check()
  await expect(write).not.toBeChecked()
  await expect(grants).toHaveText('What it may do: content:read, review:read, menus:manage')
  await expectAccessible(owner)
  await write.check()
  await expect(menus).not.toBeChecked()
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  try {
    const opened = await agent.call('create_changeset', { title: 'Summer campaign' })
    const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
    const draft = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'summer-campaign',
      markdown: post('Summer campaign', 'summer-campaign'),
      changeset: id,
    })
    expect(draft.output['outcome']).toBe('saved')
    const asked = await agent.call('request_review', { changeset: id })
    expect(asked.output['outcome']).toBe('pending_review')

    await owner.goto('/admin/changesets')
    await expect(owner.getByRole('heading', { name: 'ChangeSets', level: 1 })).toBeVisible()
    const row = owner.getByRole('link', { name: /Summer campaign/ })
    await expect(row).toContainText('1 entry')
    await expect(row).toContainText('Waits for review')
    await expect(row).toContainText('opened by You')
    await expectAccessible(owner)
    await row.click()

    const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
    await expect(
      changeset.getByRole('heading', { name: 'Summer campaign', level: 2 }),
    ).toBeVisible()
    await expect(changeset.getByText(/^Generation \d+ · [0-9a-f]{12}$/)).toBeVisible()
    await expect(changeset.getByText(/^Waits for review, asked by You/)).toBeVisible()
    const item = changeset.getByRole('article', { name: 'Summer campaign' })
    await expect(item.getByText('Creates it')).toBeVisible()
    await expect(item.getByText('1 warning')).toBeVisible()
    await item.getByRole('button', { name: 'Show what it changes' }).click()
    await expect(
      item.getByText(/^On the left what the site publishes \(nothing yet\)/),
    ).toBeVisible()
    await expectAccessible(owner)
    await shot(owner, 'changeset')

    await changeset.getByRole('button', { name: 'Approve' }).click()
    await expect(owner.getByText('Approved: it may go live now').first()).toBeVisible()
    await expect(changeset.getByText(/Approved by You, .*, at generation \d+\.$/)).toBeVisible()

    await changeset.getByRole('button', { name: 'Put it live at a time' }).click()
    const later = owner.getByRole('dialog', { name: 'Put it live at a time' })
    await expect(later.getByLabel('When')).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    await expectAccessible(owner)
    await later.getByRole('button', { name: 'Put it live at a time' }).click()
    await expect(changeset.getByText(/Goes live /)).toBeVisible()
    await changeset.getByRole('button', { name: 'Cancel its time' }).click()
    await expect(owner.getByText('Its time was cancelled').first()).toBeVisible()
    await expect(changeset.getByText(/Goes live /)).toHaveCount(0)

    await changeset.getByRole('button', { name: 'Put it live now' }).click()
    await expect(owner.getByText('Live: the site has it now').first()).toBeVisible()
    await expect(changeset.getByText(/^Went live /)).toBeVisible()
    const live = await agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'summer-campaign',
      published: true,
    })
    expect(live.output['outcome']).toBe('ok')

    await owner.goto('/admin/changesets')
    const releases = owner.getByRole('region', { name: 'Releases' })
    const current = releases.getByRole('listitem').filter({ hasText: 'A ChangeSet went live' })
    await expect(current).toContainText('Live')
    await current.getByRole('button', { name: 'What it changed' }).click()
    await expect(
      current.getByText('Summer campaign · blog/en/summer-campaign', { exact: true }),
    ).toBeVisible()
    await expectAccessible(owner)

    const before = releases.getByRole('listitem').filter({ hasText: 'Before the first ChangeSet' })
    await before.getByRole('button', { name: 'Go back to it' }).click()
    const back = owner.getByRole('dialog', { name: /^Go back to the release of / })
    await expect(back.getByText('It undoes this release:')).toBeVisible()
    await expect(back.getByText(/^A ChangeSet went live · /)).toBeVisible()
    await expect(
      back.getByText('Summer campaign · blog/en/summer-campaign', { exact: true }),
    ).toBeVisible()
    await expectAccessible(owner)
    await back.getByRole('button', { name: 'Go back to it' }).click()
    await expect(owner.getByText('Back: 1 page went back').first()).toBeVisible()
    await expect(
      releases.getByRole('listitem').filter({ hasText: 'Went back' }).first(),
    ).toContainText('Live')
    const gone = await agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'summer-campaign',
      published: true,
    })
    expect(gone.output['outcome']).toBe('not_found')
  } finally {
    await agent.close()
  }
})

test('the owner may approve a ChangeSet only once every entry of it is on the page, below what it changes', async () => {
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('paged agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  try {
    const opened = await agent.call('create_changeset', { title: 'Fifty-one posts' })
    const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
    for (let index = 0; index < 51; index += 1) {
      const slug = `paged-${String(index).padStart(2, '0')}`
      const draft = await agent.call('create_draft', {
        collection: 'blog',
        locale: 'en',
        slug,
        markdown: post(`Paged ${index}`, slug),
        changeset: id,
      })
      expect(draft.output['outcome']).toBe('saved')
    }
    expect((await agent.call('request_review', { changeset: id })).output['outcome']).toBe(
      'pending_review',
    )

    await owner.goto(`/admin/changesets?id=${id}`)
    const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
    const approve = changeset.getByRole('button', { name: 'Approve' })
    await expect(approve).toBeDisabled()
    await expect(
      changeset.getByText('Load every entry first: approve only what you have seen.'),
    ).toBeVisible()
    await expect(
      changeset
        .locator('section[aria-label]')
        .evaluateAll((sections) => sections.map((one) => one.getAttribute('aria-label'))),
    ).resolves.toEqual(['Review', 'Evidence', 'What it changes', 'What you may do'])
    await expectAccessible(owner)
    await changeset.getByRole('button', { name: 'Show more' }).click()
    await expect(changeset.getByRole('button', { name: 'Show more' })).toHaveCount(0)
    await expect(approve).toBeEnabled()
    await expect(
      changeset.getByText('Load every entry first: approve only what you have seen.'),
    ).toHaveCount(0)
    await owner.getByRole('link', { name: 'All ChangeSets' }).click()
    await owner.getByRole('link', { name: /Fifty-one posts/ }).click()
    await expect(approve).toBeDisabled()
    await expect(
      changeset.getByText('Load every entry first: approve only what you have seen.'),
    ).toBeVisible()
    await expect(changeset.getByRole('button', { name: 'Show more' })).toHaveCount(1)
    const abandoned = await agent.call('abandon_changeset', { id })
    expect(abandoned.output['outcome']).toBe('abandoned')
  } finally {
    await agent.close()
  }
})

test('the owner sees what a recipe becomes as the ChangeSet has it now, even when an earlier answer arrives late', async () => {
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('recipe agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  const card = (revision: number, size: string) =>
    agent.call('set_recipe', {
      changeset: id,
      name: 'card',
      revision,
      label: { en: 'Card' },
      nodes: [{ depth: 0, kind: 'spacer', props: { size } }],
    })
  const opened = await agent.call('create_changeset', { title: 'A card that moves' })
  const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let answered = () => {}
  const late = new Promise<void>((resolve) => {
    answered = resolve
  })
  let first = true
  try {
    expect((await card(0, 'xl')).output['outcome']).toBe('recorded')
    await owner.goto(`/admin/changesets?id=${id}`)
    const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
    const definitions = changeset.getByRole('region', { name: 'Block types, recipes and layouts' })
    await expect(definitions.getByRole('listitem')).toContainText('at revision 1')
    await owner.route('**/v1/ops/get_changeset', async (route) => {
      if (!first || !(route.request().postData() ?? '').includes('"definition"')) {
        return route.fallback()
      }
      first = false
      const response = await route.fetch()
      await held
      await route.fulfill({ response })
      answered()
    })
    await definitions.getByText('What it holds').click()
    expect((await card(1, 'sm')).output['outcome']).toBe('recorded')
    await changeset.getByRole('button', { name: 'Ask for a review' }).click()
    await expect(owner.getByText('Sent for review').first()).toBeVisible()
    await expect(definitions.getByRole('listitem')).toContainText('at revision 2')
    release()
    await late
    await expect(definitions.getByRole('figure')).toHaveCount(0)
    await expect(definitions.getByText('"xl"')).toHaveCount(0)
    await definitions.getByText('What it holds').click()
    await expect(
      definitions.getByRole('figure').filter({ hasText: 'What it becomes' }),
    ).toContainText('"sm"')
    await expect(definitions.getByText('"xl"')).toHaveCount(0)
  } finally {
    release()
    await owner.unroute('**/v1/ops/get_changeset')
    await agent.call('abandon_changeset', { id })
    await agent.close()
  }
})

test('the owner nests a menu in a new ChangeSet, and finds it in the ChangeSet', async () => {
  await owner.goto('/admin/settings/site/menus')
  await expect(owner.getByRole('heading', { name: 'Menus', level: 1 })).toBeVisible()
  await expect(owner.getByText('The site has no menu yet: name one to create it.')).toBeVisible()
  await owner.getByRole('textbox', { name: 'Name of a new menu' }).fill('footer')
  await owner.getByRole('button', { name: 'New menu' }).click()
  const editor = owner.getByRole('region', { name: 'The menu footer' })
  await expect(editor.getByText('It has no item yet.')).toBeVisible()

  await editor.getByRole('button', { name: 'Add an item' }).click()
  const first = editor.getByRole('listitem', { name: /^Item 1:/ })
  await expect(first.getByText('Give it a label in es, the default locale.')).toBeVisible()
  await first.getByRole('textbox', { name: 'Label in es' }).fill('Ayuda')
  await first.getByRole('textbox', { name: 'Label in en' }).fill('Help')
  await expect(first.getByText('Give it a label in es, the default locale.')).toHaveCount(0)

  await editor.getByRole('button', { name: 'Add an item' }).click()
  const second = editor.getByRole('listitem', { name: /^Item 2:/ })
  await second.getByRole('textbox', { name: 'Label in es' }).fill('Acerca')
  await second.getByRole('combobox', { name: 'Link' }).click()
  await owner.getByRole('option', { name: 'A path' }).click()
  await second.getByRole('textbox', { name: 'Path' }).fill('/acerca/')
  await expect(
    second.getByRole('button', { name: 'Outdent, with the items below it' }),
  ).toBeDisabled()
  await second.getByRole('button', { name: 'Indent, with the items below it' }).focus()
  await owner.keyboard.press('Enter')
  await expect(
    second.getByRole('button', { name: 'Outdent, with the items below it' }),
  ).toBeEnabled()
  await expectAccessible(owner)
  await shot(owner, 'menus')

  await expect(owner.getByRole('combobox', { name: 'ChangeSet' })).toHaveText('A new ChangeSet')
  await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
  await expect(
    owner.getByText('Saved to the ChangeSet. It goes live with it.').first(),
  ).toBeVisible()
  await expect(owner).toHaveURL(/changeset=chs_/)
  const id = new URL(owner.url()).searchParams.get('changeset') ?? ''
  await expect(owner.getByRole('combobox', { name: 'ChangeSet' })).toHaveText('The menu footer')
  await expect(editor.getByRole('listitem', { name: 'Item 2: Acerca' })).toHaveAttribute(
    'style',
    /margin-inline-start: 1\.5rem/,
  )

  await owner.goto(`/admin/changesets?id=${id}`)
  const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
  await expect(changeset.getByRole('heading', { name: 'The menu footer', level: 2 })).toBeVisible()
  const menus = changeset.getByRole('region', { name: 'Menus' })
  await expect(menus.getByText('The menu footer: new, at revision 1')).toBeVisible()
  await expectAccessible(owner)
  await menus.getByRole('link', { name: 'Edit the menu footer' }).click()
  await expect(owner.getByRole('listitem', { name: 'Item 1: Ayuda' })).toBeVisible()
  await expect(owner.getByRole('listitem', { name: 'Item 2: Acerca' })).toBeVisible()
  await owner.goto(`/admin/changesets?id=${id}`)
  await changeset.getByRole('button', { name: 'Abandon' }).click()
  await expect(owner.getByText('Abandoned: nothing of it reaches the site').first()).toBeVisible()
})

test('the owner reads a stale menu, recipe and block type of a ChangeSet but writes none, and none after a failed read until it reads again', async () => {
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('stale agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  const opened = await agent.call('create_changeset', { title: 'Three definitions' })
  const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
  let mode: 'stale' | 'failed' | 'fresh' = 'stale'
  let hold: Promise<void> | null = null
  try {
    const written = [
      await agent.call('set_menu', {
        changeset: id,
        name: 'aside',
        revision: 0,
        items: [{ depth: 0, label: { es: 'Ayuda' }, link: { path: '/ayuda/' } }],
      }),
      await agent.call('set_recipe', {
        changeset: id,
        name: 'panel',
        revision: 0,
        label: { en: 'Panel' },
        nodes: [{ depth: 0, kind: 'spacer', props: { size: 'sm' } }],
      }),
      await agent.call('set_block_type', {
        changeset: id,
        name: 'notice',
        revision: 0,
        props: { type: 'object', properties: {}, additionalProperties: false },
        slots: { default: { markdown: true } },
        allowedIn: { collections: ['blog'], topLevel: true },
      }),
    ]
    expect(written.map(({ output }) => output['outcome'])).toEqual([
      'recorded',
      'recorded',
      'recorded',
    ])
    await owner.route('**/v1/ops/get_changeset', async (route) => {
      if (hold !== null) await hold
      if (mode === 'failed') {
        return route.fulfill({
          status: 409,
          json: { code: 'conflict', message: 'The ChangeSet is busy.', fix: 'Read it again.' },
        })
      }
      const response = await route.fetch()
      const body: unknown = await response.json()
      for (const kind of ['menus', 'recipes', 'blocks']) {
        const changes: unknown = Reflect.get(Object(body), kind)
        for (const change of Array.isArray(changes) ? changes : []) {
          Reflect.set(Object(change), 'stale', mode === 'stale')
        }
      }
      return route.fulfill({ response, json: body })
    })
    await owner.route('**/v1/ops/list_changesets', (route) =>
      route.fulfill({
        status: 409,
        json: { code: 'conflict', message: 'The list is busy.', fix: 'Read it again.' },
      }),
    )
    await owner.goto('/admin/settings/site/menus?menu=aside')
    const unlisted = owner.getByText('The list is busy.', { exact: false })
    await expect(unlisted).toBeVisible()
    await owner.unroute('**/v1/ops/list_changesets')
    await owner.getByRole('main').getByRole('button', { name: 'Try again' }).click()
    await expect(unlisted).toHaveCount(0)
    const picker = owner.getByRole('combobox', { name: 'ChangeSet' })
    await picker.click()
    await expect(owner.getByRole('option', { name: 'Three definitions' })).toBeVisible()
    await owner.keyboard.press('Escape')

    for (const { path, param, definition, name, region, field, type, held } of [
      {
        path: 'menus',
        param: 'menu',
        definition: 'Menu',
        name: 'aside',
        region: 'The menu aside',
        field: (editor: Locator) => editor.getByRole('button', { name: 'Add an item' }),
        type: (editor: Locator) => editor.getByRole('button', { name: 'Add an item' }).click(),
        held: (editor: Locator) =>
          expect(editor.getByRole('listitem', { name: 'Item 1: Ayuda' })).toBeVisible(),
      },
      {
        path: 'recipes',
        param: 'recipe',
        definition: 'Recipe',
        name: 'panel',
        region: 'The recipe panel',
        field: (editor: Locator) => editor.getByRole('textbox', { name: 'Nodes' }),
        type: (editor: Locator) =>
          editor.getByRole('textbox', { name: 'Nodes' }).fill('[{ "depth": 0, "kind": "slot" }]'),
        held: (editor: Locator) =>
          expect(editor.getByRole('textbox', { name: 'Nodes' })).toHaveValue(/"spacer"/),
      },
      {
        path: 'blocks',
        param: 'block',
        definition: 'Block type',
        name: 'notice',
        region: 'The block type notice',
        field: (editor: Locator) => editor.getByRole('textbox', { name: 'Definition' }),
        type: (editor: Locator) => editor.getByRole('textbox', { name: 'Definition' }).fill('{}'),
        held: (editor: Locator) =>
          expect(editor.getByRole('textbox', { name: 'Definition' })).toHaveValue(/"markdown"/),
      },
    ]) {
      mode = 'failed'
      await owner.route('**/v1/ops/describe_site', (route) =>
        route.fulfill({
          status: 409,
          json: { code: 'conflict', message: 'The site is busy.', fix: 'Read it again.' },
        }),
      )
      await owner.goto(`/admin/settings/site/${path}?${param}=${name}&changeset=${id}`)
      const page = owner.getByRole('main')
      await expect(page.getByText('The site is busy.', { exact: false })).toBeVisible()
      await expect(page.getByText('Loading…')).toHaveCount(0)
      await owner.unroute('**/v1/ops/describe_site')
      await page.getByRole('button', { name: 'Try again' }).click()
      const editor = owner.getByRole('region', { name: region })
      const save = editor.getByRole('button', { name: 'Save to ChangeSet' })
      const remove = editor.getByRole('button', { name: 'Delete in the ChangeSet' })
      const stale = editor.getByText(/^The site changed it since this ChangeSet did/)
      const busy = editor.getByText('The ChangeSet is busy.', { exact: false })
      await expect(busy).toBeVisible()
      await expect(editor.getByText('Loading…')).toBeHidden()
      await expect(save).toHaveCount(0)
      await expect(picker).toBeEnabled()
      await picker.click()
      await owner.getByRole('option', { name: 'A new ChangeSet' }).click()
      await expect(busy).toHaveCount(0)
      await type(editor)
      await picker.click()
      await owner.getByRole('option', { name: 'Three definitions' }).click()
      await expect(busy).toBeVisible()

      mode = 'stale'
      await editor.getByRole('button', { name: 'Try again' }).click()
      await expect(stale).toBeVisible()
      await expect(busy).toHaveCount(0)
      await expect(save).toBeDisabled()
      await expect(remove).toBeDisabled()
      if (path === 'recipes') {
        await expect(owner.getByText('The layouts of the ChangeSet were not read')).toHaveCount(0)
      }
      const typed = editor.getByText('Loading it again drops what you typed.')
      await expect(typed).toBeVisible()
      await expect(field(editor)).toBeDisabled()
      const frozen = owner.getByRole('main').locator('[inert]')
      const gate = Promise.withResolvers<void>()
      hold = gate.promise
      await editor.getByRole('button', { name: 'Load it again' }).click()
      await expect(frozen).toHaveCount(1)
      for (const part of [
        owner.getByRole('combobox', { name: definition, exact: true, includeHidden: true }),
        owner.getByRole('combobox', { name: 'ChangeSet', exact: true, includeHidden: true }),
        owner.getByRole('region', { name: region, includeHidden: true }),
      ]) {
        await expect(frozen.locator(part)).toHaveCount(1)
      }
      hold = null
      gate.resolve()
      await held(editor)
      await expect(frozen).toHaveCount(0)
      await expect(typed).toHaveCount(0)
      await expect(stale).toBeVisible()
      await expect(field(editor)).toBeDisabled()
      await expectAccessible(owner)

      mode = 'fresh'
      await expect(async () => {
        await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        await expect(stale).toHaveCount(0, { timeout: 1_000 })
      }).toPass({ timeout: 30_000 })
      await expect(save).toBeEnabled()
      await expect(remove).toBeEnabled()

      mode = 'failed'
      await expect(async () => {
        await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        await expect(busy).toBeVisible({ timeout: 1_000 })
      }).toPass({ timeout: 30_000 })
      await expect(stale).toHaveCount(0)
      await expect(save).toBeDisabled()
      await expect(remove).toBeDisabled()

      mode = 'fresh'
      await editor.getByRole('button', { name: 'Try again' }).click()
      await expect(busy).toHaveCount(0)
      await expect(stale).toHaveCount(0)
      await expect(save).toBeEnabled()
      await expect(remove).toBeEnabled()
      await expect(field(editor)).toBeEnabled()

      if (path === 'menus') {
        await editor.getByRole('combobox', { name: 'Link' }).click()
        await owner.getByRole('option', { name: 'An entry' }).click()
        const finder = owner.getByRole('dialog', { name: 'Find an entry' })
        await expect(finder).toBeVisible()
        mode = 'stale'
        await expect(async () => {
          await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
          await expect(finder).toBeHidden({ timeout: 1_000 })
        }).toPass({ timeout: 30_000 })
        await expect(stale).toBeVisible()
        mode = 'fresh'

        await owner.route('**/v1/admin/me', async (route) => {
          const response = await route.fetch()
          const scopes = ['content:read', 'menus:manage']
          return route.fulfill({ response, json: { ...Object(await response.json()), scopes } })
        })
        const narrowed = owner.waitForResponse('**/v1/admin/me')
        await owner.reload()
        await narrowed
        await expect(save).toBeEnabled()
        await expect(remove).toBeEnabled()
        await picker.click()
        await owner.getByRole('option', { name: 'A new ChangeSet' }).click()
        await expect(owner).not.toHaveURL(/changeset=/)
        await type(editor)
        await expect(save).toBeDisabled()
        await owner.unroute('**/v1/admin/me')
        await owner.goto(`/admin/settings/site/${path}?${param}=${name}&changeset=${id}`)
        await expect(save).toBeEnabled()
      }

      await owner.route('**/v1/admin/me', async (route) => {
        const response = await route.fetch()
        const scopes = ['content:read', 'review:read', 'review:comment']
        return route.fulfill({ response, json: { ...Object(await response.json()), scopes } })
      })
      const signed = owner.waitForResponse('**/v1/admin/me')
      await owner.reload()
      await signed
      await expect(remove).toBeVisible()
      await expect(busy).toHaveCount(0)
      await expect(stale).toHaveCount(0)
      await expect(save).toBeDisabled()
      await expect(remove).toBeDisabled()
      if (path === 'recipes') {
        const layout = owner.getByRole('group', { name: 'The layout of blog' })
        await expect(layout.getByRole('textbox', { name: 'Field' })).toBeEnabled()
        await expect(layout.getByRole('button', { name: 'Save the layout' })).toBeDisabled()
      }
      await owner.unroute('**/v1/admin/me')
    }
  } finally {
    await owner.unroute('**/v1/ops/get_changeset')
    await agent.call('abandon_changeset', { id })
    await agent.close()
  }
})

async function approvedAndLive() {
  const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
  await changeset.getByRole('button', { name: 'Ask for a review' }).click()
  await expect(owner.getByText('Sent for review').first()).toBeVisible()
  await changeset.getByRole('button', { name: 'Approve' }).click()
  await expect(owner.getByText('Approved: it may go live now').first()).toBeVisible()
  await changeset.getByRole('button', { name: 'Put it live now' }).click()
  await expect(owner.getByText('Live: the site has it now').first()).toBeVisible()
}

test('a form the owner types in keeps their words when an agent changes the same, and saves over nothing', async () => {
  const readAgain = (name: string, text: string) =>
    expect(async () => {
      const read = owner.waitForResponse((answer) => answer.url().endsWith(`/v1/ops/${name}`), {
        timeout: 1_000,
      })
      await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
      expect(await (await read).text()).toContain(text)
    }).toPass({ timeout: 30_000 })
  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('forms agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  const opened = await agent.call('create_changeset', { title: 'Two hands on one menu' })
  const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
  const menu = (revision: number, label: string) =>
    agent.call('set_menu', {
      changeset: id,
      name: 'shared',
      revision,
      items: [{ depth: 0, label: { es: label }, link: { path: '/acerca/' } }],
    })
  const stored = async (operation: string, name: string) =>
    JSON.stringify((await agent.call(operation, { name, changeset: id })).output)
  try {
    expect((await menu(0, 'Primero')).output['outcome']).toBe('recorded')
    await owner.goto(`/admin/settings/site/menus?menu=shared&changeset=${id}`)
    const editor = owner.getByRole('region', { name: 'The menu shared' })
    const label = editor.getByRole('textbox', { name: 'Label in es' })
    await expect(label).toHaveValue('Primero')
    await label.fill('Mío')
    expect((await menu(1, 'Del agente')).output['outcome']).toBe('recorded')
    await readAgain('get_menu', 'Del agente')
    await expect(label).toHaveValue('Mío')
    await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
    await expect(owner.getByText(/^It is at revision 2 since you read it/).first()).toBeVisible()
    await expect(label).toHaveValue('Mío')
    expect(await stored('get_menu', 'shared')).toContain('Del agente')
    await owner.getByRole('button', { name: 'Load it again' }).first().click()
    await expect(label).toHaveValue('Del agente')
    await label.fill('Mío')
    await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
    await expect.poll(() => stored('get_menu', 'shared')).toContain('Mío')
    await label.fill('Tarde')
    const rewritten: number[] = []
    await owner.route('**/v1/ops/set_menu', async (route) => {
      const sent: unknown = route.request().postDataJSON()
      rewritten.push(Number(Reflect.get(Object(sent), 'revision')))
      await route.continue({ postData: JSON.stringify({ ...Object(sent), revision: 1 }) })
    })
    await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
    const late = owner
      .getByRole('region', { name: /^Notifications/ })
      .getByRole('listitem')
      .filter({ hasText: 'It is at revision 3 since you read it' })
    await expect(late).toBeVisible()
    expect(rewritten).toEqual([3])
    await owner.unroute('**/v1/ops/set_menu')
    await late.getByRole('button', { name: 'Load it again' }).click()
    await expect(label).toHaveValue('Mío')

    const recipe = await agent.call('set_recipe', {
      changeset: id,
      name: 'plain',
      revision: 0,
      label: { en: 'Plain' },
      nodes: [{ depth: 0, kind: 'slot', bind: { body: true } }],
    })
    expect(recipe.output['outcome']).toBe('recorded')
    const account = Promise.withResolvers<void>()
    await owner.route('**/v1/admin/me', async (route) => {
      await account.promise
      await route.abort()
    })
    await owner.goto(`/admin/settings/site/recipes?recipe=plain&changeset=${id}`)
    try {
      await expect(owner.locator('#dashboard-panel-main').getByRole('status')).toBeVisible()
      await expect(owner.getByRole('textbox', { name: 'Nodes' })).toHaveCount(0)
    } finally {
      account.resolve()
    }
    await expect(owner.getByText('Your account could not be read')).toBeVisible()
    await owner.unroute('**/v1/admin/me')
    await owner.getByRole('button', { name: 'Try again', exact: true }).click()
    const nodes = owner.getByRole('textbox', { name: 'Nodes' })
    await expect(nodes).toHaveValue(/"slot"/)
    const typed = '[{ "depth": 0, "kind": "spacer" }]'
    await nodes.fill(typed)
    const layout = owner.getByRole('group', { name: 'The layout of blog' })
    const pick = async (recipe: string) => {
      await layout.getByRole('combobox').click()
      await owner.getByRole('option', { name: recipe, exact: true }).click()
      const written = owner.waitForResponse((answer) => answer.url().endsWith('/v1/ops/set_layout'))
      const read = owner.waitForResponse((answer) => answer.url().endsWith('/v1/ops/get_recipe'))
      await layout.getByRole('button', { name: 'Save the layout' }).click()
      expect(await (await written).json()).toMatchObject({ outcome: 'recorded' })
      await (await read).finished()
      await expect(layout.getByRole('combobox')).toHaveText(recipe)
    }
    await pick('plain')
    await expect(nodes).toHaveValue(typed)
    await owner.reload()
    await expect(layout.getByRole('combobox')).toHaveText('plain')
    await pick('None')
    await owner.reload()
    await expect(nodes).toHaveValue(/"slot"/)
    await expect(layout.getByRole('combobox')).toBeEnabled()
    await expect(layout.getByRole('combobox')).toHaveText('None')
    const field = layout.getByRole('textbox', { name: 'Field' })
    const saveLayout = layout.getByRole('button', { name: 'Save the layout' })
    const inflight = new Set<Request>()
    const sent = (request: Request) => void inflight.add(request)
    const ended = (request: Request) => void inflight.delete(request)
    owner.on('request', sent)
    owner.on('requestfinished', ended)
    owner.on('requestfailed', ended)
    await field.fill('kind')
    await owner.route('**/v1/ops/describe_site', (route) =>
      route.fulfill({
        status: 409,
        json: { code: 'conflict', message: 'The site is busy.', fix: 'Read it again.' },
      }),
    )
    const unread = owner.getByText('The site is busy.', { exact: false })
    await expect(async () => {
      await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
      await expect(unread).toBeVisible({ timeout: 1_000 })
    }).toPass({ timeout: 30_000 })
    await expect.poll(() => inflight.size).toBe(0)
    await expect(field).toHaveValue('kind')
    await expect(saveLayout).toBeDisabled()
    await expect(owner.getByRole('button', { name: 'Save to ChangeSet' })).toBeDisabled()
    owner.off('request', sent)
    owner.off('requestfinished', ended)
    owner.off('requestfailed', ended)
    await owner.unroute('**/v1/ops/describe_site')
    await owner.getByRole('main').getByRole('button', { name: 'Try again' }).click()
    await expect(unread).toHaveCount(0)
    await expect(field).toHaveValue('kind')
    await expect(saveLayout).toBeEnabled()
    await expect(owner.getByRole('button', { name: 'Save to ChangeSet' })).toBeEnabled()

    const layouts = async (title: string, field: string) => {
      const made = await agent.call('create_changeset', { title })
      const changeset = String(Reflect.get(Object(made.output['changeset']), 'id'))
      const set = { changeset, collection: 'reports', revision: 0, default: null, field }
      expect((await agent.call('set_layout', set)).output['outcome']).toBe('recorded')
      return changeset
    }
    const closed = await layouts('Closed elsewhere', 'title')
    await owner.goto(`/admin/settings/site/recipes?changeset=${closed}`)
    const reports = owner.getByRole('group', { name: 'The layout of reports' })
    await expect(reports.getByRole('textbox')).toHaveValue('title')
    const picker = owner.getByRole('combobox', { name: 'ChangeSet' })
    await picker.click()
    await owner.getByRole('option', { name: 'A new ChangeSet' }).click()
    await expect(picker).toHaveText('A new ChangeSet')
    await agent.call('abandon_changeset', { id: closed })
    await picker.click()
    await owner.getByRole('option', { name: 'Closed elsewhere' }).click()
    const unreadLayouts = owner.getByRole('region', { name: 'Layouts', exact: true })
    await expect(
      unreadLayouts.getByText('The layouts of the ChangeSet were not read').first(),
    ).toBeVisible()
    await expect(
      unreadLayouts
        .getByRole('group', { name: 'The layout of blog' })
        .getByRole('button', { name: 'Save the layout' }),
    ).toBeDisabled()
    const retried = owner.waitForRequest(
      (request) =>
        request.url().endsWith('/v1/ops/get_changeset') && request.postDataJSON().id === closed,
    )
    await unreadLayouts.getByRole('button', { name: 'Try again' }).click()
    await retried
    await expect(reports.getByRole('button', { name: 'Save the layout' })).toBeDisabled()
    const behind = await layouts('A layout that waits', 'description')
    const ahead = await layouts('A layout that goes first', 'title')
    await owner.goto(`/admin/changesets?id=${ahead}`)
    await approvedAndLive()
    await owner.goto(`/admin/settings/site/recipes?changeset=${behind}`)
    const ours = owner.getByRole('group', { name: 'The layout of reports' })
    const moved = ours.getByText('The site published another layout since')
    await expect(moved).toBeVisible()
    await expect(ours).toContainText('Default recipe: none. Field: title.')
    await expect(ours.getByRole('textbox')).toHaveValue('description')
    const over = owner.waitForResponse((answer) => answer.url().endsWith('/v1/ops/set_layout'))
    const reread = owner.waitForResponse('**/v1/ops/get_changeset')
    await ours.getByRole('button', { name: 'Save the layout' }).click()
    expect(await (await over).json()).toMatchObject({ outcome: 'recorded' })
    await reread
    await expect(moved).toHaveCount(0)
    await expect(ours.getByRole('textbox')).toHaveValue('description')
    const held = await agent.call('get_changeset', { id: behind })
    expect(held.output['layouts']).toMatchObject([{ name: 'reports', stale: false }])
    let saved = false
    let lastRead = Date.now()
    const saving = (request: Request) => {
      if (request.url().endsWith('/v1/ops/set_layout')) saved = true
      if (request.url().endsWith('/v1/ops/get_changeset')) lastRead = Date.now()
    }
    owner.on('request', saving)
    await owner.route('**/v1/ops/get_changeset', (route) =>
      saved ? route.abort() : route.fallback(),
    )
    await expect(async () => {
      if (!saved) await ours.getByRole('button', { name: 'Save the layout' }).click()
      await expect(
        owner.getByText('The layouts of the ChangeSet were not read').first(),
      ).toBeVisible({
        timeout: 2_000,
      })
    }).toPass({ timeout: 30_000 })
    await expect(owner.locator('[inert]')).toHaveCount(0)
    await expect.poll(() => Date.now() - lastRead).toBeGreaterThan(500)
    owner.off('request', saving)
    await expect(ours.getByRole('button', { name: 'Save the layout' })).toBeDisabled()
    await expect(ours.getByRole('textbox')).toBeDisabled()
    await owner.unroute('**/v1/ops/get_changeset')
    const layoutsRead = owner.getByRole('region', { name: 'Layouts', exact: true })
    await layoutsRead.getByRole('button', { name: 'Try again' }).click()
    await expect(layoutsRead.getByText('The layouts of the ChangeSet were not read')).toHaveCount(0)
    await expect(ours.getByRole('textbox')).toBeEnabled()
    await ours.getByRole('textbox').fill('title')
    await expect(ours.getByRole('button', { name: 'Save the layout' })).toBeEnabled()
    await agent.call('abandon_changeset', { id: behind })
  } finally {
    await agent.call('abandon_changeset', { id })
    await agent.close()
  }

  await owner.goto('/admin/settings/site')
  const guide = owner.getByRole('textbox', { name: 'Style guide of the site' })
  const guideNow = 'Spanish for Latin America, with tú, and plain international English.'
  await expect(guide).toHaveValue(guideNow)
  await guide.fill('Words the owner has not saved yet.')
  const hashed = owner.getByRole('radio', { name: 'Keep a keyed hash' })
  await expect(hashed).not.toBeChecked()
  await hashed.click()
  const read = owner.waitForResponse((answer) => answer.url().endsWith('/v1/ops/get_structure'))
  await owner.getByRole('button', { name: 'Save the activity log settings' }).click()
  expect(await (await read).text()).toContain('"hashed"')
  await expect(guide).toHaveValue('Words the owner has not saved yet.')
  await owner.reload()
  await expect(guide).toHaveValue(guideNow)
  await expect(hashed).toBeChecked()

  await owner.goto('/admin/settings/site/webhooks')
  const hooks = () => owner.getByRole('button', { name: /^Remove the webhook .+-hook$/ })
  await expect(owner.getByRole('textbox', { name: 'Name', exact: true }).last()).toBeVisible()
  for (const name of ['first-hook', 'second-hook']) {
    await owner.getByRole('textbox', { name: 'Name', exact: true }).last().fill(name)
    await owner.getByLabel('URL', { exact: true }).fill(`https://hooks.invalid/${name}`)
    await owner.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(
      owner.getByText(`The secret of ${name}: give it to the receiver now`),
    ).toBeVisible()
  }
  let release = () => {}
  const late = new Promise<void>((resolve) => {
    release = resolve
  })
  await owner.route('**/v1/ops/get_structure', async (route) => {
    await late
    await route.continue()
  })
  const written = owner.waitForResponse((answer) => answer.url().endsWith('/v1/ops/update_site'))
  await owner.getByRole('button', { name: 'Remove the webhook first-hook' }).click()
  expect(await (await written).json()).toMatchObject({ outcome: 'updated' })
  const second = owner.getByRole('button', { name: 'Remove the webhook second-hook' })
  await expect(second).toBeDisabled()
  release()
  await second.click()
  await expect(hooks()).toHaveCount(0)
  await owner.unroute('**/v1/ops/get_structure')
  await owner.reload()
  await expect(owner.getByRole('textbox', { name: 'Name', exact: true }).last()).toBeVisible()
  await expect(hooks()).toHaveCount(0)
})

test('the owner defines a block type in a ChangeSet, then proposes the migration of the entry a change breaks, whose block keeps its id', async () => {
  const definition = (props: Record<string, unknown>) =>
    JSON.stringify({
      props: { type: 'object', properties: props, additionalProperties: false },
      slots: { default: { markdown: true } },
      allowedIn: { collections: ['blog'], topLevel: true },
    })
  const putLive = async (id: string, change: string, becomes: RegExp, was: RegExp | null) => {
    await owner.goto(`/admin/changesets?id=${id}`)
    const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
    const definitions = changeset.getByRole('region', { name: 'Block types, recipes and layouts' })
    await expect(definitions.getByRole('listitem')).toHaveCount(1)
    await expect(
      changeset
        .locator('section[aria-label]')
        .evaluateAll((sections) => sections.map((one) => one.getAttribute('aria-label'))),
    ).resolves.toEqual([
      'Review',
      'Evidence',
      'Block types, recipes and layouts',
      'What it changes',
      'What you may do',
    ])
    await expect(definitions.getByRole('listitem')).toContainText(change)
    await definitions.getByText('What it holds').click()
    const figures = definitions.getByRole('figure')
    await expect(figures.filter({ hasText: 'What it becomes' })).toContainText(becomes)
    if (was === null) await expect(figures).toHaveCount(1)
    else await expect(figures.filter({ hasText: 'What the site has now' })).toContainText(was)
    await expectAccessible(owner)
    await approvedAndLive()
  }
  const changesetOf = () => new URL(owner.url()).searchParams.get('changeset') ?? ''

  await owner.goto('/admin/settings/site/blocks')
  await expect(owner.getByRole('heading', { name: 'Block types', level: 1 })).toBeVisible()
  await expect(
    owner.getByText('The site has no block type yet: name one to create it.'),
  ).toBeVisible()
  await owner.getByRole('textbox', { name: 'Name of a new block type' }).fill('offer')
  await owner.getByRole('button', { name: 'New block type' }).click()
  const editor = owner.getByRole('region', { name: 'The block type offer' })
  await editor
    .getByRole('textbox', { name: 'Definition' })
    .fill(definition({ plan: { type: 'string' } }))
  await expectAccessible(owner)
  await shot(owner, 'block-types')
  await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
  await expect(
    owner.getByText('Saved to the ChangeSet. It goes live with it.').first(),
  ).toBeVisible()
  await expect(owner).toHaveURL(/changeset=chs_/)
  await putLive(changesetOf(), 'The block type offer: new, at revision 1', /"plan"/, null)

  await owner.goto('/admin/entries/new')
  await owner.getByRole('combobox', { name: 'Locale' }).click()
  await owner.getByRole('option', { name: 'en' }).click()
  await owner.getByLabel('Title').fill('Offers')
  await owner.getByLabel('Slug').fill('offers')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await writeMarkdown(owner, `${post('Offers', 'offers')}\n::offer{plan="pro"}\nFor teams.\n::\n`)
  await saveNow(owner)
  await owner.getByRole('button', { name: 'Publish', exact: true }).click()
  await owner
    .getByRole('dialog', { name: 'Publish with these warnings?' })
    .getByRole('button', { name: 'Publish anyway' })
    .click()
  await expect(owner.getByText('Published', { exact: true }).first()).toBeVisible()

  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('blocks agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  const published = async () => {
    const read = await agent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'offers',
      published: true,
      formats: ['markdown'],
      blocks: true,
    })
    const blocks: unknown = read.output['blocks']
    return {
      markdown: String(Reflect.get(Object(read.output['entry']), 'markdown')),
      ids: Array.isArray(blocks) ? blocks.map((block) => Reflect.get(Object(block), 'id')) : [],
    }
  }
  const revise = async (changeset: string, props: Record<string, unknown>) => {
    const read = await agent.call('get_block_type', { name: 'offer', changeset })
    const revision = Number(Reflect.get(Object(read.output['blockType']), 'revision'))
    const set = await agent.call('set_block_type', {
      ...JSON.parse(definition(props)),
      changeset,
      name: 'offer',
      revision,
    })
    expect(set.output['outcome']).toBe('recorded')
  }
  const refreshed = (done: () => Promise<void>) =>
    expect(async () => {
      await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
      await done()
    }).toPass({ timeout: 30_000 })
  try {
    const before = await published()
    expect(before.ids).toEqual([expect.stringMatching(/^blk_/)])

    await owner.goto('/admin/settings/site/blocks?block=offer')
    const source = editor.getByRole('textbox', { name: 'Definition' })
    await expect(source).toHaveValue(/"plan"/)
    await owner.route('**/v1/ops/delete_block_type', async (route) => {
      const response = await route.fetch()
      const body = Object(await response.json())
      const affected = { ...Object(Reflect.get(body, 'affected')), more: true }
      return route.fulfill({ response, json: { ...body, affected } })
    })
    await editor.getByRole('button', { name: 'Delete in the ChangeSet' }).click()
    await expect(owner).toHaveURL(/changeset=chs_/)
    const refused = editor.getByText(
      'Entries hold its blocks: migrate them first, or change it less.',
    )
    await expect(editor.getByRole('button', { name: 'Save to ChangeSet' })).toBeEnabled()
    await expect(refused).toBeVisible()
    const listed = editor.getByText('Only the first 100 uses are listed.')
    await expect(listed).toBeVisible()
    await expect(editor.getByRole('listitem')).toHaveText([/^blog · ent_/])
    await owner.unroute('**/v1/ops/delete_block_type')
    await editor.getByRole('button', { name: 'Delete in the ChangeSet' }).click()
    await expect(listed).toHaveCount(0)
    await expect(refused).toBeVisible()
    await source.fill(definition({ plan: { type: 'string' }, note: { type: 'string' } }))
    await expect(refused).toHaveCount(0)
    await agent.call('abandon_changeset', { id: changesetOf() })

    await owner.goto('/admin/settings/site/blocks?block=offer')
    await expect(editor.getByRole('textbox', { name: 'Definition' })).toHaveValue(/"plan"/)
    await editor
      .getByRole('textbox', { name: 'Definition' })
      .fill(definition({ tier: { type: 'string' } }))
    await editor.getByRole('button', { name: 'Save to ChangeSet' }).click()
    await expect(
      owner.getByText('Saved to the ChangeSet. It goes live with it.').first(),
    ).toBeVisible()
    await expect(owner).toHaveURL(/changeset=chs_/)
    const breaks = owner.getByRole('region', { name: 'What the change breaks' })
    await expect(breaks.getByRole('listitem')).toHaveText([/^blog · ent_/])
    const proposal = changesetOf()
    const plan = breaks.getByRole('textbox', { name: 'Migration' })
    await plan.fill('{ "rename": { "plan": "tier" } }')
    await revise(proposal, { tier: { type: 'string' }, note: { type: 'string' } })
    await refreshed(() =>
      expect(plan).toHaveValue('{ "rename": {}, "defaults": {}, "drop": [] }', { timeout: 1_000 }),
    )
    await expect(breaks.getByRole('listitem')).toHaveText([/^blog · ent_/])
    const picker = owner.getByRole('combobox', { name: 'ChangeSet' })
    await picker.click()
    await owner.getByRole('option', { name: 'A new ChangeSet' }).click()
    await expect(editor.getByRole('textbox', { name: 'Definition' })).toHaveValue(/"plan"/)
    await expect(breaks).toHaveCount(0)
    await revise(proposal, { plan: { type: 'string' }, tier: { type: 'string' } })
    await picker.click()
    await owner.getByRole('option', { name: 'The block type offer' }).click()
    await expect(editor.getByRole('textbox', { name: 'Definition' })).toHaveValue(/"tier"/)
    await expect(editor.getByRole('button', { name: 'Save to ChangeSet' })).toBeEnabled()
    await expect(breaks.getByRole('listitem')).toHaveCount(0)
    await expect(breaks.getByRole('button', { name: 'Propose the migration' })).toBeDisabled()
    await revise(proposal, { tier: { type: 'string' } })
    await refreshed(() =>
      expect(breaks.getByRole('listitem')).toHaveText([/^blog · ent_/], { timeout: 1_000 }),
    )
    await plan.fill('{ "rename": { "plan": "tier" } }')
    await expectAccessible(owner)
    await shot(owner, 'block-types-migration')
    const propose = breaks.getByRole('button', { name: 'Propose the migration' })
    const migrations: string[] = []
    const sent = (request: Request) => {
      if (request.url().endsWith('/v1/ops/migrate_blocks')) migrations.push(request.url())
    }
    owner.on('request', sent)
    await expect(propose).toBeEnabled()
    await owner.route('**/v1/ops/get_changeset', (route) =>
      route.fulfill({
        status: 409,
        json: { code: 'conflict', message: 'The ChangeSet is busy.', fix: 'Read it again.' },
      }),
    )
    await expect(async () => {
      await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
      await expect(editor.getByText('The ChangeSet is busy.', { exact: false })).toBeVisible({
        timeout: 1_000,
      })
    }).toPass({ timeout: 30_000 })
    await expect(propose).toBeDisabled()
    await propose.dispatchEvent('click')
    await owner.unroute('**/v1/ops/get_changeset')
    await editor.getByRole('button', { name: 'Try again' }).click()
    await expect(propose).toBeEnabled()

    let release = () => {}
    const late = new Promise<void>((resolve) => {
      release = resolve
    })
    await owner.route('**/v1/ops/get_block_type', async (route) => {
      await late
      await route.continue()
    })
    const pending = owner.waitForRequest('**/v1/ops/get_block_type')
    await owner.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    await pending
    await expect(propose).toBeDisabled()
    await propose.dispatchEvent('click')
    release()
    await owner.unrouteAll({ behavior: 'wait' })
    await expect(propose).toBeEnabled()

    await owner.route('**/v1/ops/get_changeset', async (route) => {
      const response = await route.fetch()
      const body: unknown = await response.json()
      const blocks: unknown = Reflect.get(Object(body), 'blocks')
      for (const change of Array.isArray(blocks) ? blocks : []) {
        Reflect.set(Object(change), 'stale', true)
      }
      return route.fulfill({ response, json: body })
    })
    const moved = editor.getByText(/^The site changed it since this ChangeSet did/)
    await refreshed(() => expect(moved).toBeVisible({ timeout: 1_000 }))
    await expect(breaks.getByRole('listitem')).toHaveText([/^blog · ent_/])
    await expect(propose).toBeDisabled()
    await propose.dispatchEvent('click')
    await owner.unroute('**/v1/ops/get_changeset')
    await refreshed(() => expect(moved).toHaveCount(0, { timeout: 1_000 }))
    await expect(propose).toBeEnabled()

    await owner.route('**/v1/admin/me', async (route) => {
      const response = await route.fetch()
      const scopes = ['content:read', 'layouts:manage']
      return route.fulfill({ response, json: { ...Object(await response.json()), scopes } })
    })
    const signed = owner.waitForResponse('**/v1/admin/me')
    await owner.reload()
    await signed
    await expect(editor.getByRole('button', { name: 'Save to ChangeSet' })).toBeEnabled()
    await expect(breaks.getByRole('listitem')).toHaveText([/^blog · ent_/])
    await expect(propose).toBeDisabled()
    await propose.dispatchEvent('click')
    await owner.unroute('**/v1/admin/me')
    await owner.reload()
    await plan.fill('{ "rename": { "plan": "tier" } }')
    await expect(propose).toBeEnabled()
    expect(migrations).toEqual([])
    owner.off('request', sent)
    await propose.click()
    await expect(
      owner
        .getByText('The migration is in the ChangeSet. A person approves it before it goes live.')
        .first(),
    ).toBeVisible()
    expect((await published()).markdown).toContain('::offer{plan="pro"}')

    await putLive(changesetOf(), 'The block type offer: changed, at revision 5', /"tier"/, /"plan"/)
    const after = await published()
    expect(after.markdown).toContain('::offer{tier="pro"}')
    expect(after.ids).toEqual(before.ids)
  } finally {
    await agent.close()
  }
})

test('the owner settles a ChangeSet behind the site part by part, reviews what changed since the approval and puts it live', async () => {
  const words = (about: string, said: string) =>
    post('Behind the site', 'behind-the-site')
      .replace('A post that the end-to-end tests write, short and plain.', about)
      .replace('Plain words, one idea, and nothing that links anywhere.', said)
  const publishAlone = async () => {
    await owner.getByRole('button', { name: 'Publish', exact: true }).click()
    const warned = owner.getByRole('dialog', { name: 'Publish with these warnings?' })
    await expect(warned).toContainText(
      'The es version of the translation group "behind-the-site" does not exist.',
    )
    await warned.getByRole('button', { name: 'Publish anyway' }).click()
    await expect(owner.getByText('Published', { exact: true }).first()).toBeVisible()
  }
  await owner.goto('/admin/entries/new')
  await owner.getByRole('combobox', { name: 'Locale' }).click()
  await owner.getByRole('option', { name: 'en' }).click()
  await owner.getByLabel('Title').fill('Behind the site')
  await owner.getByLabel('Slug').fill('behind-the-site')
  await owner.getByRole('button', { name: 'Create the draft' }).click()
  await expect(owner.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await writeMarkdown(owner, post('Behind the site', 'behind-the-site'))
  await saveNow(owner)
  await publishAlone()

  await owner.goto('/admin/settings/tokens')
  await owner.getByRole('textbox', { name: 'Label', exact: true }).fill('rebase agent')
  await owner.getByRole('button', { name: 'Make a token' }).click()
  const secret = ((await owner.getByText(/^hw_pat_/).textContent()) ?? '').trim()
  const agent = await connectAgent(target().url, secret, { era: '2026' })
  try {
    const opened = await agent.call('create_changeset', { title: 'Behind the site' })
    const id = String(Reflect.get(Object(opened.output['changeset']), 'id'))
    const write = async (about: string, said: string) => {
      const read = await agent.call('get_entry', {
        collection: 'blog',
        locale: 'en',
        slug: 'behind-the-site',
        changeset: id,
      })
      const entry = Object(read.output['entry'])
      const saved = await agent.call('update_draft', {
        id: Reflect.get(entry, 'id'),
        version: Reflect.get(entry, 'version'),
        markdown: words(about, said),
        changeset: id,
      })
      expect(saved.output['outcome']).toBe('saved')
    }
    await write('What the ChangeSet says of it.', 'Words the ChangeSet wrote.')
    const beside = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'beside-the-site',
      markdown: post('Beside the site', 'beside-the-site'),
      changeset: id,
    })
    expect(beside.output['outcome']).toBe('saved')
    const draft = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'gone-from-the-site',
      markdown: post('Gone from the site', 'gone-from-the-site'),
    })
    expect(draft.output['outcome']).toBe('saved')
    const goneId = Reflect.get(Object(draft.output['entry']), 'id')
    const inIt = await agent.call('update_draft', {
      id: goneId,
      version: Reflect.get(Object(draft.output['entry']), 'version'),
      markdown: post('Gone from the site', 'gone-from-the-site').replace(
        'Plain words, one idea, and nothing that links anywhere.',
        'Words the ChangeSet gave it.',
      ),
      changeset: id,
    })
    expect(inIt.output['outcome']).toBe('saved')
    expect((await agent.call('request_review', { changeset: id })).output['outcome']).toBe(
      'pending_review',
    )

    await owner.goto('/admin/changesets')
    await owner.getByRole('link', { name: /Behind the site/ }).click()
    const changeset = owner.getByRole('article', { name: 'The ChangeSet' })
    await changeset.getByRole('button', { name: 'Approve' }).click()
    await expect(changeset.getByText(/Approved by You, .*, at generation \d+\.$/)).toBeVisible()

    const gone = Object(
      (
        await agent.call('get_entry', {
          collection: 'blog',
          locale: 'en',
          slug: 'gone-from-the-site',
        })
      ).output['entry'],
    )
    const deleted = await agent.call('delete_entry', {
      id: Reflect.get(gone, 'id'),
      version: Reflect.get(gone, 'version'),
    })
    expect(deleted.output['outcome']).toBe('trashed')

    await owner.goto('/admin/entries/blog/en/behind-the-site')
    await writeMarkdown(
      owner,
      words('What the site says of it.', 'Words the site published meanwhile.'),
    )
    await saveNow(owner)
    await publishAlone()

    await owner.goto('/admin/changesets')
    await owner.getByRole('link', { name: /Behind the site/ }).click()
    await expect(
      changeset.getByText('It changed after it was approved: ask for a review again.'),
    ).toBeVisible()
    const item = changeset.getByRole('article', { name: 'Behind the site' })
    await expect(item.getByText('The site published or moved it since')).toBeVisible()
    await changeset.getByRole('button', { name: 'Bring it up to date' }).click()
    await expect(
      owner
        .getByText('1 entry differs from the site in the same parts: settle it part by part below.')
        .first(),
    ).toBeVisible()

    const settling = item.getByRole('region', { name: 'Settle Behind the site with the site' })
    await item.getByRole('button', { name: 'Settle it part by part' }).click()
    await item.getByRole('button', { name: 'Stop settling' }).click()
    await expect(settling).toHaveCount(0)
    await item.getByRole('button', { name: 'Settle it part by part' }).click()
    const field = settling.getByRole('group', { name: 'The field description' })
    const unit = settling.getByRole('group', { name: 'The section In short' })
    await expect(field.getByRole('definition')).toHaveText([
      'A post that the end-to-end tests write, short and plain.',
      'What the ChangeSet says of it.',
      'What the site says of it.',
    ])
    await expect(unit.getByText('What the ChangeSet changed')).toBeVisible()
    await expect(unit.getByText('What the site changed')).toBeVisible()
    await expect(unit).toContainText('Words the ChangeSet wrote.')
    await expect(unit).toContainText('Words the site published meanwhile.')
    await expect(settling.getByText('2 parts left to settle.')).toBeVisible()
    await expect(settling.getByRole('button', { name: 'Settle it' })).toBeDisabled()
    await expect(field.getByRole('group', { name: 'What stays' })).toBeVisible()
    await expect(settling.getByRole('textbox', { name: /^Its / })).toHaveCount(0)
    await expectAccessible(owner)

    await settling.getByRole('button', { name: 'Take everything of the site' }).click()
    await expect(field.getByRole('radio', { name: 'Take the site’s' })).toBeChecked()
    await expect(unit.getByRole('radio', { name: 'Take the site’s' })).toBeChecked()
    await settling.getByRole('button', { name: 'Keep everything of the ChangeSet' }).click()
    await expect(field.getByRole('radio', { name: 'Keep the ChangeSet’s' })).toBeChecked()
    await expect(unit.getByRole('radio', { name: 'Keep the ChangeSet’s' })).toBeChecked()
    await expect(settling.getByText('Every part is settled.')).toBeVisible()
    await field.getByRole('radio', { name: 'Write it yourself' }).check()
    const value = field.getByRole('textbox', { name: 'Its value' })
    await expect(value).toHaveValue('What the ChangeSet says of it.')
    await expect(field.getByText('Leave it empty to take the field away.')).toBeVisible()
    await value.fill('')
    await field.getByRole('radio', { name: 'Take the site’s' }).check()
    await unit.getByRole('radio', { name: 'Write it yourself' }).check()
    const markdown = unit.getByRole('textbox', { name: 'Its Markdown' })
    await expect(markdown).toHaveValue('## In short\n\nWords the ChangeSet wrote.\n')
    await expect(
      unit.getByText('Its heading line first. Leave it empty to delete the section.'),
    ).toBeVisible()
    await markdown.fill('## In short\n\nWords of the ChangeSet and of the site.\n')
    await expect(settling.getByText('Every part is settled.')).toBeVisible()

    await write('What the ChangeSet says of it.', 'Words the ChangeSet wrote again.')
    await settling.getByRole('button', { name: 'Settle it' }).click()
    const changed = settling.getByRole('alert').filter({
      hasText: 'The ChangeSet changed while you settled it: read it again and settle what is left.',
    })
    await expect(changed).toBeVisible()
    await expectAccessible(owner)
    await changed.getByRole('button', { name: 'Read it again' }).click()
    await expect(changed).toHaveCount(0)
    await expect(settling.getByText('1 part left to settle.')).toBeVisible()
    await expect(unit).toContainText('Words the ChangeSet wrote again.')
    await expect(field.getByRole('radio', { name: 'Take the site’s' })).toBeChecked()
    await unit.getByRole('radio', { name: 'Write it yourself' }).check()
    await expect(markdown).toHaveValue('## In short\n\nWords the ChangeSet wrote again.\n')
    await markdown.fill('## In short\n\nWords of the ChangeSet and of the site.\n')
    await expect(settling.getByText('Every part is settled.')).toBeVisible()
    await expectAccessible(owner)
    await shot(owner, 'changeset-settle')
    await owner.route('**/v1/ops/get_changeset', (route) => route.abort())
    await settling.getByRole('button', { name: 'Settle it' }).click()
    await expect(owner.getByText('It was not brought up to date').first()).toBeVisible()
    await owner.unroute('**/v1/ops/get_changeset')
    await settling.getByRole('button', { name: 'Settle it' }).click()
    await expect(owner.getByText('Brought up to date with the site').first()).toBeVisible()

    await expect(settling).toHaveCount(0)
    await expect(item.getByText('The site published or moved it since')).toHaveCount(0)
    await expect(item.getByText('Changed since it was approved')).toBeVisible()
    await expect(
      changeset.getByText('Since it was approved: 1 entry changed, 0 added, 1 as approved.'),
    ).toBeVisible()
    await expect(changeset.getByText('1 entry it approved is no longer in it.')).toBeVisible()
    const same = changeset.getByRole('article', { name: 'Beside the site' })
    await expect(same).toHaveCount(0)
    await changeset
      .getByRole('switch', { name: 'Show only what changed since it was approved' })
      .click()
    await expect(same.getByText('As approved')).toBeVisible()
    await item.getByRole('button', { name: 'Show what it changes' }).click()
    await expect(
      item.getByText('On the left what was approved, on the right what it has now.'),
    ).toBeVisible()
    await expect(item).toContainText('Words the ChangeSet wrote.')
    await expectAccessible(owner)
    await shot(owner, 'changeset-since-approval')

    await changeset.getByRole('button', { name: 'Ask for a review' }).click()
    await expect(owner.getByText('Sent for review').first()).toBeVisible()
    await changeset.getByRole('button', { name: 'Approve' }).click()
    await expect(owner.getByText('Approved: it may go live now').first()).toBeVisible()
    await changeset.getByRole('button', { name: 'Put it live now' }).click()
    await expect(owner.getByText('Live: the site has it now').first()).toBeVisible()
    const live = String(
      Reflect.get(
        Object(
          (
            await agent.call('get_entry', {
              collection: 'blog',
              locale: 'en',
              slug: 'behind-the-site',
              published: true,
            })
          ).output['entry'],
        ),
        'markdown',
      ),
    )
    expect(live).toContain('Words of the ChangeSet and of the site.')
    expect(live).toContain('description: What the site says of it.')
  } finally {
    await agent.close()
  }
})

test('a language or an editor that does not load is told, and the page keeps what it holds', async () => {
  await owner.goto('/admin/settings/site')
  const guide = owner.getByRole('textbox', { name: /^Style guide/ })
  await guide.fill('Not saved yet.')
  const gone = /\/admin\/assets\/(es|MarkdownEditor)-[\w-]+\.js$/
  await owner.route(gone, (route) => route.fulfill({ status: 404, body: '' }))
  await owner.getByRole('button', { name: /^Olga/ }).click()
  await owner.getByRole('menuitem', { name: 'Language' }).click()
  await owner.getByRole('menuitemcheckbox', { name: 'Español' }).click()

  const told = owner.getByText('A part of the admin did not load', { exact: true }).first()
  await expect(told).toBeVisible()
  await expect(guide).toHaveValue('Not saved yet.')
  await expect(owner.locator('html')).toHaveAttribute('lang', 'en')

  await owner.evaluate(() => localStorage.setItem('hollware.locale', 'es'))
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible()
  await expect(told).toBeVisible()
  await expect(owner.locator('html')).toHaveAttribute('lang', 'en')
  expect(await owner.evaluate(() => sessionStorage.getItem('hollware.reloadedAt'))).toBeNull()
  await owner.evaluate(() => localStorage.setItem('hollware.locale', 'en'))

  await owner.goto('/admin/entries/blog/en/a-long-post')
  const body = owner.getByRole('textbox', { name: 'Body of the entry' })
  await body.getByText('The last paragraph, changed.').click()
  await owner.keyboard.press('End')
  await owner.keyboard.type(' Unsaved.')
  await expect(owner.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await owner.getByRole('button', { name: 'View Markdown' }).click()
  await expect(told).toBeVisible()
  await expect(body).toContainText('Three. Unsaved.')
  expect(owner.url()).not.toContain('view=markdown')
  await body.getByText('Three. Unsaved.').click()
  await owner.keyboard.press('End')
  for (const _ of ' Unsaved.') await owner.keyboard.press('Backspace')
  await expect(owner.getByRole('status').filter({ hasText: /^\s*Saved\s*$/ })).toBeVisible()
  await owner.unroute(gone)
})

test('the admin loads again once when neither of its languages is there, as after a new deployment', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible()
  await owner.evaluate(() => sessionStorage.removeItem('hollware.reloadedAt'))
  const refused: string[] = []
  const catalogs = /\/admin\/assets\/(en|es)-[\w-]+\.js$/
  await owner.route(catalogs, async (route) => {
    const response = await route.fetch()
    const catalog = (await response.text()).includes('filesGone')
    if (!catalog || refused.length >= 2) return route.fulfill({ response })
    refused.push(new URL(route.request().url()).pathname.split('/').at(-1)?.slice(0, 2) ?? '')
    return route.fulfill({ status: 404, body: '' })
  })

  await owner.goto('/admin/settings/site', { waitUntil: 'commit' }).catch(() => undefined)

  await expect(owner.getByRole('heading', { level: 1 })).toBeVisible()
  expect(refused.toSorted()).toEqual(['en', 'es'])
  expect(await owner.evaluate(() => sessionStorage.getItem('hollware.reloadedAt'))).not.toBeNull()

  refused.length = 0
  await owner.evaluate(() => sessionStorage.setItem('hollware.reloadedAt', '1'))
  await owner.route(catalogs, async (route) => {
    const response = await route.fetch()
    if (!(await response.text()).includes('filesGone')) return route.fulfill({ response })
    refused.push('again')
    return route.fulfill({ status: 404, body: '' })
  })
  await owner.goto('/admin/settings/site')
  const alert = owner.getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(alert).toHaveText('The admin did not load. Reload the page in a moment.')
  expect(refused).toEqual(['again', 'again'])
  await owner.unroute(catalogs)
  await owner.evaluate(() => sessionStorage.removeItem('hollware.reloadedAt'))
})

test('a page that fails to load after the owner turned back does not take what they write', async () => {
  const reviews = /\/admin\/assets\/Reviews-[\w-]+\.js$/
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  await owner.route(reviews, async (route) => {
    asked.resolve()
    await answer.promise
    await route.fulfill({ status: 404, body: '' })
  })
  await owner.goto('/admin/settings/site')
  const guide = owner.getByRole('textbox', { name: /^Style guide/ })
  await expect(guide).toBeVisible()
  await owner.keyboard.press('g')
  await owner.keyboard.press('r')
  await asked.promise
  await owner.keyboard.press('g')
  await owner.keyboard.press('s')
  await guide.fill('Not saved yet.')
  answer.resolve()

  await expect(
    owner.getByText('A part of the admin did not load', { exact: true }).first(),
  ).toBeVisible()
  await expect(guide).toHaveValue('Not saved yet.')
  await owner.unroute(reviews)
})

test('the owner switches the admin to Spanish from the person menu, and it stays Spanish', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible()
  await owner.getByRole('button', { name: /^Olga/ }).click()
  await owner.getByRole('menuitem', { name: 'Language' }).click()
  await owner.getByRole('menuitemcheckbox', { name: 'Español' }).click()

  await expect(owner.getByRole('heading', { name: 'Inicio', level: 1 })).toBeVisible()
  await expect(owner.locator('html')).toHaveAttribute('lang', 'es')
  await expect(owner.getByRole('link', { name: 'Entradas', exact: true })).toBeVisible()
  await expect(owner.getByRole('link', { name: 'Revisiones', exact: true })).toBeVisible()
  await expect(owner.getByRole('heading', { name: 'Lo más leído, últimos 30 días' })).toBeVisible()
  await expectAccessible(owner)

  await owner.reload()
  await expect(owner.getByRole('heading', { name: 'Inicio', level: 1 })).toBeVisible()
  await expect(owner.locator('html')).toHaveAttribute('lang', 'es')
  await owner.goto('/admin/entries')
  await expect(owner.getByRole('heading', { name: 'Entradas', level: 1 })).toBeVisible()
  await expect(
    owner.getByRole('textbox', { name: 'Filtrar por título, slug o etiqueta' }),
  ).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hola mundo, otra vez/ })).toContainText(
    'programada',
  )
  await expectAccessible(owner)
  await shot(owner, 'entries-es')
})

test('the owner publishes and unpublishes several entries at once, from the table', async () => {
  await owner.goto('/admin/entries')
  await owner.getByRole('checkbox', { name: 'Seleccionar Hello world' }).click()
  await owner.getByRole('checkbox', { name: 'Seleccionar Hola mundo, otra vez' }).click()
  const bar = owner.getByRole('toolbar', { name: 'Acciones sobre las filas seleccionadas' })
  await expect(bar).toContainText('2 seleccionadas')
  await expectAccessible(owner)

  await bar.getByRole('button', { name: 'Publicar 2' }).click()
  await expect(owner.getByText('2 publicadas', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toContainText('publicada')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toContainText('publicada')
  await shot(owner, 'bulk-es')

  await bar.getByRole('button', { name: 'Despublicar 2' }).click()
  await expectAccessible(owner)
  await owner.getByRole('dialog').getByRole('button', { name: 'Despublicar 2' }).click()
  await expect(owner.getByText('2 despublicadas', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toContainText('borrador')
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toContainText('borrador')
})

test('a page loaded before a deploy loads the new version when a file of its own is gone', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Inicio', level: 1 })).toBeVisible()
  const file = /\/admin\/assets\/Tokens-[\w-]+\.js$/
  let asked = 0
  await owner.route(file, async (route) => {
    asked++
    if (asked === 1) await route.fulfill({ status: 404, body: '' })
    else await route.continue()
  })

  await owner.getByRole('link', { name: 'Configuración', exact: true }).click()
  await owner.getByRole('link', { name: 'Tokens', exact: true }).click()
  await expect(owner.getByRole('heading', { name: 'Tokens', level: 1 })).toBeVisible()
  expect(asked).toBe(2)
  await owner.unroute(file)
})

test('the owner moves a draft to the trash from the editor, finds it there and restores it', async () => {
  await owner.goto('/admin/entries/blog/en/hello-world')
  await expect(owner.getByRole('heading', { name: 'Hello world', level: 1 })).toBeVisible()
  await entryAction(owner, 'Mover a la papelera')
  await expect(owner.getByRole('dialog')).toContainText('¿Mover este borrador a la papelera?')
  await expectAccessible(owner)
  await owner.getByRole('dialog').getByRole('button', { name: 'Mover a la papelera' }).click()

  await expect(owner.getByText('Movida a la papelera', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('heading', { name: 'Entradas', level: 1 })).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toHaveCount(0)

  await owner.getByRole('tab', { name: 'Papelera' }).click()
  const trashed = owner.getByRole('listitem', { name: /^Hello world/ })
  await expect(trashed).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toHaveCount(0)
  await expectAccessible(owner)
  await shot(owner, 'trash-es')

  await trashed.getByRole('button', { name: 'Restaurar Hello world' }).click()
  await expect(owner.getByText('1 restaurada', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toHaveCount(0)
  await owner.getByRole('tab', { name: 'Todas' }).click()
  await expect(owner.getByRole('listitem', { name: /^Hello world/ })).toContainText('borrador')

  await owner.getByRole('checkbox', { name: 'Seleccionar Hello world' }).click()
  await owner.getByRole('checkbox', { name: 'Seleccionar Hola mundo, otra vez' }).click()
  const bar = owner.getByRole('toolbar', { name: 'Acciones sobre las filas seleccionadas' })
  await bar.getByRole('button', { name: 'Mover 2 a la papelera' }).click()
  await expect(owner.getByRole('dialog')).toContainText('¿Mover 2 borradores a la papelera?')
  await owner.getByRole('dialog').getByRole('button', { name: 'Mover 2 a la papelera' }).click()
  await expect(owner.getByText('2 movidas a la papelera', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toHaveCount(0)

  await owner.getByRole('tab', { name: 'Papelera' }).click()
  await owner.getByRole('checkbox', { name: 'Seleccionar Hello world' }).click()
  await owner.getByRole('checkbox', { name: 'Seleccionar Hola mundo, otra vez' }).click()
  await bar.getByRole('button', { name: 'Restaurar 2' }).click()
  await expect(owner.getByText('2 restauradas', { exact: true }).first()).toBeVisible()
  await expect(owner.getByRole('listitem', { name: /^Hola mundo/ })).toHaveCount(0)
})

test('the bar of every page names the site it is of, with the menu to switch to another, and the Hollware installed', async () => {
  await owner.goto('/admin/settings/collections')
  const site = owner.getByRole('button', { name: 'Sitio playground: cambiar a otro' })
  await expect(site).toBeVisible()
  await expectAccessible(owner)
  await site.click()
  await expect(owner.getByRole('menuitemcheckbox', { name: /playground/ })).toBeChecked()
  await owner.keyboard.press('Escape')
  await expect(owner.getByTestId('release-installed')).toHaveText(`Hollware ${manifest.version}`)
})

test('signing in goes back to a page of this Hollware, and never to another host', async () => {
  await owner.goto('/signin?return_to=%2Fadmin%2Fsettings%2Ftokens')
  await owner.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(owner).toHaveURL(/\/admin\/settings\/tokens$/)
  await expect(owner.getByRole('heading', { name: 'Tokens', level: 1 })).toBeVisible()

  await owner.goto('/signin?return_to=%2F%5Cevil.example')
  await owner.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(owner).toHaveURL(new RegExp(`^${target().url}/admin/$`))
  await expect(owner.getByRole('heading', { name: 'Inicio', level: 1 })).toBeVisible()
})

test('the owner changes the URL of a published entry, and the site keeps the old one as a redirect', async () => {
  await owner.goto('/admin/entries/blog/es/hola-mundo')
  await expect(owner.getByRole('heading', { name: /^Hola mundo/, level: 1 })).toBeVisible()
  const change = owner.getByRole('button', { name: /^(Change URL|Cambiar URL)$/ })
  await change.click()
  await owner.getByRole('dialog').getByRole('textbox').fill('hola-de-nuevo')
  await expectAccessible(owner)
  await owner
    .getByRole('dialog')
    .getByRole('button', { name: /^(Change URL|Cambiar URL)$/ })
    .click()
  await expect(owner).toHaveURL(/\/admin\/entries\/blog\/es\/hola-de-nuevo$/)

  await owner.goto('/admin/settings/site/redirects')
  await expect(owner.getByText(/hola-mundo/).first()).toBeVisible()
  await expect(owner.getByText(/hola-de-nuevo/).first()).toBeVisible()

  await owner.goto('/admin/entries/blog/es/hola-de-nuevo')
  await owner.getByRole('button', { name: /^(Change URL|Cambiar URL)$/ }).click()
  await owner.getByRole('dialog').getByRole('textbox').fill('hola-mundo')
  await owner
    .getByRole('dialog')
    .getByRole('button', { name: /^(Change URL|Cambiar URL)$/ })
    .click()
  await expect(owner).toHaveURL(/\/admin\/entries\/blog\/es\/hola-mundo$/)
})

test('the owner sets the narrower copies the images of the site get, in Images', async () => {
  await owner.goto('/admin/settings/site/images')
  const widths = owner.getByRole('textbox', { name: /^(Narrower copies|Copias más angostas)/ })
  await expect(widths).toHaveValue('640, 1280')
  await widths.fill('1600 480')
  await owner
    .getByRole('button', {
      name: /^(Save the image settings|Guardar la configuración de imágenes)$/,
    })
    .click()
  await expect(owner.getByText(/^(Saved|Guardado)/).first()).toBeVisible()
  await owner.reload()
  await expect(widths).toHaveValue('480, 1600')
  const originals = owner.getByRole('switch', {
    name: /^(Keep the original of each image|Guardar el original de cada imagen)$/,
  })
  await expect(originals).toBeChecked()
  const largest = owner.getByRole('spinbutton', {
    name: /^(Largest video or PDF, in megabytes|Video o PDF más grande, en megabytes)/,
  })
  await expect(largest).toHaveValue('100')
  await largest.fill('250')
  await owner
    .getByRole('button', {
      name: /^(Save the image settings|Guardar la configuración de imágenes)$/,
    })
    .click()
  await expect(owner.getByText(/^(Saved|Guardado)/).first()).toBeVisible()
  await owner.reload()
  await expect(largest).toHaveValue('250')
  await largest.fill('100')
  await widths.fill('640, 1280')
  await owner
    .getByRole('button', {
      name: /^(Save the image settings|Guardar la configuración de imágenes)$/,
    })
    .click()
  await expect(owner.locator('[inert]')).toHaveCount(0)
  await expectAccessible(owner)
})

test('the owner finds the daily backups of the site in Backups, keeps them a week, then turns them off', async () => {
  await owner.goto('/admin/settings/site/backups')
  await expect(owner.getByRole('heading', { name: /^(Backups|Respaldos)$/ })).toBeVisible()
  await expect(
    owner.getByText(/^(No backup yet: the first comes after 03:00 UTC\.|Todavía no hay respaldos)/),
  ).toBeVisible()
  const days = owner.getByRole('spinbutton', {
    name: /^(Days each backup is kept|Días que se guarda)/,
  })
  await expect(days).toHaveValue('30')
  await days.fill('7')
  const save = owner.getByRole('button', {
    name: /^(Save the backup settings|Guardar la configuración de respaldos)$/,
  })
  await save.click()
  await expect(owner.getByText(/^(Saved|Guardado)/).first()).toBeVisible()
  await owner.reload()
  await expect(days).toHaveValue('7')
  await owner
    .getByRole('switch', { name: /^(Back this site up each day|Respaldar este sitio)/ })
    .click()
  await expect(days).toBeHidden()
  await save.click()
  await owner.reload()
  await expect(
    owner.getByRole('switch', { name: /^(Back this site up each day|Respaldar este sitio)/ }),
  ).not.toBeChecked()
  await expectAccessible(owner)
})

test('the owner lets a domain in with no invitation, in Sign-in, then turns it off', async () => {
  await owner.goto('/admin/settings/site/signin')
  await expect(owner.getByRole('heading', { name: /^(Sign-in|Inicio de sesión)$/ })).toBeVisible()
  const allow = owner.getByRole('switch', { name: /^(Let people|Dejar entrar)/ })
  const save = owner.getByRole('button', { name: /^(Save who comes in|Guardar quién entra)$/ })
  await allow.click()
  await save.click()
  await expect(owner.getByText(/^(List a domain|Indica un dominio)/)).toBeVisible()
  await owner.getByRole('textbox', { name: /^(Domains|Dominios)$/ }).fill('@Example.com')
  await save.click()
  await expect(owner.getByText(/^(Saved|Guardado)/).first()).toBeVisible()
  await owner.reload()
  await expect(owner.getByRole('textbox', { name: /^(Domains|Dominios)$/ })).toHaveValue(
    'example.com',
  )
  await expectAccessible(owner)
  await allow.click()
  await save.click()
  await owner.reload()
  await expect(allow).not.toBeChecked()
})

test('the owner makes a lasting token for an agent member, with a date it ends, from Agents', async () => {
  await owner.goto('/admin/settings/site/agents')
  await owner
    .getByRole('textbox', { name: /^(Name of the member|Nombre del miembro)$/ })
    .fill('executor')
  await owner
    .getByRole('button', { name: /^(Make an agent member|Crear un miembro agente)$/ })
    .click()
  await owner
    .getByRole('link', { name: /^(Make a token for|Crear un token para) executor$/ })
    .click()
  await expect(owner).toHaveURL(/\/admin\/settings\/tokens\?member=usr_/)
  await expect(owner.getByRole('checkbox', { name: 'content:publish' })).toHaveCount(0)
  await expect(
    owner.getByRole('checkbox', { name: /^(Read token|Token de lectura)$/ }),
  ).toHaveCount(0)
  await owner.getByRole('textbox', { name: /^(Label|Etiqueta)$/ }).fill('executor gateway')
  await owner.getByLabel(/^(Expires on|Vence el)$/).fill('2099-06-30')
  await owner.getByRole('button', { name: /^(Make a token|Crear un token)$/ }).click()
  await expect(owner.getByText(/^hw_pat_/)).toBeVisible()
  const row = owner.getByRole('row').filter({ hasText: 'executor gateway' })
  await expect(row).toContainText(/executor\s*(agent|agente)/)
  await expect(row).toContainText('content:read content:write')
  await expectAccessible(owner)
})

test('the conflict of a subscription the owner leaves goes with it', async () => {
  await owner.goto('/admin/settings/site/agents')
  await owner.route('**/v1/ops/update_site', (route) =>
    route.fulfill({ json: { outcome: 'conflict' } }),
  )
  const conflict = owner.getByText('Alguien cambió la estructura desde que la abriste')
  const start = owner.getByRole('button', { name: 'Nueva suscripción' })
  const form = owner.locator('form').filter({ hasText: 'Nueva suscripción' })
  const name = form.getByRole('textbox', { name: 'Nombre', exact: true })
  await start.click()
  await name.fill('primera')
  await form.getByRole('textbox', { name: 'URL' }).fill('https://agents.example.com/events')
  await form.getByRole('button', { name: 'Guardar la suscripción' }).click()
  await expect(conflict).toBeVisible()
  await expect(name).toHaveValue('primera')

  await form.getByRole('button', { name: 'Cancelar' }).click()
  await start.click()
  await name.fill('segunda')

  await expect(conflict).toHaveCount(0)
  await form.getByRole('button', { name: 'Cancelar' }).click()

  const required = owner.getByRole('switch', {
    name: 'Las aprobaciones esperan a los agentes necesarios',
  })
  await expect(required).not.toBeChecked()
  await required.click()
  await expect(conflict).toBeVisible()
  await expect(required).not.toBeChecked()
  await owner.unroute('**/v1/ops/update_site')
})

test('the owner sees their passkey and the admin in Tu cuenta, then signs out', async () => {
  await owner.goto('/admin/')
  await expect(owner.getByRole('heading', { name: 'Inicio', level: 1 })).toBeVisible()
  await owner.getByRole('button', { name: /^Olga/ }).click()
  await owner.getByRole('menuitem', { name: 'Tu cuenta' }).click()

  await expect(owner.getByRole('heading', { name: 'Tu cuenta', level: 1 })).toBeVisible()
  const passkeys = owner.getByRole('region', { name: 'Llaves de acceso' })
  await expect(passkeys.getByRole('button', { name: 'Quitar Passkey' })).toBeDisabled()
  await expect(
    passkeys.getByText('Tu última llave de acceso: agrega otra antes de quitarla.'),
  ).toBeVisible()
  const apps = owner.getByRole('region', { name: 'Aplicaciones conectadas' })
  await expect(apps.getByRole('row', { name: /Hollware admin\s*este admin/ })).toBeVisible()
  await expect(apps.getByRole('button', { name: /^Revocar/ })).toHaveCount(0)
  await expectAccessible(owner)
  await shot(owner, 'account-es')

  await passkeys.getByRole('button', { name: 'Renombrar Passkey' }).click()
  await owner.getByRole('dialog').getByRole('textbox').fill('Portátil')
  await owner.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click()
  await expect(passkeys.getByText('Portátil', { exact: true })).toBeVisible()
  const name = owner.getByRole('textbox', { name: 'Tu nombre' })
  await expect(name).toHaveValue('Olga')
  await name.fill('Olga Ruiz')
  await owner.getByRole('button', { name: 'Guardar el nombre' }).click()
  await expect(owner.getByText('Nombre guardado').first()).toBeVisible()
  await owner.reload()
  await expect(owner.getByRole('textbox', { name: 'Tu nombre' })).toHaveValue('Olga Ruiz')

  await owner.getByRole('button', { name: /^Olga/ }).click()
  await owner.getByRole('menuitem', { name: 'Cerrar sesión' }).click()
  await expect(owner.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible()
  await expect(owner).toHaveURL(/\/signin\?return_to=%2Fadmin%2F$/)
  await owner.goto('/admin/')
  await expect(owner).toHaveURL(/\/signin\?return_to=/)
})
