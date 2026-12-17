import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

describe('startup', () => {
  test(
    'actual web entry point restarts with stable development attribution and a rotated CSRF token',
    { timeout: 75000 },
    async () => {
      const reservation = createServer()
      reservation.listen(0, '127.0.0.1')
      await once(reservation, 'listening')
      const address = reservation.address()
      assert(address && typeof address !== 'string')
      const port = address.port
      await new Promise<void>((resolve) => reservation.close(() => resolve()))
      const origin = `http://127.0.0.1:${port}`
      async function boot() {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', fileURLToPath(new URL('../../src/main.ts', import.meta.url))],
          {
            env: {
              PATH: process.env.PATH,
              INTAKE_ORIGIN: origin,
              INTAKE_ACTOR_ID: '00000000-0000-4000-8000-000000000009',
              INTAKE_CREDENTIAL_REF: 'restart-fixture',
              INTAKE_DEV_API_KEY: 'fake-process-only',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        let output = ''
        child.stdout.on('data', (value) => {
          output += String(value)
        })
        child.stderr.on('data', (value) => {
          output += String(value)
        })
        try {
          const deadline = Date.now() + 30000
          const ready = () =>
            output.split('\n').some((line) => {
              try {
                return JSON.parse(line).event === 'web_ready'
              } catch {
                return false
              }
            })
          while (!ready()) {
            assert.strictEqual(child.exitCode, null, 'web process exited before readiness')
            assert(Date.now() < deadline, 'web process readiness timeout')
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          const response = await fetch(`${origin}/api/v1/bootstrap`, {
            signal: AbortSignal.timeout(2000),
          })
          assert.strictEqual(response.status, 200)
          // Without a database the header says nothing can be saved; the body keeps its old shape.
          assert.strictEqual(response.headers.get('x-intake-history'), 'none')
          const body = await response.json()
          assert.strictEqual('history_id' in body, false)
          assert.strictEqual(body.actor_id, '00000000-0000-4000-8000-000000000009')
          assert.strictEqual(body.target_id, '00000000-0000-4000-8000-000000000002')
          assert.strictEqual(body.target_context_id, '00000000-0000-4000-8000-000000000003')
          assert.strictEqual(body.status, 'configured')
          assert.strictEqual(body.mutation_enabled, false)
          assert.match(body.csrf_token, /^[0-9a-f]{64}$/)
          assert(!JSON.stringify(body).includes('fake-process-only'))
          return body
        } finally {
          if (child.exitCode === null && child.signalCode === null) {
            const exited = once(child, 'exit')
            child.kill('SIGTERM')
            await exited
          }
        }
      }
      const first = await boot(),
        second = await boot()
      assert.notStrictEqual(first.csrf_token, second.csrf_token)
    },
  )
})
