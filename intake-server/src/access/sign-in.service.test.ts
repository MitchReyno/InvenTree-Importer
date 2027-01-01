import { randomBytes } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import type { Pool } from 'pg'
import { processRedactor } from '#/redaction/secrets.ts'
import { captureLogs } from '#test/support/logs.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { AccessContext } from './context.ts'
import { sessionKeys } from './keys.ts'
import { ProviderError, type IdentityProvider } from './provider.ts'
import { completeSignIn, startSignIn } from './sign-in.service.ts'

useSystemClock()

describe('sign-in', () => {
  const origin = 'http://127.0.0.1:4310'
  const context = (provider: Partial<IdentityProvider>): AccessContext => ({
    // Reaching the database would throw.
    pool: {} as Pool,
    provider: provider as IdentityProvider,
    keys: sessionKeys(randomBytes(32)),
    publicOrigins: [origin],
    owner: {
      operatorId: 'operator',
      issuer: 'https://inventree.example/o',
      clientId: 'c',
      subject: '7',
      targetId: 'target',
      targetContextId: 'context',
    },
  })

  test('nothing is stored for a sign-in InvenTree can’t take', async () => {
    const down = new ProviderError('provider_unreachable', 'ECONNREFUSED')
    const authorizationUrl = () => Promise.reject(down)
    const request = { publicOrigin: origin, returnPath: '/', browser: undefined }
    await expect(startSignIn(context({ authorizationUrl }), request)).rejects.toBe(down)
  })

  test('a callback with no state or no browser value is refused without a lookup', async (t) => {
    const logs = captureLogs(t)
    const browser = 'b'.repeat(43)
    for (const request of [
      { query: '', browser },
      { query: '?code=abcdefgh', browser },
      { query: '?code=abcdefgh&state=s', browser: undefined },
    ]) {
      assert.deepStrictEqual(
        await completeSignIn(
          context({}),
          { publicOrigin: origin, sessionId: undefined, ...request },
          () => assert.fail('nothing to revoke'),
        ),
        { kind: 'refused', reason: 'failed' },
      )
    }
    assert.deepStrictEqual([...new Set(logs.records.map(({ reason }) => reason))], ['no_attempt'])
    assert.strictEqual(processRedactor().redact('abcdefgh'), 'abcdefgh')
  })
})
