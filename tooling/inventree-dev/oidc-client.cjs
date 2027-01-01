// A browser and an OAuth2 client for the local InvenTree, used by sign-in-check.cjs.
const { createHash, createHmac, createPublicKey, randomBytes, verify } = require('node:crypto')
const { ORIGIN, REDIRECT_URIS } = require('./lib.cjs')

const ISSUER = `${ORIGIN}/o`
const REDIRECT_URI = REDIRECT_URIS[0]
/** What the app asks for: it only reads who the user is and which roles they have. */
const APP_SCOPE = 'openid g:read'
const REQUEST_TIMEOUT_MS = 20_000
const TOTP_STEP_SECONDS = 30
const CONSENT_FIELD = /name="allow"/
const MAX_REDIRECTS = 5

const base64url = (bytes) => Buffer.from(bytes).toString('base64url')

function pkce() {
  const verifier = base64url(randomBytes(32))
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) }
}

/** RFC 6238 with the SHA-1, six-digit, 30-second form InvenTree's authenticator apps use. */
function totp(secret, nowMs = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const character of secret.replace(/=+$/, '')) {
    bits += alphabet.indexOf(character).toString(2).padStart(5, '0')
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS)))
  const digest = createHmac('sha1', key).update(counter).digest()
  const offset = digest[digest.length - 1] & 0xf
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

function decodeHtml(text) {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

/** The hidden fields of InvenTree's consent form, or undefined when the page isn't that form. */
const RETURN_PAGE = /<meta name="bench-intake" content="sign-in-return"/

function consentFields(html) {
  if (!CONSENT_FIELD.test(html)) return undefined
  const fields = {}
  for (const [input] of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = /name="([^"]*)"/.exec(input)?.[1]
    if (name) fields[name] = decodeHtml(/value="([^"]*)"/.exec(input)?.[1] ?? '')
  }
  return fields
}

/** Verifies an RS256 ID token against the provider's published keys and returns its claims. */
function verifiedClaims(idToken, jwks) {
  const [header, payload, signature] = idToken.split('.')
  const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url'))
  const jwk = jwks.keys.find((key) => key.kid === kid)
  if (alg !== 'RS256' || !jwk) return undefined
  const key = createPublicKey({ key: jwk, format: 'jwk' })
  const signed = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    key,
    Buffer.from(signature, 'base64url'),
  )
  return signed ? JSON.parse(Buffer.from(payload, 'base64url')) : undefined
}

function send(url, options = {}) {
  return fetch(new URL(url, ORIGIN), {
    redirect: 'manual',
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/** One browser: keeps cookies, and stops before leaving InvenTree. */
class Browser {
  #cookies = new Map()

  async request(url, { headers = {}, ...options } = {}) {
    const cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    const response = await send(url, {
      ...options,
      headers: {
        ...headers,
        ...(cookie ? { cookie } : {}),
        referer: ORIGIN,
        'x-csrftoken': this.#cookies.get('csrftoken') ?? '',
      },
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair.indexOf('=')
      this.#cookies.set(pair.slice(0, at), pair.slice(at + 1))
    }
    return response
  }

  json(url, method, body) {
    return this.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  /** Signs in on InvenTree's own pages, through the API they use. */
  async signIn(username, password, recoveryCode) {
    await this.request('/api/auth/v1/config')
    const response = await this.json('/api/auth/v1/auth/login', 'POST', { username, password })
    if (response.status !== 401 || !recoveryCode) return response.status
    await this.json('/api/auth/v1/auth/2fa/authenticate', 'POST', { code: recoveryCode })
    // InvenTree then asks whether to trust this browser.
    return (await this.json('/api/auth/v1/auth/2fa/trust', 'POST', { trust: false })).status
  }

  async signOut() {
    return (await this.request('/api/auth/v1/auth/session', { method: 'DELETE' })).status
  }
}

/** Follows one authorization request to where the user ends: the app, a form, or InvenTree. */
async function authorize(browser, client, { prompt, allow = true } = {}) {
  const attempt = {
    ...pkce(),
    state: base64url(randomBytes(16)),
    nonce: base64url(randomBytes(16)),
  }
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
    scope: APP_SCOPE,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: attempt.challenge,
    code_challenge_method: 'S256',
    ...(prompt ? { prompt } : {}),
  })
  let response = await browser.request(`/o/authorize/?${query}`)
  let consented = false
  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    if (response.status === 200) {
      const html = await response.text()
      // The stack's proxy answered, to bring the user back after a login.
      if (RETURN_PAGE.test(html)) return { ...attempt, end: 'return page', consented }
      const fields = consentFields(html)
      if (!fields || consented) return { ...attempt, end: 'page', consented }
      if (!allow) return { ...attempt, end: 'consent', consented }
      consented = true
      response = await browser.request(`/o/authorize/?${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...fields, allow: 'Authorize' }),
      })
      continue
    }
    const location = response.headers.get('location')
    if (!location) return { ...attempt, end: `status ${response.status}`, consented }
    const target = new URL(location, ORIGIN)
    if (location.startsWith(REDIRECT_URI)) {
      return {
        ...attempt,
        end: target.searchParams.get('error') ?? 'code',
        code: target.searchParams.get('code'),
        returnedState: target.searchParams.get('state'),
        consented,
      }
    }
    if (target.pathname === '/web' || target.pathname.startsWith('/web/')) {
      return { ...attempt, end: 'web app', consented }
    }
    response = await browser.request(location)
  }
  return { ...attempt, end: 'too many redirects', consented }
}

async function tokenRequest(client, fields, secret = client.client_secret) {
  const response = await send('/o/token/', {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams(fields),
  })
  return { status: response.status, body: await response.json().catch(() => ({})) }
}

function redeem(client, attempt, overrides = {}) {
  return tokenRequest(client, {
    grant_type: 'authorization_code',
    code: attempt.code ?? '',
    redirect_uri: REDIRECT_URI,
    code_verifier: attempt.verifier,
    ...overrides,
  })
}

const refresh = (client, token) =>
  tokenRequest(client, { grant_type: 'refresh_token', refresh_token: token })

function revoke(client, token) {
  return send('/o/revoke_token/', {
    method: 'POST',
    body: new URLSearchParams({
      token,
      client_id: client.client_id,
      client_secret: client.client_secret,
    }),
  })
}

async function api(token, path) {
  const response = await send(path, { headers: { authorization: `Bearer ${token}` } })
  return { status: response.status, body: await response.json().catch(() => undefined) }
}

module.exports = {
  APP_SCOPE,
  Browser,
  ISSUER,
  REDIRECT_URI,
  api,
  authorize,
  consentFields,
  pkce,
  redeem,
  refresh,
  revoke,
  send,
  tokenRequest,
  totp,
  verifiedClaims,
}
