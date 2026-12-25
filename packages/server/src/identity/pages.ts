import { IMPLIED, isScope } from '@hollware/core'

const STYLE = `:root{color-scheme:dark;--bg:#0e0c0a;--card:#17140f;--fg:#f2ede4;--muted:#9e968a;--line:rgb(255 255 255/.1);--accent:#f0a93b;--on-accent:#0e0c0a;--mark:#f0a93b;--danger:#e5675c}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:2rem 1rem;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:2rem}
.brand{display:flex;align-items:center;gap:.6rem;margin-bottom:1.75rem;font-weight:700;letter-spacing:-.045em}.brand svg{width:auto;height:26px}
h1{font-size:1.4rem;line-height:1.25;letter-spacing:-.02em;margin:0 0 .5rem}p{color:var(--muted);margin:.5rem 0}strong{color:var(--fg)}
label{display:block;margin:1rem 0 .35rem;font-size:.9rem;font-weight:500}fieldset label,form>label:has(input[type=checkbox]){font-weight:400;display:flex;align-items:center;gap:.5rem;margin:.5rem 0}
input{width:100%;padding:.6rem .75rem;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px}input:focus{outline:2px solid var(--accent);outline-offset:1px}
label input{width:auto;margin:0}fieldset{border:1px solid var(--line);border-radius:8px;margin:1rem 0;padding:.5rem .9rem}legend{color:var(--muted);font-size:.85rem;padding:0 .3rem}
code{font:.82em ui-monospace,'SF Mono',Menlo,monospace;color:var(--muted)}
button{margin-top:1.25rem;padding:.6rem 1rem;font:inherit;font-weight:500;cursor:pointer;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg)}
button:not([value=deny]){background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
a.provider{display:block;padding:.6rem 1rem;border:1px solid var(--line);border-radius:8px;color:var(--fg);text-decoration:none;font-weight:500;text-align:center}a.provider:hover{border-color:var(--accent)}
[role=alert]{color:var(--danger)}`

export const STYLE_HASH = 'sha256-u0shKx0v4fxh1huafZzNU3gS3MbqPuIYXZoEfNQYUhY='

export const PAGE_ISOLATION: Readonly<Record<string, string>> = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
}

const BRAND = `<div class="brand"><svg viewBox="0 0 204 243" aria-hidden="true"><path fill="var(--mark)" fill-rule="evenodd" d="M109.3 17.8c-7.4 7.2-10.8 18-8.4 26.9 1.4 5.2 7.6 13.1 13.3 17 25.5 17.3 35.6 26.4 44.6 40.3 8.9 13.8 14.9 35.1 13.7 48.5-2.1 22.1-9.5 38.7-23.9 53.1-10.8 10.7-22.3 17.5-35.7 20.9-8.7 2.3-8.9 1.9-1.4-3.1 8.1-5.2 12.3-9.1 17-15.4 5.4-7.4 8.4-16.6 4.2-13.2-3 2.5-15 8.2-17.2 8.2-1.3 0-3.8 1.5-5.8 3.5-4.4 4.4-6.3 4.4-8.1 0-.5-1.17-1-2.33-1.5-3.5-2.97 0-5.93 0-8.9 0-2.93 0-5.87 0-8.8 0-.57 1.17-1.13 2.33-1.7 3.5-.9 1.9-2.2 3.5-2.8 3.5-.7 0-2.9-1.8-4.9-4-2.1-2.3-4.6-4-5.9-4-3 0-14.1-4.7-16.7-7.1-2.8-2.6-3.7-2.4-2.9 .8 2.3 9.5 14.4 22.5 26.8 29 4.5 2.3 1.8 2.8-5 .8-24.4-7.1-45.8-28.3-51.7-51.2-2-7.5-2-21-.2-28 3.2-11.8 14.6-27 24.7-32.9 3-1.7 9.2-5.3 13.8-8 4.5-2.7 9.9-6.4 11.8-8.3 1.2-1.17 2.4-2.33 3.6-3.5-.23 1.6-.47 3.2-.7 4.8-.4 2.6-1.9 7.7-3.2 11.4-6.8 17.9-3 30 10.9 34.7 4 1.3 4.9 1.3 8.3-.1 2.2-.9 5.8-3.4 8.2-5.7 7.3-7.1 8.9-17.3 5.2-33.2-2.6-10.9-7.2-20-15.4-30-8.1-9.8-10.1-15.2-9.3-24.2 1.3-13.5 14-27.6 30.1-33.3 7.6-2.7 8.3-2.4 3.9 1.8zM137.2 151.8c-5.9 9.1-12.8 15-28 24.1-8.3 5-8.9 5.6-7.1 7.8 4.1 4.9 18.9 7.3 27.1 4.4 9-3 15.8-13.9 15.8-25.1 0-4.9-2.4-14.5-3.9-15.5-.5-.2-2.3 1.6-3.9 4.3zM41.2 155.2c-2.6 7.5-2.7 9.7-.6 16.7 2.6 8.9 10.9 16.2 20.2 17.7 8.3 1.3 20.2-3.3 20.2-7.9 0-.7-1.7-2.1-3.7-3.1-8.7-4.1-22.5-14.8-26.9-20.8-2.4-3.3-4.4-6.6-4.4-7.4 0-.8-.6-1.4-1.3-1.4-.7 0-2.3 2.8-3.5 6.2z"/></svg>hollware</div>`

const POST = `async function post(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) throw new Error(data.message + ' ' + (data.fix ?? ''))
  return data
}
function fail(error) { document.getElementById('error').textContent = error.message }`

const ICONS = `<link rel="icon" href="/admin/favicon.ico" sizes="32x32">
<link rel="icon" type="image/svg+xml" href="/admin/favicon.svg">
<link rel="apple-touch-icon" href="/admin/apple-touch-icon.png">`

function page(title: string, nonce: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Hollware</title>
<style>${STYLE}</style>
${ICONS}
</head>
<body>
<main>
${BRAND}
<h1>${title}</h1>
${body}
<p id="error" role="alert"></p>
</main>
<script nonce="${nonce}">${POST}
${script}</script>
</body>
</html>
`
}

export function invitationOf(hash: string, search: string): string {
  return (
    new URLSearchParams(hash.replace(/^#/, '')).get('invitation') ??
    new URLSearchParams(search).get('invitation') ??
    ''
  )
}

export function setupPage(nonce: string): string {
  return page(
    'Set up your passkey',
    nonce,
    `<p>A passkey lets you into this Hollware with your device's lock: no password.</p>
<form id="form">
<label for="name">Your name</label><input id="name" name="name" autocomplete="name">
<label for="label">This device</label><input id="label" name="label" value="Passkey">
<button type="submit">Create the passkey</button>
</form>
<p>Already in this Hollware for another site? Accept with the passkey you have.</p>
<button id="accept" type="button">Accept with my passkey</button>`,
    `const invitationOf = ${invitationOf.toString()}
document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    const invitation = invitationOf(location.hash, location.search)
    const { challengeId, options } = await post('/auth/register/options', { invitation })
    const credential = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })
    await post('/auth/register/verify', { challengeId, response: credential.toJSON(), name: document.getElementById('name').value, label: document.getElementById('label').value })
    location.href = '/admin/'
  } catch (error) { fail(error) }
})
document.getElementById('accept').addEventListener('click', async () => {
  try {
    const invitation = invitationOf(location.hash, location.search)
    const { challengeId, options } = await post('/auth/accept/options', { invitation })
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })
    await post('/auth/accept/verify', { challengeId, response: credential.toJSON() })
    location.href = '/admin/'
  } catch (error) { fail(error) }
})`,
  )
}

export function sameOriginTarget(target: string | null, origin: string): string {
  if (target === null) return '/admin/'
  try {
    const url = new URL(target, origin)
    return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : '/admin/'
  } catch {
    return '/admin/'
  }
}

export interface SignInView {
  readonly providers: readonly { readonly id: string; readonly name: string }[]
  readonly passkeys: boolean
  readonly returnTo: string | null
}

export function federateLink(id: string, returnTo: string | null): string {
  const query = returnTo === null ? '' : `?return_to=${encodeURIComponent(returnTo)}`
  return `/auth/federate/${encodeURIComponent(id)}${query}`
}

export function signInPage(nonce: string, view: SignInView): string {
  const links = view.providers
    .map(
      (provider) =>
        `<p><a class="provider" href="${escapeHtml(federateLink(provider.id, view.returnTo))}">Continue with ${escapeHtml(provider.name)}</a></p>`,
    )
    .join('\n')
  const passkey = view.passkeys
    ? '<button id="signin" type="button">Sign in with a passkey</button>'
    : ''
  const intro = view.passkeys
    ? view.providers.length === 0
      ? '<p>Sign in to this Hollware with your passkey.</p>'
      : '<p>Sign in to this Hollware with your account, or with a passkey.</p>'
    : '<p>Sign in to this Hollware with your account.</p>'
  return page(
    'Sign in',
    nonce,
    `${intro}
${links}
${passkey}`,
    view.passkeys
      ? `const sameOriginTarget = ${sameOriginTarget.toString()}
document.getElementById('signin').addEventListener('click', async () => {
  try {
    const { challengeId, options } = await post('/auth/signin/options', {})
    const credential = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })
    await post('/auth/signin/verify', { challengeId, response: credential.toJSON() })
    location.href = sameOriginTarget(new URLSearchParams(location.search).get('return_to'), location.origin)
  } catch (error) { fail(error) }
})`
      : '',
  )
}

export function pageHeaders(nonce: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src '${STYLE_HASH}'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...PAGE_ISOLATION,
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

const SCOPE_WORDS: Readonly<Record<string, string>> = {
  'content:read': 'Read the content, drafts included',
  'content:write': 'Write drafts, changesets, menus, layouts and media',
  'content:publish': 'Publish and unpublish',
  'schema:admin': 'Change the site settings and its people, versions, analytics and webhooks',
  'site:owner': 'Delete the site, read its backups and name its owners',
  'review:read': 'Read the reviews',
  'review:comment': 'Comment on reviews',
  'entries:write': 'Write entries',
  'changesets:write': 'Write changesets',
  'menus:manage': 'Change the menus',
  'layouts:manage': 'Change the recipes and layouts',
  'media:write': 'Upload and edit media',
  'versions:manage': 'Manage content versions',
  'analytics:manage': 'Connect and read analytics',
  'webhooks:manage': 'Make webhook secrets',
}

function heldBy(scope: string): string {
  const held = isScope(scope) ? (IMPLIED[scope] ?? []) : []
  return held.length === 0
    ? ''
    : `, which holds ${held.map((one) => `<code>${one}</code>`).join(' ')}`
}

export interface ConsentView {
  readonly clientName: string
  readonly clientDomain?: string | undefined
  readonly redirectHost: string
  readonly redirectIsLoopback: boolean
  readonly person: string
  readonly scopes: readonly string[]
  readonly sites: readonly string[]
  readonly handle: string
}

export function consentPage(view: ConsentView): string {
  const name = escapeHtml(view.clientName)
  const origin =
    view.clientDomain === undefined
      ? '<p>This app registered itself: its name is not verified.</p>'
      : `<p>Published by <strong>${escapeHtml(view.clientDomain)}</strong>.</p>`
  const loopback = view.redirectIsLoopback
    ? '<p><strong>This sends access to an app on this computer.</strong> Continue only if you just started to connect it.</p>'
    : ''
  const sites =
    view.sites.length === 1
      ? `<input type="hidden" name="site" value="${escapeHtml(view.sites[0] ?? '')}">`
      : `<fieldset><legend>For the site</legend>${view.sites
          .map(
            (site, index) =>
              `<label><input type="radio" name="site" value="${escapeHtml(site)}"${index === 0 ? ' checked' : ''}> ${escapeHtml(site)}</label>`,
          )
          .join('\n')}</fieldset>`
  const scopes = view.scopes
    .map(
      (scope) =>
        `<label><input type="checkbox" name="scope" value="${escapeHtml(scope)}" checked> ${escapeHtml(SCOPE_WORDS[scope] ?? scope)} <code>${escapeHtml(scope)}</code>${heldBy(scope)}</label>`,
    )
    .join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Allow ${name} · Hollware</title>
<style>${STYLE}</style>
${ICONS}
</head>
<body>
<main>
${BRAND}
<h1>Allow ${name} to use this Hollware?</h1>
${origin}
<p>Signed in as <strong>${escapeHtml(view.person)}</strong>. Access goes to <strong>${escapeHtml(view.redirectHost)}</strong>.</p>
${loopback}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(view.handle)}">
${sites}
${scopes}
<p><button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></p>
</form>
</main>
</body>
</html>
`
}

export function messagePage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Hollware</title>
<style>${STYLE}</style>
${ICONS}
</head>
<body>
<main>
${BRAND}
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
</main>
</body>
</html>
`
}

export function plainPageHeaders(): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': `default-src 'none'; style-src '${STYLE_HASH}'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...PAGE_ISOLATION,
  }
}
