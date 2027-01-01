// Checks that the local InvenTree's experimental OAuth2/OIDC provider still does what signing in to
// the app relies on. Run it against a new InvenTree version before relying on that version. The
// app's own sign-in code isn't used here.
//
// It changes only the two sign-in accounts and the app's client, and puts them back. It leaves
// InvenTree's "Enforce MFA" setting alone, because changing it signs every user out. It touches
// no inventory. One check makes InvenTree fail on purpose, which adds an entry to its error log.
const {
  APP_SCOPE,
  Browser,
  ISSUER,
  REDIRECT_URI,
  api,
  authorize,
  redeem,
  refresh,
  revoke,
  send,
  tokenRequest,
  totp,
  verifiedClaims,
} = require('./oidc-client.cjs')

const OWNER = 'intake-owner'
const LIMITED = 'intake-limited'

/** Collects results: a check compares, a note only records. */
function report(log) {
  const failed = []
  return {
    failed,
    heading: (text) => log(`\n${text}`),
    note: (name, observed) => log(`  note  ${name}: ${observed}`),
    check(name, expected, observed) {
      const same = JSON.stringify(expected) === JSON.stringify(observed)
      if (!same) failed.push(name)
      log(
        same
          ? `  ok    ${name}: ${JSON.stringify(observed)}`
          : `  FAIL  ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`,
      )
    },
  }
}

function administrator(state) {
  const authorization = `Basic ${Buffer.from(`admin:${state.admin_password}`).toString('base64')}`
  return async (path, method = 'GET', body = undefined) => {
    const response = await send(path, {
      method,
      headers: { authorization, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok) throw new Error(`sign_in_check_setup_failed`)
    return response.json()
  }
}

/** The accounts and settings the checks change, and how to put them back. */
async function fixtures(ctx, state) {
  const admin = administrator(state)
  const users = await admin('/api/user/')
  const groups = await admin('/api/user/group/')
  const pkOf = (list, key, value) => (list.results ?? list).find((row) => row[key] === value)?.pk
  const owner = pkOf(users, 'username', OWNER)
  const writers = pkOf(groups, 'name', 'intake-writers')
  const readers = pkOf(groups, 'name', 'intake-readers')
  const setOwner = (change) => admin(`/api/user/${owner}/`, 'PATCH', change)
  const skipConsent = (value) =>
    ctx.query(
      'UPDATE oauth2_provider_application SET skip_authorization = $1 WHERE client_id = $2',
      {
        database: 'inventree',
        values: [value, state.sign_in.client_id],
      },
    )
  const removeAuthenticators = () =>
    ctx.query('DELETE FROM mfa_authenticator WHERE user_id = $1', {
      database: 'inventree',
      values: [owner],
    })
  return {
    owner,
    readers,
    setOwner,
    skipConsent,
    async restore() {
      const results = await Promise.allSettled([
        setOwner({ is_active: true, group_ids: [writers] }),
        skipConsent(false),
        removeAuthenticators(),
      ])
      if (results.some((result) => result.status === 'rejected')) {
        throw new Error('sign_in_check_restore_failed')
      }
    },
  }
}

async function signInChecks({ check, heading, note }, state, setup) {
  const client = state.sign_in
  heading('Discovery')
  const discovery = await (await send('/o/.well-known/openid-configuration')).json()
  check('issuer', ISSUER, discovery.issuer)
  check('RS256 is offered', true, discovery.id_token_signing_alg_values_supported.includes('RS256'))
  const jwks = await (await send('/o/.well-known/jwks.json')).json()

  heading('Starting signed out of InvenTree')
  const browser = new Browser()
  const signedOut = await authorize(browser, client)
  // The proxy's page, which goes on to the request once the user is logged in.
  check('an ordinary request ends at', 'return page', signedOut.end)
  const otherLogin = await browser.request('/accounts/login/?next=/part/1/')
  // When this fails, InvenTree keeps the way back. See whether the proxy's page can go.
  check('another login drops its way back', '/web', otherLogin.headers.get('location'))
  check('prompt=none', 'status 500', (await authorize(browser, client, { prompt: 'none' })).end)
  check('signing in on InvenTree', 200, await browser.signIn(OWNER, client.owner_password))

  heading('A second request, signed in')
  const attempt = await authorize(browser, client)
  check('returns to the app with', 'code', attempt.end)
  check('state is returned', true, attempt.returnedState === attempt.state)
  check('consent is asked', true, attempt.consented)
  const again = await authorize(browser, client, { allow: false })
  check('consent is asked again next time', 'consent', again.end)

  heading('Token exchange')
  const { status, body: tokens } = await redeem(client, attempt)
  check('exchange', 200, status)
  check('granted scope', APP_SCOPE, tokens.scope)
  note('access token lifetime in seconds', tokens.expires_in)
  const claims = verifiedClaims(tokens.id_token, jwks)
  check('ID token signature', true, Boolean(claims))
  check('ID token issuer', ISSUER, claims.iss)
  check('ID token audience', true, [claims.aud].flat().includes(client.client_id))
  check('ID token nonce', true, claims.nonce === attempt.nonce)
  const me = await api(tokens.access_token, '/api/user/me/')
  check('identity read', 200, me.status)
  check('ID token subject is the user ID', String(me.body.pk), claims.sub)
  check('the account is the owner', setup.owner, me.body.pk)
  // Before 1.7.0 InvenTree ignored scopes (GHSA-m4r7-7rrj-gfm2).
  const stock = await api(tokens.access_token, '/api/stock/?limit=1')
  check('a read outside the token’s scopes is refused', 403, stock.status)
  check('a used code is refused', 'invalid_grant', (await redeem(client, attempt)).body.error)

  const wrongVerifier = await redeem(client, await authorize(browser, client), {
    code_verifier: 'x'.repeat(43),
  })
  check('a wrong PKCE verifier is refused', 'invalid_grant', wrongVerifier.body.error)
  const wrongSecret = await tokenRequest(
    client,
    { grant_type: 'refresh_token', refresh_token: tokens.refresh_token },
    'wrong',
  )
  check('a wrong client secret is refused', 'invalid_client', wrongSecret.body.error)
  const elsewhere = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: `${REDIRECT_URI}/elsewhere`,
    scope: APP_SCOPE,
  })
  const unregistered = await browser.request(`/o/authorize/?${elsewhere}`)
  check('an unregistered return address is refused', 400, unregistered.status)

  await setup.skipConsent(true)
  check('skip_authorization skips consent', false, (await authorize(browser, client)).consented)
  await setup.skipConsent(false)
  return browser
}

/** A fresh pair of tokens for the signed-in browser. */
async function tokensFor(browser, client) {
  const { status, body } = await redeem(client, await authorize(browser, client))
  if (status !== 200) throw new Error('sign_in_check_no_tokens')
  return body
}

async function refreshChecks({ check, heading }, state, browser) {
  const client = state.sign_in
  const works = async (token) => (await api(token, '/api/user/me/')).status
  heading('Refresh and revocation')
  const first = await tokensFor(browser, client)
  const second = await refresh(client, first.refresh_token)
  check('refresh', 200, second.status)
  check('the refresh token rotates', true, second.body.refresh_token !== first.refresh_token)
  check('scopes are kept', first.scope, second.body.scope)
  check('the old access token stops working', 401, await works(first.access_token))
  check('the new access token works', 200, await works(second.body.access_token))
  const reused = await refresh(client, first.refresh_token)
  check('a spent refresh token is refused', 'invalid_grant', reused.body.error)
  check('the current pair survives that', 200, await works(second.body.access_token))

  check('revoking the refresh token', 200, (await revoke(client, second.body.refresh_token)).status)
  check('its access token stops working', 401, await works(second.body.access_token))
}

async function accountChecks({ check, heading, note }, state, setup, browser) {
  const client = state.sign_in
  const roles = async (token) => {
    const { status, body } = await api(token, '/api/user/me/roles/')
    return { status, stock: body?.roles?.stock ?? null }
  }
  heading('Changes to the account while tokens are live')
  const tokens = await tokensFor(browser, client)
  const before = await roles(tokens.access_token)
  check('the owner starts with the writer role', true, before.stock?.includes('add'))
  await setup.setOwner({ group_ids: [setup.readers] })
  check(
    'roles after a role is removed',
    { status: 200, stock: ['view'] },
    await roles(tokens.access_token),
  )
  await setup.restore()

  await setup.setOwner({ is_active: false })
  // InvenTree answers instead of refusing, so the app must read no roles as no access.
  check(
    'roles for a deactivated user',
    { status: 200, stock: null },
    await roles(tokens.access_token),
  )
  await setup.restore()

  heading('Using another account')
  note('signing out of InvenTree', await browser.signOut())
  check('the next request ends at', 'return page', (await authorize(browser, client)).end)
  await browser.signIn(LIMITED, client.limited_password)
  const other = await tokensFor(browser, client)
  const me = await api(other.access_token, '/api/user/me/')
  check('signing in as someone else', LIMITED, me.body.username)
}

async function mfaChecks({ check, heading }, state) {
  const client = state.sign_in
  heading('An account with a second factor')
  const enrolling = new Browser()
  await enrolling.signIn(OWNER, client.owner_password)
  const offer = await enrolling.request('/api/auth/v1/account/authenticators/totp')
  const { secret } = (await offer.json()).meta
  const enrolled = await enrolling.json('/api/auth/v1/account/authenticators/totp', 'POST', {
    code: totp(secret),
  })
  check('setting up an authenticator', 200, enrolled.status)
  const codes = await enrolling.request('/api/auth/v1/account/authenticators/recovery-codes')
  const [recoveryCode] = (await codes.json()).data.unused_codes

  const halfway = new Browser()
  check('the password alone', 401, await halfway.signIn(OWNER, client.owner_password))
  check('it ends at', 'return page', (await authorize(halfway, client)).end)
  const complete = new Browser()
  check(
    'password and second factor',
    200,
    await complete.signIn(OWNER, client.owner_password, recoveryCode),
  )
  const attempt = await authorize(complete, client)
  check('returns to the app with', 'code', attempt.end)
  const tokens = await redeem(client, attempt)
  const me = await api(tokens.body.access_token, '/api/user/me/roles/')
  check('identity reads with the token', 200, me.status)
}

/** Runs every check and returns the names of those that failed. */
async function checkSignIn(ctx, state) {
  const results = report(ctx.log)
  const setup = await fixtures(ctx, state)
  // An interrupted run may have left a change behind.
  await setup.restore()
  try {
    const browser = await signInChecks(results, state, setup)
    await refreshChecks(results, state, browser)
    await accountChecks(results, state, setup, browser)
    await mfaChecks(results, state)
  } finally {
    await setup.restore()
  }
  return results.failed
}

module.exports = { checkSignIn, report }
