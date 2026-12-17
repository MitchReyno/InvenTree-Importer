import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HISTORY_HEADER } from '@invimport/contracts'
import { freePort } from '@invimport/test-kit/io'
import { captureProcess } from '#test/support/capture-process.ts'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('inventory-credential-process', () => {
  const PLANTED = 'planted-replacement-0123456789abcdef'

  test('a replaced token is used by the running server and again after a restart, and never leaves it', async (t) => {
    const parent = await mkdtemp(join(tmpdir(), 'intake-secrets-'))
    testCleanup(t).after(() => rm(parent, { recursive: true, force: true }))
    const h = await captureProcess(await freePort(), {
      env: { INTAKE_SECRETS_DIR: join(parent, 'secrets') },
      acceptedToken: PLANTED,
    })
    const bodies: string[] = []

    async function call(path: string, init: RequestInit = {}) {
      const response = await fetch(h.origin + path, init)
      const body = await response.text()
      bodies.push(body)
      return { status: response.status, json: () => JSON.parse(body) as Record<string, unknown> }
    }

    async function status() {
      const deadline = Date.now() + 5000
      do {
        const read = await call('/api/v1/connection-status')
        const target = read.json().target as Record<string, unknown>
        if (target.freshness === 'fresh') {
          return target
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      } while (Date.now() < deadline)
      throw new Error('scoped_observation_missing')
    }

    try {
      let bootstrap = await h.start()
      let csrf = bootstrap.csrf_token
      const command = (method: string, body?: unknown) =>
        call('/api/v1/inventory-credential', {
          method,
          headers: {
            origin: h.origin,
            ...clientLevel,
            [HISTORY_HEADER]: bootstrap.history_id,
            'x-intake-csrf': csrf,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })

      // The environment token is refused, so the saved one is what makes reads work.
      const before = await status()
      assert.strictEqual(before.failure_code, 'unauthorized')
      assert.strictEqual(before.credential_source, 'environment')

      const refused = await command('PUT', { token: 'not-the-accepted-token' })
      assert.strictEqual(refused.status, 422)
      const saved = await command('PUT', { token: PLANTED })
      assert.strictEqual(saved.status, 200)
      assert.strictEqual(saved.json().credential_source, 'saved')
      const after = await status()
      assert.strictEqual(after.state, 'reachable')
      assert.strictEqual(after.credential_source, 'saved')

      await h.stop()
      bootstrap = await h.start()
      csrf = bootstrap.csrf_token
      const restarted = await status()
      assert.strictEqual(restarted.state, 'reachable')
      assert.strictEqual(restarted.credential_source, 'saved')
      assert.strictEqual(h.authorizations.at(-1), `Token ${PLANTED}`)

      // Every other surface the browser reads.
      await call('/api/v1/bootstrap')
      await call('/api/v1/readiness')
      await call('/api/v1/connection-status/check', {
        method: 'POST',
        headers: {
          origin: h.origin,
          ...clientLevel,
          [HISTORY_HEADER]: bootstrap.history_id,
          'x-intake-csrf': csrf,
        },
      })
      await call('/api/v1/not-a-route')
      await call('/api/v1/inventory-credential', {
        method: 'PUT',
        headers: {
          origin: h.origin,
          ...clientLevel,
          [HISTORY_HEADER]: bootstrap.history_id,
          'x-intake-csrf': csrf,
          'content-type': 'application/json',
        },
        body: `{"token":"${PLANTED} broken`,
      })

      const reverted = await command('DELETE')
      assert.strictEqual(reverted.json().credential_source, 'environment')
      assert.strictEqual((await status()).failure_code, 'unauthorized')

      for (const body of bodies) {
        assert.ok(!body.includes(PLANTED), body.slice(0, 200))
      }
      assert.ok(!h.logs().includes(PLANTED))
    } finally {
      await h.dispose()
    }
  })
})
