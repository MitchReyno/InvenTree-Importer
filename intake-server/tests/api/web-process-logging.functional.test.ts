import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { log } from '#/events/log.ts'
import { startLogCapture } from '#test/support/logs.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { environmentSecrets } from '#/redaction/secrets.ts'

useSystemClock()

describe('web-process-logging', () => {
  const MAIN = fileURLToPath(new URL('../../src/main.ts', import.meta.url))
  const DATABASE_PASSWORD = 'web-process-database-password-7'

  async function freePort() {
    const reservation = createServer()
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    assert(address && typeof address !== 'string')
    await new Promise<void>((resolve) => reservation.close(() => resolve()))
    return address.port
  }

  /** The real web entry point, with stdout and stderr kept apart, reaped however the test ends. */
  function web(t: TestHooks, env: Record<string, string>) {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN], {
      env: {
        PATH: process.env.PATH,
        INTAKE_CREDENTIAL_REF: 'web-logging-fixture',
        INTAKE_DEV_API_KEY: 'fake-process-only',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    testCleanup(t).after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill('SIGKILL')
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))])
      }
    })
    const output = { stdout: '', stderr: '' }
    child.stdout.on('data', (bytes) => (output.stdout += String(bytes)))
    child.stderr.on('data', (bytes) => (output.stderr += String(bytes)))
    return { child, output }
  }

  const records = (text: string) =>
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)

  test(
    'an unknown log level refuses startup with exactly one record',
    { timeout: 70000 },
    async (t) => {
      // An empty assignment is a value too, so it refuses as an unknown one does.
      for (const level of ['loud', '']) {
        const { child, output } = web(t, {
          INTAKE_LOG_LEVEL: level,
          INTAKE_ORIGIN: 'http://127.0.0.1:4399',
        })
        const [code] = await once(child, 'close', { signal: AbortSignal.timeout(30000) })
        assert.strictEqual(code, 1, JSON.stringify(level))
        assert.strictEqual(output.stdout, '')
        const written = records(output.stderr)
        assert.strictEqual(written.length, 1)
        assert.strictEqual(written[0]!.event, 'web_startup_refused')
        assert.strictEqual(written[0]!.code, 'invalid_log_level')
        assert.strictEqual(written[0]!.role, 'web')
      }
    },
  )

  /** Starts the web process at `level`, stops it with SIGTERM, and returns what it wrote. */
  async function drained(t: TestHooks, level: string | undefined) {
    const port = await freePort()
    const { child, output } = web(t, {
      ...(level === undefined ? {} : { INTAKE_LOG_LEVEL: level }),
      // A short key that occurs inside the ready line's fixed text.
      INTAKE_DEV_API_KEY: 'local',
      INTAKE_ORIGIN: `http://127.0.0.1:${port}`,
    })
    const deadline = Date.now() + 30000
    while (!output.stdout.includes('"web_ready"')) {
      assert.strictEqual(child.exitCode, null, `web exited before readiness: ${output.stderr}`)
      assert(Date.now() < deadline, 'web readiness timeout')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    // The ready line is fixed text, unchanged even when a credential collides with it.
    assert.strictEqual(
      output.stdout,
      '{"event":"web_ready","mode":"restricted_local","web":"unavailable"}\n',
    )
    child.kill('SIGTERM')
    const [code] = await once(child, 'close', { signal: AbortSignal.timeout(30000) })
    assert.strictEqual(code, 0)
    return records(output.stderr).map((record) => record.event)
  }

  test(
    'the web process writes web_draining on SIGTERM at the default level and exits 0',
    { timeout: 60000 },
    async (t) => {
      const events = await drained(t, undefined)
      assert.strictEqual(events.filter((event) => event === 'web_draining').length, 1)
    },
  )

  test(
    'the web process at level error writes no info record on SIGTERM and still exits 0',
    { timeout: 60000 },
    async (t) => {
      assert.deepEqual(await drained(t, 'error'), [])
    },
  )

  test(
    'a refused database connection refuses startup with its cause, and never the password',
    { timeout: 60000 },
    async (t) => {
      const port = await freePort()
      const databaseUrl = `postgresql://intake_web:${DATABASE_PASSWORD}@127.0.0.1:${port}/intake`
      const { child, output } = web(t, {
        INTAKE_ORIGIN: `http://127.0.0.1:${await freePort()}`,
        INTAKE_DATABASE_URL: databaseUrl,
      })
      const [code] = await once(child, 'close', { signal: AbortSignal.timeout(45000) })
      assert.strictEqual(code, 1)
      const refused = records(output.stderr).filter(
        (record) => record.event === 'web_startup_refused',
      )
      assert.strictEqual(refused.length, 1, output.stderr)
      const error = refused[0]!.error as ErrorRecord
      assert.strictEqual(error.type, 'WebStartupRefused')
      assert.strictEqual(error.code, refused[0]!.code)
      assert.match(JSON.stringify(error.cause), /ECONNREFUSED/)
      for (const text of [output.stdout, output.stderr]) {
        assert.strictEqual(text.includes(DATABASE_PASSWORD), false)
      }
    },
  )

  test('an error quoting the database URL is written with the password redacted', () => {
    const databaseUrl = `postgresql://intake_web:${DATABASE_PASSWORD}@db.internal:5432/intake`
    const redactor = new LogRedactor(environmentSecrets({ INTAKE_DATABASE_URL: databaseUrl }))
    const captured = startLogCapture({ role: 'web', redactor })
    log.error({
      event: 'web_startup_refused',
      code: 'web_startup_refused',
      error: new Error(`could not connect to ${databaseUrl}`),
    })
    captured.stop()
    const line = captured.lines.join('\n')
    assert.strictEqual(line.includes(DATABASE_PASSWORD), false)
    assert.match(line, /db\.internal/)
    assert.match(line, /\[redacted: /)
  })
})
