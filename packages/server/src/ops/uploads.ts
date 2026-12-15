import { MAX_ASSET_BYTES, MULTIPART_PART_BYTES, newId, UPLOAD_HOURS } from '@hollware/core'
import type { Media, UploadRow } from '../ports.ts'
import { actorOf } from './actor.ts'
import {
  adoptUpload,
  assetView,
  CUT_SHORT,
  isCutShort,
  NO_BUCKET,
  refused,
  tooBigForSite,
  uploadKey,
  type Described,
  type Streamed,
  type UploadOutput,
} from './assets.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export interface StartedUpload {
  readonly outcome: 'started'
  readonly upload: {
    readonly id: string
    readonly partBytes: number
    readonly parts: number
    readonly expiresAt: string
  }
}

export interface UploadedPart {
  readonly outcome: 'uploaded'
  readonly part: number
  readonly etag: string
}

type Refused = ReturnType<typeof refused>
type Unavailable = { readonly outcome: 'unavailable'; readonly problem: typeof NO_BUCKET }

const NO_UPLOAD = refused(
  'There is no upload of that id in this site: it was finished, aborted, or it expired.',
  'Start the upload again with POST /v1/uploads.',
  404,
)

const BUSY = refused(
  'This upload is being finished by another request.',
  'Wait for that request to answer, then start the upload again if it failed.',
  409,
)

const MAX_OPEN_UPLOADS = 10

const TOO_MANY = refused(
  `You have ${MAX_OPEN_UPLOADS} uploads open in this site, the most one person may have.`,
  'Complete or abort one with POST /v1/uploads/<id>/complete or DELETE /v1/uploads/<id>, then start this one.',
  429,
)

export const CLAIM_MINUTES = 15

const partsOf = (bytes: number, partBytes: number) => Math.ceil(bytes / partBytes)

const lengthOfPart = (upload: UploadRow, part: number) =>
  part < partsOf(upload.bytes, upload.partBytes)
    ? upload.partBytes
    : upload.bytes - upload.partBytes * (partsOf(upload.bytes, upload.partBytes) - 1)

async function ownUpload(
  media: Media,
  context: OperationContext,
  id: string,
): Promise<UploadRow | typeof BUSY | null> {
  const upload = await media.uploads.byId(context.site.key, id)
  if (upload === null || upload.createdBy !== actorOf(context).userId) return null
  if (upload.claimedAt !== null) return BUSY
  return upload.expiresAt > context.clock.now().toISOString() ? upload : null
}

interface UploadTerms {
  readonly partBytes: number
  readonly minutes: number
  readonly tokenHash: string | null
  readonly sha256: string | null
}

const IN_PARTS: UploadTerms = {
  partBytes: MULTIPART_PART_BYTES,
  minutes: UPLOAD_HOURS * 60,
  tokenHash: null,
  sha256: null,
}

export async function startUpload(
  input: Described & { readonly bytes: number },
  context: OperationContext,
  terms: UploadTerms = IN_PARTS,
): Promise<StartedUpload | Refused | Unavailable> {
  const media = context.media ?? null
  if (media === null) return { outcome: 'unavailable', problem: NO_BUCKET }
  const most = Math.max(context.site.media.maxBytes, MAX_ASSET_BYTES)
  if (input.bytes > most) return tooBigForSite(input.bytes, context.site.media.maxBytes)
  const site = context.site.key
  const key = uploadKey(site, crypto.randomUUID())
  const multipartId = await media.files.startParts(key)
  const now = context.clock.now()
  const upload: UploadRow = {
    id: newId('upl'),
    site,
    key,
    multipartId,
    filename: input.filename,
    alt: input.alt,
    bytes: input.bytes,
    partBytes: terms.partBytes,
    createdBy: actorOf(context).userId,
    expiresAt: new Date(now.getTime() + terms.minutes * 60_000).toISOString(),
    claimedAt: null,
    createdAt: now.toISOString(),
    tokenHash: terms.tokenHash,
    sha256: terms.sha256,
    etags: {},
  }
  if (!(await media.uploads.insert(upload, MAX_OPEN_UPLOADS))) {
    await media.files.abortParts(key, multipartId)
    return TOO_MANY
  }
  return {
    outcome: 'started',
    upload: {
      id: upload.id,
      partBytes: upload.partBytes,
      parts: partsOf(upload.bytes, upload.partBytes),
      expiresAt: upload.expiresAt,
    },
  }
}

export async function uploadPart(
  id: string,
  part: number,
  streamed: Streamed,
  context: OperationContext,
): Promise<UploadedPart | Refused | Unavailable> {
  const media = context.media ?? null
  if (media === null) {
    await streamed.body.cancel()
    return { outcome: 'unavailable', problem: NO_BUCKET }
  }
  const upload = await ownUpload(media, context, id)
  if (upload === null || 'outcome' in upload) {
    await streamed.body.cancel()
    return upload ?? NO_UPLOAD
  }
  const parts = partsOf(upload.bytes, upload.partBytes)
  if (!Number.isSafeInteger(part) || part < 1 || part > parts) {
    await streamed.body.cancel()
    return refused(
      `Part ${part} is not one of this upload: it has parts 1 to ${parts}.`,
      'Send the parts numbered from 1, each of partBytes bytes but the last.',
      400,
    )
  }
  const length = lengthOfPart(upload, part)
  if (streamed.length !== length) {
    await streamed.body.cancel()
    return refused(
      `Part ${part} is ${streamed.length} bytes, and this upload expects ${length}.`,
      'Send each part of partBytes bytes, and the last with what remains of the file.',
      400,
    )
  }
  try {
    const etag = await media.files.putPart(
      upload.key,
      upload.multipartId,
      part,
      streamed.body,
      length,
    )
    return { outcome: 'uploaded', part, etag }
  } catch (error) {
    if (isCutShort(error)) return CUT_SHORT
    throw error
  }
}

export async function finishUpload(
  id: string,
  parts: readonly { readonly part: number; readonly etag: string }[],
  context: OperationContext,
): Promise<UploadOutput | Refused> {
  const media = context.media ?? null
  if (media === null) return { outcome: 'unavailable', problem: NO_BUCKET }
  const upload = await ownUpload(media, context, id)
  if (upload === null || 'outcome' in upload) return upload ?? NO_UPLOAD
  const expected = partsOf(upload.bytes, upload.partBytes)
  const numbers = parts.map(({ part }) => part).sort((a, b) => a - b)
  if (numbers.length !== expected || numbers.some((part, at) => part !== at + 1)) {
    return refused(
      `The upload has ${expected} parts, and the list names ${numbers.length === 0 ? 'none' : numbers.join(', ')}.`,
      'List every part once, with the etag its PUT answered.',
      400,
    )
  }
  return completeParts(media, context, upload, parts)
}

async function completeParts(
  media: Media,
  context: OperationContext,
  upload: UploadRow,
  parts: readonly { readonly part: number; readonly etag: string }[],
): Promise<UploadOutput | Refused> {
  if (!(await media.uploads.claim(upload.site, upload.id, context.clock.now().toISOString()))) {
    return BUSY
  }
  try {
    await media.files.finishParts(upload.key, upload.multipartId, parts)
  } catch (error) {
    await media.uploads.release(upload.site, upload.id)
    throw error
  }
  try {
    if (upload.sha256 !== null && (await media.files.sha256(upload.key)) !== upload.sha256) {
      return refused(
        `The file is not the one request_upload was given: its SHA-256 is not ${upload.sha256}. Nothing was kept.`,
        'Upload the file again with request_upload, with the sha256 of the file you send.',
        400,
      )
    }
    return await adoptUpload(media, context, upload, upload.key, upload.bytes)
  } finally {
    await media.files.delete(upload.key)
    await media.uploads.delete(upload.site, upload.id)
  }
}

export const URL_PART_BYTES = 10 * 1024 * 1024

export const URL_MINUTES = 60

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')

const sha256Hex = async (text: string) =>
  hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

const tokenOf = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

async function tokenMatches(token: string, tokenHash: string): Promise<boolean> {
  const given = new TextEncoder().encode(await sha256Hex(token))
  const kept = new TextEncoder().encode(tokenHash)
  return given.length === kept.length && crypto.subtle.timingSafeEqual(given, kept)
}

const isPast = (upload: UploadRow, now: Date) => now.toISOString() > upload.expiresAt

const EXPIRED = refused(
  `The upload expired: its URLs take parts for ${URL_MINUTES} minutes.`,
  'Start it again with request_upload.',
  410,
)

const partsListOf = (upload: UploadRow) =>
  Array.from({ length: partsOf(upload.bytes, upload.partBytes) }, (_, index) => ({
    part: index + 1,
    bytes: lengthOfPart(upload, index + 1),
  }))

export const requestUpload: OperationHandler<'request_upload'> = async (input, context) => {
  const media = context.media ?? null
  if (media === null) return { outcome: 'unavailable', problem: NO_BUCKET }
  if (input.sha256 !== undefined) {
    const existing = await media.catalog.bySha256(context.site.key, input.sha256)
    if (existing !== null) return { outcome: 'exists', asset: assetView(existing, media) }
  }
  const token = tokenOf()
  const started = await startUpload(input, context, {
    partBytes: URL_PART_BYTES,
    minutes: URL_MINUTES,
    tokenHash: await sha256Hex(token),
    sha256: input.sha256 ?? null,
  })
  if (started.outcome !== 'started') return started
  const upload = await media.uploads.byId(context.site.key, started.upload.id)
  if (upload === null) throw new Error(`No upload ${started.upload.id} after it was started`)
  const base = new URL(`../uploads/${context.site.key}/${upload.id}/`, media.baseUrl)
  const parts = partsListOf(upload)
  return {
    outcome: 'ready',
    upload: { id: upload.id, parts, expiresAt: upload.expiresAt },
    urls: parts.map(({ part }) => `${base.href}${part}?token=${token}`),
  }
}

export async function putPartByToken(
  media: Media,
  now: Date,
  address: { readonly site: string; readonly id: string; readonly part: number },
  token: string,
  streamed: Streamed,
): Promise<UploadedPart | Refused> {
  const upload = await media.uploads.byId(address.site, address.id)
  if (
    upload === null ||
    upload.tokenHash === null ||
    !(await tokenMatches(token, upload.tokenHash))
  ) {
    await streamed.body.cancel()
    return NO_UPLOAD
  }
  const refusal = isPast(upload, now)
    ? EXPIRED
    : upload.claimedAt !== null
      ? BUSY
      : wrongPart(upload, address.part, streamed.length)
  if (refusal !== null) {
    await streamed.body.cancel()
    return refusal
  }
  try {
    const etag = await media.files.putPart(
      upload.key,
      upload.multipartId,
      address.part,
      streamed.body,
      streamed.length,
    )
    if (!(await media.uploads.recordEtag(upload.site, upload.id, address.part, etag))) return BUSY
    return { outcome: 'uploaded', part: address.part, etag }
  } catch (error) {
    if (isCutShort(error)) return CUT_SHORT
    throw error
  }
}

function wrongPart(upload: UploadRow, part: number, length: number): Refused | null {
  const parts = partsOf(upload.bytes, upload.partBytes)
  if (!Number.isSafeInteger(part) || part < 1 || part > parts) {
    return refused(
      `Part ${part} is not one of this upload: it has parts 1 to ${parts}.`,
      'PUT each part to the URL request_upload gave it.',
      400,
    )
  }
  const expected = lengthOfPart(upload, part)
  if (length !== expected) {
    return refused(
      `Part ${part} is ${length} bytes, and this upload expects ${expected}.`,
      'PUT each part with the bytes request_upload gave it, in order of the file.',
      400,
    )
  }
  return null
}

export const completeUpload: OperationHandler<'complete_upload'> = async (input, context) => {
  const media = context.media ?? null
  if (media === null) return { outcome: 'unavailable', problem: NO_BUCKET }
  const upload = await media.uploads.byId(context.site.key, input.id)
  if (upload === null || upload.tokenHash === null) return NO_UPLOAD
  if (upload.createdBy !== actorOf(context).userId) return NO_UPLOAD
  if (isPast(upload, context.clock.now())) return EXPIRED
  if (upload.claimedAt !== null) return BUSY
  const parts = partsListOf(upload).map(({ part }) => ({
    part,
    etag: Object.hasOwn(upload.etags, String(part)) ? (upload.etags[String(part)] ?? '') : '',
  }))
  const missing = parts.filter(({ etag }) => etag === '').map(({ part }) => part)
  if (missing.length > 0) {
    return refused(
      `The upload is missing ${missing.length === 1 ? 'part' : 'parts'} ${missing.join(', ')} of ${parts.length}.`,
      'PUT each missing part to its URL, then complete the upload again.',
      400,
    )
  }
  return completeParts(media, context, upload, parts)
}

export async function abortUpload(
  id: string,
  context: OperationContext,
): Promise<{ readonly outcome: 'aborted' } | Refused | Unavailable> {
  const media = context.media ?? null
  if (media === null) return { outcome: 'unavailable', problem: NO_BUCKET }
  const upload = await ownUpload(media, context, id)
  if (upload === null || 'outcome' in upload) return upload ?? NO_UPLOAD
  await media.files.abortParts(upload.key, upload.multipartId)
  await media.uploads.delete(upload.site, upload.id)
  return { outcome: 'aborted' }
}

export async function abortExpiredUploads(media: Media, site: string, now: Date): Promise<number> {
  const stale = new Date(now.getTime() - CLAIM_MINUTES * 60_000).toISOString()
  const expired = await media.uploads.expired(site, now.toISOString(), stale)
  for (const upload of expired) {
    await media.files.abortParts(upload.key, upload.multipartId).catch(() => undefined)
    await media.files.delete(upload.key)
    await media.uploads.delete(site, upload.id)
  }
  return expired.length
}
