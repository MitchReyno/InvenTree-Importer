import { randomBytes } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import type { Pool } from 'pg'
import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { AccessContext } from './context.ts'
import { sessionKeys } from './keys.ts'
import { ProviderError, type IdentityProvider } from './provider.ts'
import { authenticate, revokeTokens } from './sessions.service.ts'

useSystemClock()

describe('sessions', () => {
  const context = (provider: Partial<IdentityProvider>): AccessContext => ({
    // Reaching the database would throw.
    pool: {} as Pool,
    provider: provider as IdentityProvider,
    keys: sessionKeys(randomBytes(32)),
    publicOrigins: [],
    owner: {
      operatorId: 'operator',
      issuer: 'https://inventree.example/o',
      clientId: 'c',
      subject: '7',
      targetId: 'target',
      targetContextId: 'context',
    },
  })

  test('a browser with no session cookie is signed out without asking the database', async () => {
    assert.isUndefined(await authenticate(context({}), undefined))
  })

  test('a failed revocation is logged and never fails a sign-out', async (t) => {
    const logs = captureLogs(t)
    const revoke = () => Promise.reject(new ProviderError('provider_unreachable', 'ECONNREFUSED'))
    await revokeTokens(context({ revoke }), 'refresh-token')
    assert.deepStrictEqual(
      logs.records.map(({ event, level }) => ({ event, level })),
      [{ event: 'sign_in_revocation_failed', level: 'warn' }],
    )
    assert.notInclude(logs.lines.join(''), 'refresh-token')
  })
})
