import { HollwareError, newId } from '@hollware/core'
import type { Db } from '../db/d1.ts'
import { userHandle } from './secrets.ts'
import {
  addMember,
  addPasskey,
  createSession,
  createUser,
  findInvitation,
  findPasskey,
  passkeysOf,
  redeemInvitation,
  saveChallenge,
  takeChallenge,
  touchPasskey,
  userWithAddress,
  waitingInvitation,
  type Invitation,
} from './store.ts'
import {
  checkAsserted,
  checkCreated,
  creationOptions,
  requestOptions,
  type Asserted,
  type Created,
} from './webauthn.ts'

export interface Ceremony {
  readonly db: Db
  readonly publicUrl: string
  readonly now: Date
}

const SESSION_HOURS = 12

function relyingParty(ceremony: Ceremony) {
  const url = new URL(ceremony.publicUrl)
  return { rpId: url.hostname, origin: url.origin }
}

function refused(message: string, fix: string): HollwareError {
  return new HollwareError('invalid_input', message, fix)
}

const NOT_VALID = refused.bind(
  null,
  'This link is not valid: it was used already, it expired or it was revoked.',
  'Ask an owner or an admin of the site for a new invitation.',
)

async function newcomerAddress(db: Db, invitation: Invitation): Promise<string> {
  if (invitation.email === null) {
    throw refused(
      'This invitation names no email address.',
      'Ask an owner or an admin of the site for a new invitation.',
    )
  }
  if ((await userWithAddress(db, invitation.email)) !== null) {
    throw refused(
      'This address already has an account in this Hollware.',
      'Accept the invitation with the passkey of that account instead of making a new one.',
    )
  }
  return invitation.email
}

async function proved<T>(check: Promise<T>): Promise<T> {
  try {
    return await check
  } catch {
    throw refused('The passkey could not be verified.', 'Try again.')
  }
}

function newPasskey(rpId: string, userId: string, existing: readonly { credentialId: string }[]) {
  return creationOptions({
    rpId,
    rpName: 'Hollware',
    userName: userId,
    userHandle: userHandle(userId),
    exclude: existing.map((passkey) => passkey.credentialId),
  })
}

export async function registrationOptions(ceremony: Ceremony, invitationSecret: string) {
  const invitation = await findInvitation(ceremony.db, invitationSecret, ceremony.now)
  if (invitation === null) throw NOT_VALID()
  if (invitation.userId === null) await newcomerAddress(ceremony.db, invitation)
  const userId = invitation.userId ?? newId('usr')
  const existing =
    invitation.userId === null ? [] : await passkeysOf(ceremony.db, invitation.userId)
  const options = newPasskey(relyingParty(ceremony).rpId, userId, existing)
  const challengeId = await saveChallenge(ceremony.db, {
    challenge: options.challenge,
    purpose: 'register',
    invitationId: invitation.id,
    userId,
    now: ceremony.now,
  })
  return { challengeId, options }
}

export async function verifyRegistration(
  ceremony: Ceremony,
  input: {
    readonly challengeId: string
    readonly response: Created
    readonly name: string
    readonly label: string
  },
): Promise<{ userId: string; session: string }> {
  const challenge = await takeChallenge(ceremony.db, {
    id: input.challengeId,
    purpose: 'register',
    now: ceremony.now,
  })
  if (challenge === null || challenge.invitationId === null || challenge.userId === null) {
    throw refused('The registration expired.', 'Start again from the link.')
  }
  const created = await proved(
    checkCreated(input.response, { ...relyingParty(ceremony), challenge: challenge.challenge }),
  )
  const invitation = await waitingInvitation(ceremony.db, challenge.invitationId, ceremony.now)
  if (invitation === null) throw NOT_VALID()
  const email = invitation.userId === null ? await newcomerAddress(ceremony.db, invitation) : null
  if (!(await redeemInvitation(ceremony.db, invitation.id, ceremony.now))) throw NOT_VALID()
  if (email !== null) {
    await createUser(ceremony.db, {
      id: challenge.userId,
      name: input.name.trim() === '' ? 'Unnamed' : input.name.trim(),
      role: invitation.role,
      site: invitation.site,
      now: ceremony.now,
      email,
      verified: invitation.sentAt !== null,
    })
  }
  await addPasskey(ceremony.db, {
    userId: challenge.userId,
    ...created,
    label: input.label.trim() === '' ? 'Passkey' : input.label.trim(),
    now: ceremony.now,
  })
  const session = await createSession(ceremony.db, {
    userId: challenge.userId,
    now: ceremony.now,
    hours: SESSION_HOURS,
    method: 'passkey',
  })
  return { userId: challenge.userId, session: session.secret }
}

async function assertionOptions(
  ceremony: Ceremony,
  purpose: 'authenticate' | 'accept',
  invitationId: string | null,
) {
  const options = requestOptions(relyingParty(ceremony).rpId)
  const challengeId = await saveChallenge(ceremony.db, {
    challenge: options.challenge,
    purpose,
    invitationId,
    userId: null,
    now: ceremony.now,
  })
  return { challengeId, options }
}

async function assertedPerson(
  ceremony: Ceremony,
  purpose: 'authenticate' | 'accept',
  input: { readonly challengeId: string; readonly response: Asserted },
): Promise<{ userId: string; invitationId: string | null }> {
  const challenge = await takeChallenge(ceremony.db, {
    id: input.challengeId,
    purpose,
    now: ceremony.now,
  })
  if (challenge === null) throw refused('The sign-in expired.', 'Sign in again.')
  const passkey = await findPasskey(ceremony.db, input.response.id)
  if (passkey === null) {
    throw refused('This passkey is not one of this Hollware.', 'Use a passkey you registered here.')
  }
  const { counter } = await proved(
    checkAsserted(
      input.response,
      { ...relyingParty(ceremony), challenge: challenge.challenge },
      passkey,
    ),
  )
  await touchPasskey(ceremony.db, passkey.id, counter, ceremony.now)
  return { userId: passkey.userId, invitationId: challenge.invitationId }
}

async function sessionOf(ceremony: Ceremony, userId: string) {
  const session = await createSession(ceremony.db, {
    userId,
    now: ceremony.now,
    hours: SESSION_HOURS,
    method: 'passkey',
  })
  return { userId, session: session.secret }
}

export async function authenticationOptions(ceremony: Ceremony) {
  return assertionOptions(ceremony, 'authenticate', null)
}

export async function verifyAuthentication(
  ceremony: Ceremony,
  input: { readonly challengeId: string; readonly response: Asserted },
): Promise<{ userId: string; session: string }> {
  const { userId } = await assertedPerson(ceremony, 'authenticate', input)
  return sessionOf(ceremony, userId)
}

export async function acceptanceOptions(ceremony: Ceremony, invitationSecret: string) {
  const invitation = await findInvitation(ceremony.db, invitationSecret, ceremony.now)
  if (invitation === null) throw NOT_VALID()
  return assertionOptions(ceremony, 'accept', invitation.id)
}

export async function verifyAcceptance(
  ceremony: Ceremony,
  input: { readonly challengeId: string; readonly response: Asserted },
): Promise<{ userId: string; session: string; site: string }> {
  const { userId, invitationId } = await assertedPerson(ceremony, 'accept', input)
  const invitation =
    invitationId === null ? null : await waitingInvitation(ceremony.db, invitationId, ceremony.now)
  if (invitation === null) throw NOT_VALID()
  if (invitation.userId !== null && invitation.userId !== userId) {
    throw refused(
      'This link is for another person of this Hollware.',
      'Use the passkey of the person the invitation names, or ask for an invitation of your own.',
    )
  }
  if (!(await redeemInvitation(ceremony.db, invitation.id, ceremony.now))) throw NOT_VALID()
  await addMember(ceremony.db, {
    site: invitation.site,
    userId,
    role: invitation.role,
    now: ceremony.now,
  })
  return { ...(await sessionOf(ceremony, userId)), site: invitation.site }
}

export async function enrollmentOptions(ceremony: Ceremony, userId: string) {
  const existing = await passkeysOf(ceremony.db, userId)
  const options = newPasskey(relyingParty(ceremony).rpId, userId, existing)
  const challengeId = await saveChallenge(ceremony.db, {
    challenge: options.challenge,
    purpose: 'enroll',
    invitationId: null,
    userId,
    now: ceremony.now,
  })
  return { challengeId, options }
}

export async function verifyEnrollment(
  ceremony: Ceremony,
  userId: string,
  input: {
    readonly challengeId: string
    readonly response: Created
    readonly label: string
  },
): Promise<{ id: string }> {
  const challenge = await takeChallenge(ceremony.db, {
    id: input.challengeId,
    purpose: 'enroll',
    now: ceremony.now,
  })
  if (challenge === null || challenge.userId !== userId) {
    throw refused('Adding the passkey expired.', 'Start again.')
  }
  const created = await proved(
    checkCreated(input.response, { ...relyingParty(ceremony), challenge: challenge.challenge }),
  )
  return {
    id: await addPasskey(ceremony.db, {
      userId,
      ...created,
      label: input.label.trim() === '' ? 'Passkey' : input.label.trim().slice(0, 100),
      now: ceremony.now,
    }),
  }
}
