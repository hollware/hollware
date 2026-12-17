<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { useQuery } from '@pinia/colada'
import { defineShortcuts, useToast } from '@nuxt/ui/composables'
import { DEFAULT_SECTION_SPLIT } from '@hollware/core'
import { computed, onBeforeUnmount, ref, useTemplateRef, watch, watchEffect } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
  type RouteLocationNormalized,
} from 'vue-router'
import FrontmatterForm from '../components/FrontmatterForm.vue'
import { DiffView, EntryEditor, loadEditor, MarkdownEditor } from '../components/lazy.ts'
import PreviewPane from '../components/PreviewPane.vue'
import RevisionHistory from '../components/RevisionHistory.vue'
import SectionOutline from '../components/SectionOutline.vue'
import SourceChanges from '../components/SourceChanges.vue'
import TranslationPane from '../components/TranslationPane.vue'
import VerdictList from '../components/VerdictList.vue'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { ApiError, type Output } from '../lib/api.ts'
import { diagnosticsOf } from '../lib/diagnostics.ts'
import { mergeText, type Side } from '../lib/merge.ts'
import { editorName, initialsOf, isNewer, usePresence } from '../lib/presence.ts'
import type { ComponentDefinition } from '../lib/editor/components.ts'
import { entryPath, STATUS_COLOR, titleOf } from '../lib/entries.ts'
import {
  bodyOf,
  readFrontmatter,
  referencesOf,
  setField,
  withBody,
  type Reference,
} from '../lib/frontmatter.ts'
import { newestOnly } from '../lib/newest.ts'
import { openEntry } from '../lib/open-entry.ts'
import { can, me } from '../lib/me.ts'
import { holdsSave, reviewLink, type PendingReview } from '../lib/pending-review.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'
import { pageUrl } from '../lib/site.ts'
import { kindOf } from '../lib/singleton.ts'
import { sourceLocaleOf, translationsOf } from '../lib/translations.ts'
import { headingIndex, moveAnchor } from '../lib/outline.ts'
import { changeOf, headingOffsets, sendChange, type Change } from '../lib/units.ts'
import { openPreview } from '../lib/site-preview.ts'
import { useNarrow } from '../lib/narrow.ts'
import { usePageTitle } from '../lib/title.ts'
import {
  browserStorage,
  copyKeeper,
  isOlderCopy,
  readWorkingCopy,
  restoreOf,
  workingCopyKey,
  type Restore,
} from '../lib/working-copy.ts'

const props = defineProps<{ collection: string; locale: string; slug: string }>()

type Site = Output<'describe_site'>['site']
type Entry = NonNullable<Output<'get_entry'>['entry']>
type Summary = Output<'list_entries'>['entries'][number]
type Verdict = Output<'validate'>['verdict']
type Warning = Verdict['warnings'][number]
type SaveState = 'saved' | 'saving' | 'unsaved' | 'failed'

const toast = useToast()
const m = useMessages()
const route = useRoute()
const router = useRouter()
const siteQuery = useQuery(operation('describe_site', {}))
const site = computed<Site | null>(() => siteQuery.data.value?.site ?? null)
const structureQuery = useQuery(operation('get_structure', {}))
const references = computed<Record<string, Reference> | null>(() =>
  structureQuery.data.value === undefined
    ? null
    : referencesOf(
        structureQuery.data.value.definition.collections[props.collection]?.rules ?? [],
        props.locale,
      ),
)
const entry = ref<Entry | null>(null)
const related = ref<Summary[]>([])
const missing = ref(false)
const text = ref('')
const saved = ref('')
const verdict = ref<Verdict | null>(null)
const busy = ref(false)
const saveState = ref<SaveState>('saved')
const lossy = ref(false)
const conflictOpen = ref(false)
const reviewQuery = useQuery(() => ({
  ...operation('list_reviews', { status: 'pending', entryId: entry.value?.id ?? '', limit: 1 }),
  enabled: entry.value !== null,
}))
const savedOver = ref<string | null>(null)
const pendingReview = computed<PendingReview | null>(() => {
  const review = reviewQuery.data.value?.reviews[0] ?? null
  return review === null || review.id === savedOver.value ? null : review
})
const overrideReview = ref(false)
const heldOpen = ref(false)
const warnings = ref<Warning[]>([])
const acknowledgeOpen = ref(false)
const unpublishOpen = ref(false)
const trashOpen = ref(false)
const scheduleOpen = ref(false)
const moveOpen = ref(false)
const newSlug = ref('')
const ROOT = '\u0000root'
const newParent = ref(ROOT)
const ancestors = ref<NonNullable<Output<'get_entry'>['ancestors']>>([])
const nesting = computed(() => definition.value?.nesting ?? null)
const depth = computed(() => (entry.value?.slugPath ?? '').split('/').length)
const siblingsQuery = useQuery(() => ({
  key: ['entries', { collection: props.collection, locale: props.locale, every: true }],
  query: async ({ signal }: { signal: AbortSignal }) => {
    const entries: Output<'list_entries'>['entries'] = []
    let cursor: string | null = null
    do {
      const page: Output<'list_entries'> = await api.call(
        'list_entries',
        {
          collection: props.collection,
          locale: props.locale,
          limit: 100,
          ...(cursor === null ? {} : { cursor }),
        },
        signal,
      )
      entries.push(...page.entries)
      cursor = page.nextCursor
    } while (cursor !== null && entries.length < 1000)
    return { entries }
  },
  enabled: moveOpen.value && nesting.value !== null,
}))
const parentChoices = computed(() => {
  const own = entry.value?.slugPath ?? ''
  const height =
    1 +
    Math.max(
      0,
      ...(siblingsQuery.data.value?.entries ?? [])
        .filter((other) => other.slugPath.startsWith(`${own}/`))
        .map((other) => other.slugPath.split('/').length - depth.value),
    )
  return [
    { label: m.value.entry.atRoot, value: ROOT },
    ...(siblingsQuery.data.value?.entries ?? [])
      .filter(
        (other) =>
          other.slugPath !== own &&
          !other.slugPath.startsWith(`${own}/`) &&
          other.slugPath.split('/').length + height <= (nesting.value?.maxDepth ?? 1),
      )
      .map((other) => ({ label: `${titleOf(other)} · ${other.slugPath}`, value: other.slug })),
  ]
})
const slugValid = computed(() => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(newSlug.value))
const scheduleMode = ref<'publish' | 'unpublish'>('publish')
const publishAt = ref('')
let pendingAt: string | undefined

const source = computed(() => lossy.value || route.query['view'] === 'markdown')
type Panel = 'properties' | 'history' | 'sections'
const panel = computed<Panel>(() =>
  route.query['panel'] === 'history' || route.query['panel'] === 'sections'
    ? route.query['panel']
    : 'properties',
)
const narrow = useNarrow()
const panelOpen = computed(() =>
  narrow.value
    ? ['properties', 'history', 'sections'].includes(String(route.query['panel']))
    : route.query['panel'] !== 'none',
)

function setQuery(key: string, value: string | null) {
  const query = { ...route.query }
  if (value === null) delete query[key]
  else query[key] = value
  void router.replace({ query })
}

const ref_ = computed(() => ({
  collection: props.collection,
  locale: props.locale,
  slug: props.slug,
  ...(typeof route.query['contentVersion'] === 'string'
    ? { contentVersion: route.query['contentVersion'] }
    : {}),
}))
const definition = computed(() =>
  site.value?.collections.find((candidate) => candidate.name === props.collection),
)
const translationsQuery = useQuery(() => ({
  key: [
    'translations',
    props.collection,
    entry.value?.slugPath ?? '',
    entry.value?.translationGroup ?? '',
    entry.value?.updatedAt ?? '',
  ],
  query: ({ signal }: { signal: AbortSignal }) =>
    entry.value === null || definition.value === undefined
      ? Promise.resolve([])
      : translationsOf(api, entry.value, definition.value, site.value?.locales ?? [], signal),
  enabled: entry.value !== null && definition.value !== undefined,
}))
const translations = computed<Summary[]>(() => translationsQuery.data.value ?? [])
const components = computed<ComponentDefinition[]>(() =>
  (definition.value?.components ?? []).map(({ name, description, example, props: schema }) => ({
    name,
    description,
    example,
    props: schema,
  })),
)
const kind = computed(() => (definition.value === undefined ? 'list' : kindOf(definition.value)))
const settingsForm = computed(() => kind.value === 'settings' && !source.value)
const hasTitle = computed(() => {
  const properties = definition.value?.schema['properties']
  return typeof properties === 'object' && properties !== null && 'title' in properties
})
const values = computed(() => readFrontmatter(text.value))
const title = computed({
  get: () => {
    const value = values.value?.['title']
    return typeof value === 'string' ? value : ''
  },
  set: (value: string) => {
    text.value = setField(text.value, 'title', value)
  },
})
const body = computed(() => bodyOf(text.value))
usePageTitle(() => title.value)
const dirty = computed(() => text.value !== saved.value)
const storage = browserStorage()
const copies = copyKeeper(storage)
const copyKey = computed(() =>
  entry.value === null || me.value === null ? null : workingCopyKey(me.value.site, entry.value.id),
)
const restored = ref<Restore>({ kind: 'none' })
const diagnostics = computed(() =>
  verdict.value === null ? [] : diagnosticsOf(text.value, verdict.value),
)
const liveUrl = computed(() =>
  entry.value?.status === 'published' && definition.value !== undefined
    ? pageUrl(site.value?.url ?? null, definition.value.routes, props.locale, entry.value.slugPath)
    : null,
)
const canPreviewOnSite = computed(
  () =>
    definition.value !== undefined &&
    pageUrl(
      site.value?.url ?? null,
      definition.value.routes,
      props.locale,
      entry.value?.slugPath ?? props.slug,
    ) !== null,
)
const untranslated = computed(() =>
  entry.value === null ||
  (entry.value.translationGroup === null && definition.value?.singleton !== true)
    ? []
    : (site.value?.locales ?? []).filter(
        (locale) => !translations.value.some((other) => other.locale === locale),
      ),
)
function sourceOf(locale: string): string | undefined {
  return site.value === null
    ? undefined
    : sourceLocaleOf(
        locale,
        site.value,
        translations.value.map((other) => other.locale),
      )
}
const writable = computed(() => me.value === null || can(me.value, 'content:write'))
const canPublish = computed(
  () =>
    entry.value !== null &&
    (dirty.value || entry.value.status !== 'published' || entry.value.hasUnpublishedChanges),
)
const checks = computed(() => ({
  errors: verdict.value?.errors.length ?? 0,
  warnings: verdict.value?.warnings.length ?? 0,
}))

const entryQuery = useQuery(() =>
  operation('get_entry', { ...ref_.value, formats: ['markdown'], related: true }),
)
let shown: string | null = null
let forcing = false

async function show(read: Output<'get_entry'>) {
  if (read.outcome === 'not_found' || read.entry === undefined) {
    missing.value = true
    return
  }
  missing.value = false
  lossy.value = false
  if (shown !== read.entry.id) staleSections.value = null
  shown = read.entry.id
  entry.value = read.entry
  related.value = read.related ?? []
  ancestors.value = read.ancestors ?? []
  text.value = read.entry.markdown ?? ''
  saved.value = text.value
  verdict.value = read.entry.verdict
  saveState.value = 'saved'
  overrideReview.value = false
  savedOver.value = null
  if (me.value === null) {
    await new Promise<void>((resolve) => {
      const stop = watch(me, (value) => {
        if (value === null) return
        stop()
        resolve()
      })
    })
  }
  restored.value = restoreOf(
    copyKey.value === null ? null : readWorkingCopy(storage, copyKey.value),
    { version: read.entry.version, markdown: saved.value },
  )
  if (restored.value.kind === 'same') text.value = restored.value.markdown
}

function follow(read: Output<'get_entry'> | undefined) {
  if (read === undefined || forcing) return
  const current = entry.value
  if (read.entry === undefined || current === null || shown !== read.entry.id) {
    void show(read)
    return
  }
  if (read.entry.version === current.version) {
    entry.value = { ...read.entry, markdown: current.markdown }
    related.value = read.related ?? []
    ancestors.value = read.ancestors ?? []
    if (!dirty.value) verdict.value = read.entry.verdict
    return
  }
  if (!dirty.value && saveState.value === 'saved') void show(read)
}

watch(() => entryQuery.data.value, follow, { immediate: true, flush: 'sync' })

async function load() {
  forcing = true
  try {
    const { data } = await entryQuery.refetch()
    if (data !== undefined) await show(data)
  } finally {
    forcing = false
  }
}

function report(error: unknown, heading: string) {
  const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  toast.add({ title: heading, description, color: 'error' })
}

let saving: Promise<boolean> | null = null

async function writeChange(current: Entry, sent: string, change: Change) {
  const id = current.id
  switch (change.op) {
    case 'update_fields':
      return api.call('update_fields', { id, fields: change.fields })
    case 'update_section':
      return api.call('update_section', {
        id,
        section: change.section,
        hash: change.hash,
        markdown: change.markdown,
      })
    case 'insert_section':
      return api.call('insert_section', { id, after: change.after, markdown: change.markdown })
    case 'move_section':
      return api.call('move_section', {
        id,
        section: change.section,
        hash: change.hash,
        after: change.after,
      })
    case 'delete_section':
      return api.call('delete_section', { id, section: change.section, hash: change.hash })
    case 'update_draft':
      return api.call('update_draft', { id, version: current.version, markdown: sent })
  }
}

async function write(current: Entry, sent: string) {
  const change = await changeOf(saved.value, sent, current)
  return sendChange(change, (next) => writeChange(current, sent, next))
}

async function persist(): Promise<boolean> {
  if (entry.value === null || !dirty.value || !writable.value) return true
  if (holdsSave(pendingReview.value, overrideReview.value)) {
    heldOpen.value = true
    return false
  }
  const sent = text.value
  saveState.value = 'saving'
  try {
    const answer = await write(entry.value, sent)
    switch (answer.outcome) {
      case 'saved':
      case 'unchanged': {
        const stored = answer.markdown ?? sent
        if (answer.entry !== undefined) entry.value = { ...entry.value, ...answer.entry }
        if (answer.verdict !== undefined) verdict.value = answer.verdict
        saved.value = stored
        if (text.value === sent) text.value = stored
        saveState.value = text.value === saved.value ? 'saved' : 'unsaved'
        if (saveState.value === 'saved') {
          restored.value = { kind: 'none' }
          if (copyKey.value !== null) copies.drop(copyKey.value)
        }
        return true
      }
      case 'conflict':
        saveState.value = 'failed'
        void combine()
        return false
      case 'refused':
      case 'ambiguous':
        saveState.value = 'failed'
        verdict.value = answer.verdict ?? verdict.value
        toast.add({
          title: m.value.entry.notSaved,
          description: m.value.entry.seeContracts,
          color: 'error',
        })
        return false
      case 'not_found':
        missing.value = true
        return false
    }
  } catch (error) {
    saveState.value = 'failed'
    report(error, m.value.entry.notSaved)
    return false
  }
}

const { editors: coEditors, latest } = usePresence(
  api,
  computed(() => entry.value?.id ?? null),
)
const behind = computed(() => isNewer(latest.value, entry.value?.version ?? null))
const savedByName = computed(() => {
  const by = latest.value?.savedBy ?? null
  return by !== null && by.id === me.value?.user?.id
    ? m.value.entry.presence.you
    : editorName(by, m.value.entry.presence.someone)
})
const othersLabel = computed(() =>
  m.value.entry.presence.here(
    coEditors.value.map((editor) => editorName(editor, m.value.entry.presence.someone)),
  ),
)
watch(behind, (isBehind) => {
  if (isBehind && !dirty.value && saveState.value === 'saved') void load()
})

interface Merging {
  readonly base: string
  readonly mine: string
  readonly theirs: string
  readonly read: Output<'get_entry'>
}
const merging = ref<Merging | null>(null)
const mergingOpen = computed({
  get: () => merging.value !== null,
  set: (open: boolean) => {
    if (!open) merging.value = null
  },
})
const mergedPreview = computed(() =>
  merging.value === null
    ? null
    : mergeText(merging.value.base, merging.value.mine, merging.value.theirs, 'mine'),
)

function adopt(read: Output<'get_entry'>, markdown: string) {
  if (read.entry === undefined) return
  entry.value = read.entry
  saved.value = read.entry.markdown ?? ''
  verdict.value = read.entry.verdict
  text.value = markdown
}

async function combine() {
  if (entry.value === null) return
  let read: Output<'get_entry'>
  try {
    read = await api.call('get_entry', { ...ref_.value, formats: ['markdown'] })
  } catch (error) {
    report(error, m.value.entry.notSaved)
    return
  }
  if (read.entry === undefined) {
    conflictOpen.value = true
    return
  }
  const theirs = read.entry.markdown ?? ''
  const merged = mergeText(saved.value, text.value, theirs, 'mine')
  if (merged.conflicts > 0) {
    merging.value = { base: saved.value, mine: text.value, theirs, read }
    return
  }
  adopt(read, merged.text)
  toast.add({
    title: m.value.entry.presence.combined(savedByName.value),
    icon: 'i-lucide-git-merge',
    color: 'success',
  })
  await save()
}

async function settle(side: Side) {
  const pending = merging.value
  if (pending === null) return
  merging.value = null
  adopt(pending.read, mergeText(pending.base, pending.mine, pending.theirs, side).text)
  await save()
}

function save(): Promise<boolean> {
  saving ??= persist().finally(() => {
    saving = null
  })
  return saving
}

let validation: ReturnType<typeof setTimeout> | undefined
const validations = newestOnly()
watch(text, (markdown) => {
  clearTimeout(validation)
  validations.skip()
  if (markdown === saved.value) {
    if (saveState.value === 'unsaved') saveState.value = 'saved'
    if (
      copyKey.value !== null &&
      entry.value !== null &&
      !isOlderCopy(readWorkingCopy(storage, copyKey.value), entry.value.version)
    ) {
      copies.drop(copyKey.value)
    } else {
      copies.cancel()
    }
    return
  }
  saveState.value = 'unsaved'
  if (copyKey.value !== null) {
    copies.keep(copyKey.value, () =>
      entry.value === null ? null : { markdown, version: entry.value.version },
    )
  }
  validation = setTimeout(() => void validate(markdown), 600)
})

async function validate(markdown: string) {
  const id = entry.value?.id
  const answer = await validations.run(() =>
    api.call('validate', { ...ref_.value, markdown, ...(id === undefined ? {} : { id }) }),
  )
  if (answer !== null) verdict.value = answer.value.verdict
}

const leaveOpen = ref(false)
let leavingTo: RouteLocationNormalized | null = null
let leaveAllowed = false

function askBeforeLeaving(to: RouteLocationNormalized) {
  if (leaveAllowed) {
    leaveAllowed = false
    return true
  }
  if (!dirty.value || missing.value || !writable.value) return true
  leavingTo = to
  leaveOpen.value = true
  return false
}
onBeforeRouteLeave(askBeforeLeaving)
onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : askBeforeLeaving(to)))

function leave() {
  leaveOpen.value = false
  if (leavingTo === null) return
  leaveAllowed = true
  void router.push(leavingTo.fullPath)
}

function leaveWithoutSaving() {
  if (copyKey.value !== null) copies.drop(copyKey.value)
  leave()
}

async function saveAndLeave() {
  leaveOpen.value = false
  if (await save()) leave()
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value && writable.value) event.preventDefault()
}
window.addEventListener('beforeunload', warnBeforeUnload)

function discardChange() {
  heldOpen.value = false
  text.value = saved.value
  saveState.value = 'saved'
  restored.value = { kind: 'none' }
  if (copyKey.value !== null) copies.drop(copyKey.value)
}

function restoreOlder() {
  if (restored.value.kind === 'older') text.value = restored.value.markdown
  restored.value = { kind: 'none' }
}

async function saveOverReview() {
  overrideReview.value = true
  heldOpen.value = false
  const held = pendingReview.value
  if ((await save()) && held !== null) savedOver.value = held.id
}

function openReview() {
  if (pendingReview.value === null) return
  const link = reviewLink(pendingReview.value)
  discardChange()
  void router.push(link)
}

function setBody(next: string) {
  text.value = withBody(text.value, next)
}

async function previewOnSite() {
  if (entry.value === null) return
  if (dirty.value && !(await save())) return
  const tabOpenedBeforeAnyAwait = window.open('', '_blank')
  if (tabOpenedBeforeAnyAwait !== null) tabOpenedBeforeAnyAwait.opener = null
  try {
    const result = await openPreview(api, entry.value.id, (url) => {
      if (tabOpenedBeforeAnyAwait === null) window.open(url, '_blank', 'noopener')
      else tabOpenedBeforeAnyAwait.location.replace(url)
    })
    if (result !== 'opened') tabOpenedBeforeAnyAwait?.close()
    toast.add(
      result === 'opened'
        ? {
            title: m.value.entry.previewOpened,
            description: m.value.entry.previewOpenedBody,
            color: 'success',
          }
        : {
            title: m.value.entry.notPreviewed,
            description: m.value.entry.previewNoUrl,
            color: 'warning',
          },
    )
  } catch (error) {
    tabOpenedBeforeAnyAwait?.close()
    report(error, m.value.entry.notPreviewed)
  }
}

async function publish(acknowledged: readonly Warning[] = [], at?: string) {
  if (entry.value === null) return
  acknowledgeOpen.value = false
  scheduleOpen.value = false
  if (dirty.value && !(await save())) return
  busy.value = true
  try {
    const answer = await api.call('publish', {
      id: entry.value.id,
      version: entry.value.version,
      acknowledgeWarnings: acknowledged.map(({ contract, path }) => ({ contract, path })),
      ...(at === undefined ? {} : { publishAt: at }),
    })
    switch (answer.outcome) {
      case 'published':
        await load()
        toast.add({ title: m.value.entry.published, color: 'success' })
        break
      case 'scheduled':
        await load()
        toast.add({
          title: m.value.entry.scheduled,
          description: m.value.entry.publishedAt(
            formatDateTime(answer.entry?.scheduledAt ?? at ?? ''),
          ),
          color: 'info',
        })
        break
      case 'pending_review':
        toast.add({
          title: m.value.entry.sentForReview,
          description: m.value.entry.reviewNext,
          color: 'info',
        })
        break
      case 'needs_acknowledgement':
        warnings.value = answer.verdict?.warnings ?? []
        pendingAt = at
        acknowledgeOpen.value = true
        break
      case 'blocked':
        verdict.value = answer.verdict ?? verdict.value
        setQuery('panel', null)
        toast.add({
          title: m.value.entry.blocked,
          description: m.value.entry.fixErrors,
          color: 'error',
        })
        break
      case 'conflict':
        conflictOpen.value = true
        break
      case 'not_found':
        await load()
        break
    }
  } catch (error) {
    report(error, at === undefined ? m.value.entry.notPublished : m.value.entry.notScheduled)
  } finally {
    busy.value = false
  }
}

async function openSchedule(mode: 'publish' | 'unpublish' = 'publish') {
  if (mode === 'publish' && dirty.value && !(await save())) return
  scheduleMode.value = mode
  const soon = new Date(Date.now() + 3_600_000)
  soon.setSeconds(0, 0)
  publishAt.value = new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16)
  scheduleOpen.value = true
}

const scheduleError = computed(() => {
  const at = Date.parse(publishAt.value)
  if (Number.isNaN(at)) return m.value.entry.pickDateTime
  return at <= Date.now() ? m.value.entry.pickFuture : null
})

async function openMove() {
  if (entry.value === null) return
  if (dirty.value && !(await save())) return
  newSlug.value = entry.value.slug
  newParent.value = entry.value.parent ?? ROOT
  moveOpen.value = true
}

async function move() {
  if (entry.value === null) return
  busy.value = true
  try {
    const parent = newParent.value === ROOT ? null : newParent.value
    const answer = await api.call('move_entry', {
      id: entry.value.id,
      version: entry.value.version,
      slug: newSlug.value,
      ...(nesting.value === null || parent === entry.value.parent ? {} : { parent }),
    })
    switch (answer.outcome) {
      case 'moved':
      case 'unchanged':
        moveOpen.value = false
        toast.add({ title: m.value.entry.moved, color: 'success' })
        if (answer.entry !== undefined) await router.replace(entryPath(answer.entry))
        break
      case 'taken':
        toast.add({
          title: m.value.entry.notMoved,
          description: m.value.entry.slugTaken,
          color: 'error',
        })
        break
      case 'invalid_parent':
        toast.add({
          title: m.value.entry.notMoved,
          description:
            answer.reason === undefined ? undefined : m.value.entries.tree.reasons[answer.reason],
          color: 'error',
        })
        break
      case 'conflict':
        moveOpen.value = false
        conflictOpen.value = true
        break
      case 'not_found':
        missing.value = true
        break
    }
  } catch (error) {
    report(error, m.value.entry.notMoved)
  } finally {
    busy.value = false
  }
}

function childNames(
  children:
    | readonly { readonly slug: string; readonly frontmatter: Readonly<Record<string, unknown>> }[]
    | undefined,
): string {
  return (children ?? []).map((child) => titleOf(child)).join(', ')
}

async function scheduleUnpublish(at: string | null) {
  if (entry.value === null) return
  busy.value = true
  scheduleOpen.value = false
  try {
    const answer = await api.call('schedule_unpublish', { id: entry.value.id, unpublishAt: at })
    await load()
    if (answer.outcome === 'has_children') {
      toast.add({
        title: m.value.entry.notUnpublished,
        description: m.value.entry.hasChildren(childNames(answer.children)),
        color: 'error',
      })
      return
    }
    toast.add({
      title:
        answer.outcome === 'scheduled'
          ? m.value.entry.unpublishScheduled
          : answer.outcome === 'unpublished'
            ? m.value.entry.unpublished
            : m.value.entry.unpublishKept,
      color: 'success',
    })
  } catch (error) {
    report(error, m.value.entry.notScheduledUnpublish)
  } finally {
    busy.value = false
  }
}

async function unpublish() {
  if (entry.value === null) return
  const wasScheduled = entry.value.status === 'scheduled'
  busy.value = true
  unpublishOpen.value = false
  try {
    const id = entry.value.id
    const first = await api.call('unpublish', { id })
    const answer =
      first.outcome === 'needs_acknowledgement'
        ? await api.call('unpublish', {
            id,
            acknowledgeWarnings: (first.referrers ?? []).flatMap(({ verdict }) =>
              verdict.warnings.map(({ contract, path }) => ({ contract, path })),
            ),
          })
        : first
    await load()
    const linking = childNames((first.referrers ?? []).map(({ entry: page }) => page))
    if (answer.outcome === 'blocked') {
      toast.add({
        title: m.value.entry.notUnpublished,
        description:
          (answer.menus?.length ?? 0) > 0
            ? m.value.entry.inMenus([...new Set(answer.menus?.map(({ name }) => name))].join(', '))
            : m.value.entry.linkedFrom(linking),
        color: 'error',
      })
      return
    }
    if (answer.outcome === 'has_children') {
      toast.add({
        title: m.value.entry.notUnpublished,
        description: m.value.entry.hasChildren(childNames(answer.children)),
        color: 'error',
      })
      return
    }
    toast.add({
      title: wasScheduled ? m.value.entry.scheduleCancelled : m.value.entry.unpublished,
      description: linking === '' ? m.value.entry.draftAgain : m.value.entry.stillLinked(linking),
      color: linking === '' ? 'success' : 'warning',
    })
  } catch (error) {
    report(error, wasScheduled ? m.value.entry.notCancelled : m.value.entry.notUnpublished)
  } finally {
    busy.value = false
  }
}

async function trash() {
  if (entry.value === null) return
  busy.value = true
  trashOpen.value = false
  try {
    const answer = await api.call('delete_entry', {
      id: entry.value.id,
      version: entry.value.version,
    })
    switch (answer.outcome) {
      case 'trashed':
        saved.value = text.value
        toast.add({
          title: m.value.entry.trashed,
          description: m.value.entry.trashedBody,
          color: 'success',
        })
        await router.push({ path: '/entries', query: { collection: props.collection } })
        break
      case 'conflict':
        conflictOpen.value = true
        break
      case 'has_children':
        toast.add({
          title: m.value.entry.notTrashed,
          description: m.value.entry.hasChildren(childNames(answer.children)),
          color: 'error',
        })
        break
      case 'published':
      case 'not_found':
        await load()
        toast.add({ title: m.value.entry.notTrashed, color: 'error' })
        break
    }
  } catch (error) {
    report(error, m.value.entry.notTrashed)
  } finally {
    busy.value = false
  }
}

async function reloadTheirs() {
  conflictOpen.value = false
  await load()
}

async function check() {
  clearTimeout(validation)
  await validate(text.value)
  setQuery('panel', null)
}

async function toggleSource() {
  if (lossy.value) return
  const markdown = !source.value
  const from = [route.path, route.query['contentVersion']].join()
  try {
    if (markdown || kind.value !== 'settings') await loadEditor(markdown)
  } catch {
    return
  }
  if ([route.path, route.query['contentVersion']].join() !== from) return
  setQuery('view', markdown ? 'markdown' : null)
}

function openMarkdown() {
  if (!source.value) void toggleSource()
}

type Pane = 'preview' | 'compare'
const pane = computed<Pane | null>(() =>
  route.query['pane'] === 'preview' || route.query['pane'] === 'compare'
    ? route.query['pane']
    : null,
)
const others = computed(() => translations.value.filter((other) => other.id !== entry.value?.id))
const compared = computed(
  () =>
    others.value.find((other) => other.locale === route.query['with']) ??
    others.value.find((other) => other.locale === site.value?.defaultLocale) ??
    others.value[0] ??
    null,
)

function setPane(next: Pane | null, other?: string) {
  const query = { ...route.query }
  delete query['pane']
  delete query['with']
  if (next !== null) query['pane'] = next
  if (next !== null && !narrow.value) query['panel'] = 'none'
  if (other !== undefined) query['with'] = other
  void router.replace({ query })
}

function togglePane(next: Pane, other?: string) {
  const same = pane.value === next && (other === undefined || compared.value?.locale === other)
  setPane(same ? null : next, same ? undefined : other)
}

function showPanel(next: Panel) {
  const closing = panelOpen.value && panel.value === next
  if (narrow.value) setQuery('panel', closing ? null : next)
  else setQuery('panel', closing ? 'none' : next === 'properties' ? null : next)
}

const split = computed(
  () =>
    structureQuery.data.value?.definition.collections[props.collection]?.body?.split ??
    DEFAULT_SECTION_SPLIT,
)
const editorHost = useTemplateRef<HTMLElement>('editorHost')
const markdownEditor = useTemplateRef<{ reveal: (offset: number) => void }>('markdownEditor')
const sectionBusy = ref(false)
const staleSections = ref<readonly string[] | null>(null)
const sectionNote = computed(() =>
  !writable.value ? m.value.entry.readOnly : dirty.value ? m.value.entry.sections.saveFirst : null,
)

function goTo(index: number) {
  const nth = headingIndex(entry.value?.sections ?? [], index)
  if (narrow.value) setQuery('panel', null)
  if (source.value) {
    markdownEditor.value?.reveal(
      nth === null ? 0 : (headingOffsets(text.value, split.value)[nth] ?? text.value.length),
    )
    return
  }
  const headings = [
    ...(editorHost.value?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? []),
  ].filter((heading) => Number(heading.tagName.slice(1)) <= split.value)
  const target = nth === null ? editorHost.value : headings[nth]
  target?.scrollIntoView({ block: 'start' })
}

async function changeSection(run: (id: string) => Promise<Output<'move_section'>>, done: string) {
  if (entry.value === null) return
  sectionBusy.value = true
  try {
    const answer = await run(entry.value.id)
    switch (answer.outcome) {
      case 'saved':
      case 'unchanged':
        toast.add({ title: done, color: 'success' })
        break
      case 'conflict':
        staleSections.value = answer.conflict?.stale ?? []
        break
      case 'refused':
        verdict.value = answer.verdict ?? verdict.value
        toast.add({
          title: m.value.entry.sections.notChanged,
          description: m.value.entry.seeContracts,
          color: 'error',
        })
        break
      case 'not_found':
        missing.value = true
        break
    }
  } catch (error) {
    report(error, m.value.entry.sections.notChanged)
  } finally {
    sectionBusy.value = false
  }
}

function moveSection(index: number, by: -1 | 1) {
  const sections = entry.value?.sections ?? []
  const section = sections[index]
  const anchor = moveAnchor(sections, index, by)
  if (section === undefined || anchor === null) return
  void changeSection(
    (id) =>
      api.call('move_section', {
        id,
        section: section.id,
        hash: section.hash,
        after: anchor.after,
      }),
    m.value.entry.sections.moved,
  )
}

function deleteSection(index: number) {
  const section = entry.value?.sections?.[index]
  if (section === undefined) return
  void changeSection(
    (id) => api.call('delete_section', { id, section: section.id, hash: section.hash }),
    m.value.entry.sections.deleted,
  )
}

async function reloadSections() {
  staleSections.value = null
  await load()
}

defineShortcuts({
  meta_s: { usingInput: true, handler: () => void save() },
  meta_shift_m: { usingInput: true, handler: toggleSource },
  meta_shift_i: { usingInput: true, handler: () => showPanel('properties') },
  meta_shift_h: { usingInput: true, handler: () => showPanel('history') },
  meta_shift_p: { usingInput: true, handler: () => togglePane('preview') },
  meta_shift_l: { usingInput: true, handler: () => togglePane('compare') },
})

watchEffect(() => {
  const current = entry.value
  openEntry.value =
    current === null
      ? null
      : {
          status: current.status,
          canPublish: canPublish.value,
          source: source.value,
          lossy: lossy.value,
          canPreview: canPreviewOnSite.value,
          publish: () => void publish(),
          schedule: () => void openSchedule('publish'),
          toggleSource,
          preview: () => void previewOnSite(),
          livePreview: () => togglePane('preview'),
        }
})
onBeforeUnmount(() => {
  clearTimeout(validation)
  validations.skip()
  openEntry.value = null
  window.removeEventListener('beforeunload', warnBeforeUnload)
})

const more = computed<DropdownMenuItem[][]>(() => {
  const current = entry.value
  if (current === null) return []
  return [
    [
      ...(current.status === 'draft'
        ? [
            {
              label: m.value.entry.schedulePublishing,
              icon: 'i-lucide-calendar-clock',
              onSelect: () => void openSchedule('publish'),
            },
          ]
        : []),
      ...(current.status === 'published' && current.unpublishAt === null
        ? [
            {
              label: m.value.entry.scheduleUnpublishing,
              icon: 'i-lucide-calendar-x',
              onSelect: () => void openSchedule('unpublish'),
            },
          ]
        : []),
      ...(current.status !== 'draft'
        ? [
            {
              label:
                current.status === 'scheduled'
                  ? m.value.entry.cancelScheduled
                  : m.value.entry.unpublish,
              icon: 'i-lucide-eye-off',
              onSelect: () => {
                unpublishOpen.value = true
              },
            },
          ]
        : []),
    ],
    [
      {
        label: m.value.entry.previewBeside,
        icon: 'i-lucide-columns-2',
        kbds: ['meta', 'shift', 'p'],
        type: 'checkbox' as const,
        checked: pane.value === 'preview',
        onSelect: () => togglePane('preview'),
      },
      {
        label: m.value.entry.previewOnSite,
        icon: 'i-lucide-eye',
        disabled: !canPreviewOnSite.value,
        onSelect: () => void previewOnSite(),
      },
      ...(liveUrl.value !== null
        ? [
            {
              label: m.value.entry.viewOnSite,
              icon: 'i-lucide-external-link',
              to: liveUrl.value,
              target: '_blank',
            },
          ]
        : []),
      ...others.value.map((other, index) => ({
        label: m.value.entry.compareWith(other.locale),
        icon: 'i-lucide-languages',
        ...(index === 0 ? { kbds: ['meta', 'shift', 'l'] } : {}),
        type: 'checkbox' as const,
        checked: pane.value === 'compare' && compared.value?.locale === other.locale,
        onSelect: () => togglePane('compare', other.locale),
      })),
    ],
    [
      {
        label: source.value ? m.value.entry.editVisually : m.value.entry.viewMarkdown,
        icon: source.value ? 'i-lucide-pen-line' : 'i-lucide-code',
        kbds: ['meta', 'shift', 'm'],
        disabled: lossy.value,
        onSelect: toggleSource,
      },
      {
        label: m.value.entry.validate,
        icon: 'i-lucide-list-checks',
        onSelect: () => void check(),
      },
      {
        label: m.value.entry.changeUrl,
        icon: 'i-lucide-link',
        onSelect: () => void openMove(),
      },
      ...(nesting.value !== null && depth.value < nesting.value.maxDepth
        ? [
            {
              label: m.value.entry.addChild,
              icon: 'i-lucide-file-plus',
              to: {
                path: '/entries/new',
                query: { collection: props.collection, locale: props.locale, parent: current.slug },
              },
            },
          ]
        : []),
    ],
    ...(current.status === 'draft'
      ? [
          [
            {
              label: m.value.entry.moveToTrash,
              icon: 'i-lucide-trash-2',
              color: 'error' as const,
              onSelect: () => {
                trashOpen.value = true
              },
            },
          ],
        ]
      : []),
  ]
})

const stateLabel = computed(
  () =>
    ({
      saved: m.value.entry.savedState,
      saving: m.value.entry.saving,
      unsaved: m.value.entry.unsavedState,
      failed: m.value.entry.notSaved,
    })[saveState.value],
)
</script>

<template>
  <UDashboardPanel
    id="main"
    role="main"
    tabindex="-1"
    class="focus:outline-none"
    :class="entry !== null && (panelOpen || pane !== null) ? 'max-sm:hidden' : undefined"
    :ui="{ body: 'p-0 sm:p-0' }"
  >
    <template #header>
      <UDashboardNavbar
        :title="entry === null ? m.entry.title : titleOf(entry)"
        :ui="{ title: 'text-sm font-medium truncate' }"
      >
        <template #leading>
          <UDashboardSidebarCollapse />
          <nav
            :aria-label="m.nav.breadcrumb"
            class="flex min-w-0 items-center gap-1 overflow-hidden text-sm text-muted max-sm:hidden"
            :class="pane !== null ? 'hidden' : undefined"
          >
            <ULink to="/entries" class="hover:text-highlighted">{{ m.nav.entries }}</ULink>
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            <ULink
              :to="{ path: '/entries', query: { collection } }"
              class="font-mono hover:text-highlighted"
              >{{ collection }}</ULink
            >
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            <span class="font-mono">{{ locale }}</span>
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            <template v-for="ancestor in ancestors" :key="ancestor.slug">
              <ULink
                :to="entryPath({ collection, locale, slug: ancestor.slug })"
                class="truncate hover:text-highlighted"
                >{{ ancestor.title }}</ULink
              >
              <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            </template>
          </nav>
        </template>
        <template v-if="entry !== null" #right>
          <span
            class="hidden items-center gap-1.5 text-xs sm:flex"
            :class="
              saveState === 'failed'
                ? 'text-error'
                : saveState === 'unsaved'
                  ? 'text-warning'
                  : 'text-muted'
            "
            role="status"
          >
            <UIcon
              :name="
                saveState === 'saving'
                  ? 'i-lucide-loader-circle'
                  : saveState === 'saved'
                    ? 'i-lucide-cloud-check'
                    : 'i-lucide-circle-dot'
              "
              :class="['size-3.5', saveState === 'saving' ? 'animate-spin' : '']"
            />
            {{ stateLabel }}
          </span>
          <UTooltip v-if="coEditors.length > 0" :text="othersLabel">
            <UAvatarGroup size="2xs" :max="3" :aria-label="othersLabel">
              <UAvatar
                v-for="editor in coEditors"
                :key="editor.id"
                :text="initialsOf(editor)"
                :icon="editor.kind === 'agent' ? 'i-lucide-bot' : undefined"
                :alt="editorName(editor, m.entry.presence.someone)"
              />
            </UAvatarGroup>
          </UTooltip>
          <UTooltip
            :text="source ? m.entry.editVisually : m.entry.viewMarkdown"
            :kbds="['meta', 'shift', 'm']"
          >
            <UButton
              :icon="source ? 'i-lucide-pen-line' : 'i-lucide-code'"
              color="neutral"
              variant="ghost"
              :aria-label="source ? m.entry.editVisually : m.entry.viewMarkdown"
              :aria-pressed="source"
              :disabled="lossy"
              @click="toggleSource"
            />
          </UTooltip>
          <UTooltip :text="m.entry.properties" :kbds="['meta', 'shift', 'i']">
            <UButton
              icon="i-lucide-panel-right"
              color="neutral"
              :variant="panelOpen && panel === 'properties' ? 'soft' : 'ghost'"
              :aria-label="m.entry.properties"
              :aria-pressed="panelOpen && panel === 'properties'"
              @click="showPanel('properties')"
            />
          </UTooltip>
          <UDropdownMenu :items="more" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              :aria-label="m.entry.more"
            />
          </UDropdownMenu>
          <UTooltip v-if="writable" :text="m.entry.save" :kbds="['meta', 's']">
            <UButton
              :label="m.entry.save"
              color="neutral"
              variant="outline"
              :loading="saveState === 'saving'"
              :disabled="!dirty"
              @click="save()"
            />
          </UTooltip>
          <UButton
            v-if="writable"
            :label="m.entry.publish"
            color="secondary"
            :loading="busy"
            :disabled="!canPublish"
            @click="publish()"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <p v-if="missing" class="p-8 text-muted">{{ m.entry.missing }}</p>
      <div v-else-if="entry !== null" class="mx-auto w-full max-w-3xl py-10 pe-6">
        <UAlert
          v-if="lossy"
          :description="m.editor.lossy"
          icon="i-lucide-file-code-2"
          color="warning"
          variant="subtle"
          class="mb-6 ms-16"
        />
        <UAlert
          v-if="restored.kind === 'same'"
          :title="m.entry.restored"
          icon="i-lucide-history"
          color="neutral"
          variant="subtle"
          class="mb-6 ms-16"
          :actions="[
            { label: m.entry.discardRestored, variant: 'outline', onClick: discardChange },
          ]"
        />
        <UAlert
          v-else-if="restored.kind === 'older'"
          :title="m.entry.olderCopy(restored.version, entry.version)"
          icon="i-lucide-history"
          color="warning"
          variant="subtle"
          class="mb-6 ms-16"
          :actions="[
            { label: m.entry.restoreOlder, variant: 'outline', onClick: restoreOlder },
            { label: m.entry.discardRestored, variant: 'ghost', onClick: discardChange },
          ]"
        />
        <UAlert
          v-if="behind && dirty"
          :title="m.entry.presence.newerTitle(savedByName)"
          :description="m.entry.presence.newerBody"
          icon="i-lucide-users"
          color="info"
          variant="subtle"
          class="mb-6 ms-16"
          :actions="[{ label: m.entry.presence.combine, variant: 'outline', onClick: combine }]"
        />
        <UAlert
          v-if="!writable"
          :title="m.entry.readOnly"
          icon="i-lucide-eye"
          color="neutral"
          variant="subtle"
          class="mb-6 ms-16"
        />
        <UAlert
          v-if="pendingReview !== null"
          :title="
            m.entry.reviewPending(
              pendingReview.requestedByName ?? m.entry.someone,
              formatDateTime(pendingReview.requestedAt),
            )
          "
          :description="m.entry.reviewPendingNote"
          icon="i-lucide-inbox"
          color="neutral"
          variant="subtle"
          class="mb-6 ms-16"
          :actions="[{ label: m.entry.reviewIt, variant: 'outline', onClick: openReview }]"
        />
        <textarea
          v-if="hasTitle"
          v-model="title"
          rows="1"
          :readonly="!writable"
          :aria-label="m.entry.titleLabel"
          :placeholder="m.entry.untitled"
          class="field-sizing-content w-full resize-none ps-16 bg-transparent text-3xl leading-tight font-semibold text-highlighted outline-none placeholder:text-dimmed"
          @keydown.enter.prevent
        />
        <div ref="editorHost" class="mt-4 scroll-mt-4">
          <MarkdownEditor
            v-if="source"
            ref="markdownEditor"
            v-model="text"
            :diagnostics="diagnostics"
            :readonly="!writable"
          />
          <fieldset v-else-if="settingsForm" :disabled="!writable" class="ps-16">
            <legend class="sr-only">{{ m.entry.tabs.fields }}</legend>
            <FrontmatterForm
              v-model="text"
              :schema="definition?.schema ?? {}"
              :omit="hasTitle ? ['title'] : []"
              :references="references ?? {}"
              @markdown="openMarkdown"
            />
          </fieldset>
          <EntryEditor
            v-else
            :body="body"
            :components="components"
            :readonly="!writable"
            @update:body="setBody"
            @lossy="lossy = true"
          />
        </div>
      </div>
      <p v-else class="p-8 text-muted">{{ m.common.loading }}</p>
    </template>
  </UDashboardPanel>

  <UDashboardPanel
    v-if="entry !== null && pane !== null"
    id="entry-pane"
    role="complementary"
    :aria-label="m.pane.label"
    :default-size="40"
    :min-size="25"
    :max-size="60"
    resizable
    class="border-l border-default"
    :ui="{ body: 'p-0 sm:p-0 gap-0' }"
  >
    <template #header>
      <UDashboardNavbar :ui="{ title: 'text-sm' }">
        <template #title>
          <UTabs
            :model-value="pane"
            :items="[
              { label: m.pane.preview, value: 'preview' },
              ...(compared === null ? [] : [{ label: m.pane.compareShort, value: 'compare' }]),
            ]"
            :content="false"
            variant="link"
            size="sm"
            @update:model-value="
              (value) =>
                setPane(
                  value === 'compare' ? 'compare' : 'preview',
                  value === 'compare' ? compared?.locale : undefined,
                )
            "
          />
        </template>
        <template #right>
          <USelect
            v-if="pane === 'compare' && others.length > 1"
            :model-value="compared?.locale"
            :items="others.map((other) => other.locale)"
            :aria-label="m.pane.compareShort"
            size="xs"
            class="w-20"
            @update:model-value="(value) => setPane('compare', String(value))"
          />
          <UTooltip :text="m.pane.close">
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              :aria-label="m.pane.close"
              @click="setPane(null)"
            />
          </UTooltip>
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <PreviewPane
        v-if="pane === 'preview'"
        :entry-id="entry.id"
        :version="entry.version"
        :title="titleOf(entry)"
        :markdown="text"
      />
      <TranslationPane
        v-else-if="compared !== null"
        :key="compared.id"
        :collection="compared.collection"
        :locale="compared.locale"
        :slug="compared.slug"
      />
      <p v-else class="p-6 text-sm text-muted">{{ m.pane.noTranslation }}</p>
    </template>
  </UDashboardPanel>

  <UDashboardPanel
    v-if="entry !== null && panelOpen"
    id="entry-panel"
    role="complementary"
    :aria-label="
      panel === 'history'
        ? m.entry.tabs.history
        : panel === 'sections'
          ? m.entry.tabs.sections
          : m.entry.properties
    "
    :default-size="26"
    :min-size="20"
    :max-size="40"
    resizable
    class="border-l border-default"
    :ui="{ body: 'gap-6' }"
  >
    <template #header>
      <UDashboardNavbar :ui="{ title: 'text-sm' }">
        <template #title>
          <UTabs
            :model-value="panel"
            :items="[
              { label: m.entry.properties, value: 'properties' },
              { label: m.entry.tabs.sections, value: 'sections' },
              { label: m.entry.tabs.history, value: 'history' },
            ]"
            :content="false"
            variant="link"
            size="sm"
            @update:model-value="
              (value) =>
                setQuery(
                  'panel',
                  value === 'history' || value === 'sections'
                    ? value
                    : narrow
                      ? 'properties'
                      : null,
                )
            "
          />
        </template>
        <template #right>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            class="sm:hidden"
            :aria-label="m.entry.closePanel"
            @click="showPanel(panel)"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <RevisionHistory
        v-if="panel === 'history'"
        :entry-id="entry.id"
        :version="entry.version"
        :latest="saved"
        :dirty="dirty"
        :split="split"
        :collection="collection"
        :content-version="entry.contentVersion ?? null"
        :title="titleOf(entry)"
        @restored="load"
        @conflict="conflictOpen = true"
      />
      <SectionOutline
        v-else-if="panel === 'sections'"
        :sections="entry.sections"
        :note="sectionNote"
        :busy="sectionBusy"
        :stale="staleSections"
        @go-to="goTo"
        @move="moveSection"
        @remove="deleteSection"
        @reload="reloadSections"
      />
      <template v-else>
        <dl class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3 text-sm">
          <dt class="text-muted">{{ m.entry.status }}</dt>
          <dd class="flex flex-wrap items-center gap-1.5">
            <UBadge
              :label="m.status[entry.status]"
              :color="STATUS_COLOR[entry.status]"
              variant="subtle"
            />
            <UBadge
              v-if="entry.status === 'published' && entry.hasUnpublishedChanges"
              :label="m.entry.unpublishedChanges"
              color="warning"
              variant="outline"
            />
            <span v-if="entry.scheduledAt !== null" class="text-xs text-muted">{{
              m.entry.publishes(formatDateTime(entry.scheduledAt))
            }}</span>
          </dd>
          <template v-if="entry.unpublishAt !== null">
            <dt class="text-muted">{{ m.entry.leavesLabel }}</dt>
            <dd class="flex flex-wrap items-center gap-1.5">
              <UBadge
                :label="m.entry.leaves(formatDateTime(entry.unpublishAt))"
                color="warning"
                variant="outline"
                icon="i-lucide-calendar-x"
              />
              <UButton
                :label="m.entry.keepPublished"
                size="xs"
                variant="ghost"
                :loading="busy"
                @click="scheduleUnpublish(null)"
              />
            </dd>
          </template>
          <dt class="text-muted">{{ m.entry.url }}</dt>
          <dd class="flex min-w-0 items-center gap-1">
            <span class="truncate font-mono text-xs">{{ entry.slug }}</span>
            <UButton
              icon="i-lucide-pencil"
              size="xs"
              variant="ghost"
              color="neutral"
              :aria-label="m.entry.changeUrl"
              @click="openMove"
            />
          </dd>
          <dt class="text-muted">{{ m.entry.translations }}</dt>
          <dd>
            <nav :aria-label="m.entry.translations" class="flex flex-wrap items-center gap-1.5">
              <template v-if="translations.length > 0 || untranslated.length > 0">
                <template v-for="other in translations" :key="other.id">
                  <span
                    v-if="other.id === entry.id"
                    aria-current="page"
                    class="rounded-md bg-elevated px-2 py-0.5 font-mono text-xs text-highlighted"
                    >{{ other.locale }}</span
                  >
                  <RouterLink
                    v-else
                    :to="entryPath(other)"
                    :aria-label="`${other.locale} · ${titleOf(other)}`"
                    class="rounded-md border border-default px-2 py-0.5 font-mono text-xs hover:bg-elevated"
                    >{{ other.locale }}</RouterLink
                  >
                </template>
                <UButton
                  v-for="other in untranslated"
                  :key="other"
                  :to="{
                    path: '/entries/new',
                    query: {
                      collection: entry.collection,
                      locale: other,
                      ...(entry.translationGroup === null ? {} : { group: entry.translationGroup }),
                      ...(sourceOf(other) === undefined ? {} : { from: sourceOf(other) }),
                    },
                  }"
                  :label="m.entry.translateTo(other)"
                  icon="i-lucide-plus"
                  size="xs"
                  variant="ghost"
                />
              </template>
              <span v-else class="font-mono text-xs">{{ entry.locale }}</span>
              <UBadge
                v-if="entry.translationOutdated === true"
                :label="m.entry.translationBehind"
                color="warning"
                variant="outline"
                icon="i-lucide-languages"
                class="max-w-full"
                :ui="{ label: 'whitespace-normal' }"
              />
              <SourceChanges
                v-if="entry.translationOutdated === true"
                :translation="{ id: entry.id, version: entry.version, markdown: saved }"
                :translations="translations"
                :dirty="dirty"
                :writable="writable"
              />
            </nav>
          </dd>
          <dt class="text-muted">{{ m.entry.versionLabel }}</dt>
          <dd class="font-mono text-xs text-muted">{{ m.entry.version(entry.version) }}</dd>
        </dl>

        <section v-if="!settingsForm" :aria-labelledby="'fields'" class="space-y-3">
          <h2 id="fields" class="text-xs font-semibold tracking-wide text-muted uppercase">
            {{ m.entry.tabs.fields }}
          </h2>
          <fieldset :disabled="!writable" class="contents">
            <FrontmatterForm
              v-model="text"
              :schema="definition?.schema ?? {}"
              :omit="hasTitle ? ['title'] : []"
              :references="references ?? {}"
              @markdown="openMarkdown"
            />
          </fieldset>
        </section>

        <section :aria-labelledby="'checks'" class="space-y-3">
          <h2
            id="checks"
            class="flex items-center gap-2 text-xs font-semibold tracking-wide text-muted uppercase"
          >
            {{ m.entry.tabs.checks }}
            <UBadge
              v-if="checks.errors > 0"
              :label="String(checks.errors)"
              color="error"
              variant="subtle"
              size="sm"
            />
            <UBadge
              v-if="checks.warnings > 0"
              :label="String(checks.warnings)"
              color="warning"
              variant="subtle"
              size="sm"
            />
          </h2>
          <VerdictList :verdict="verdict" />
        </section>

        <section v-if="kind !== 'settings'" :aria-labelledby="'related'" class="space-y-2">
          <h2 id="related" class="text-xs font-semibold tracking-wide text-muted uppercase">
            {{ m.entry.tabs.related }}
          </h2>
          <p v-if="related.length === 0" class="text-sm text-muted">{{ m.entry.noRelated }}</p>
          <RouterLink
            v-for="other in related"
            :key="other.id"
            :to="entryPath(other)"
            class="block rounded-md border border-default px-3 py-2 text-sm hover:bg-elevated"
          >
            <span class="font-medium">{{ titleOf(other) }}</span>
            <span class="block font-mono text-xs text-muted">{{ other.slug }}</span>
          </RouterLink>
        </section>
      </template>
    </template>
  </UDashboardPanel>

  <template v-if="entry !== null">
    <UModal v-model:open="moveOpen" :title="m.entry.moveTitle">
      <template #body>
        <div class="space-y-3">
          <UFormField :label="m.entry.newSlug" :help="m.entry.moveHelp">
            <UInput v-model="newSlug" class="w-full font-mono" />
          </UFormField>
          <UFormField v-if="nesting !== null" :label="m.entry.parent" :help="m.entry.parentHelp">
            <USelectMenu
              v-model="newParent"
              :items="parentChoices"
              value-key="value"
              :loading="siblingsQuery.isPending.value"
              class="w-full"
            />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="moveOpen = false" />
        <UButton
          :label="m.entry.changeUrl"
          :loading="busy"
          :disabled="!slugValid || (newSlug === entry.slug && newParent === (entry.parent ?? ROOT))"
          @click="move"
        />
      </template>
    </UModal>

    <UModal v-model:open="heldOpen" :title="m.entry.heldTitle" :dismissible="false">
      <template #body>
        <p>{{ m.entry.heldBody(pendingReview?.requestedByName ?? m.entry.someone) }}</p>
      </template>
      <template #footer>
        <UButton :label="m.entry.discardChange" variant="ghost" @click="discardChange" />
        <UButton :label="m.entry.reviewIt" variant="outline" @click="openReview" />
        <UButton :label="m.entry.saveOverReview" color="warning" @click="saveOverReview" />
      </template>
    </UModal>

    <UModal v-model:open="leaveOpen" :title="m.entry.leaveTitle">
      <template #body>
        <p>{{ m.entry.leaveBody }}</p>
      </template>
      <template #footer>
        <UButton :label="m.entry.leaveAnyway" variant="ghost" @click="leaveWithoutSaving" />
        <UButton
          :label="m.entry.keepEditing"
          color="neutral"
          variant="outline"
          @click="leaveOpen = false"
        />
        <UButton :label="m.entry.saveAndLeave" @click="saveAndLeave" />
      </template>
    </UModal>

    <UModal
      v-model:open="mergingOpen"
      :title="m.entry.merge.title(savedByName)"
      :description="m.entry.merge.body(mergedPreview?.conflicts ?? 0)"
      :ui="{ content: 'max-w-5xl' }"
    >
      <template #body>
        <DiffView
          v-if="merging !== null && mergedPreview !== null"
          :original="merging.theirs"
          :modified="mergedPreview.text"
          :original-label="m.entry.merge.theirsLabel(savedByName)"
          :modified-label="m.entry.merge.mineLabel"
        />
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="mergingOpen = false" />
        <UButton
          :label="m.entry.merge.keepTheirs"
          color="neutral"
          variant="outline"
          @click="settle('theirs')"
        />
        <UButton :label="m.entry.merge.keepMine" @click="settle('mine')" />
      </template>
    </UModal>

    <UModal v-model:open="conflictOpen" :title="m.entry.conflictTitle">
      <template #body>
        <p>{{ m.entry.conflictBody }}</p>
      </template>
      <template #footer>
        <UButton :label="m.entry.keepEditing" variant="ghost" @click="conflictOpen = false" />
        <UButton :label="m.entry.loadNewer" color="warning" @click="reloadTheirs" />
      </template>
    </UModal>

    <UModal v-model:open="acknowledgeOpen" :title="m.entry.acknowledgeTitle">
      <template #body>
        <ul class="space-y-2 text-sm">
          <li v-for="(warning, index) in warnings" :key="index">
            <span class="font-mono text-xs text-muted">{{ warning.contract }}</span>
            <p>{{ warning.message }}</p>
            <p class="text-muted">{{ warning.fix }}</p>
          </li>
        </ul>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="acknowledgeOpen = false" />
        <UButton
          :label="pendingAt === undefined ? m.entry.publishAnyway : m.entry.scheduleAnyway"
          color="warning"
          @click="publish(warnings, pendingAt)"
        />
      </template>
    </UModal>

    <UModal
      v-model:open="unpublishOpen"
      :title="entry.status === 'scheduled' ? m.entry.cancelScheduleTitle : m.entry.unpublishTitle"
    >
      <template #body>
        <p v-if="entry.status === 'scheduled'">
          {{ m.entry.notPublishedAt(formatDateTime(entry.scheduledAt ?? '')) }}
        </p>
        <p v-else>{{ m.entry.unpublishBody }}</p>
      </template>
      <template #footer>
        <UButton :label="m.common.keepIt" variant="ghost" @click="unpublishOpen = false" />
        <UButton
          :label="entry.status === 'scheduled' ? m.entry.cancelTheSchedule : m.entry.unpublish"
          color="error"
          @click="unpublish"
        />
      </template>
    </UModal>

    <UModal v-model:open="trashOpen" :title="m.entry.trashTitle">
      <template #body>
        <p>{{ m.entry.trashBody }}</p>
      </template>
      <template #footer>
        <UButton :label="m.common.keepIt" variant="ghost" @click="trashOpen = false" />
        <UButton :label="m.entry.moveToTrash" color="error" @click="trash" />
      </template>
    </UModal>

    <UModal
      v-model:open="scheduleOpen"
      :title="scheduleMode === 'publish' ? m.entry.scheduleTitle : m.entry.unpublishAtTitle"
    >
      <template #body>
        <UFormField
          :label="scheduleMode === 'publish' ? m.entry.publishAt : m.entry.unpublishAt"
          :help="scheduleMode === 'publish' ? m.entry.publishAtHelp : m.entry.unpublishAtHelp"
          :error="scheduleError ?? undefined"
        >
          <UInput v-model="publishAt" type="datetime-local" class="w-full" />
        </UFormField>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="scheduleOpen = false" />
        <UButton
          :label="scheduleMode === 'publish' ? m.entry.schedule : m.entry.unpublishLater"
          :disabled="scheduleError !== null"
          @click="
            scheduleMode === 'publish'
              ? publish([], new Date(publishAt).toISOString())
              : scheduleUnpublish(new Date(publishAt).toISOString())
          "
        />
      </template>
    </UModal>
  </template>
</template>
