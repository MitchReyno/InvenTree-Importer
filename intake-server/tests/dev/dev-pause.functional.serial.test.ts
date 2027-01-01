import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HISTORY_HEADER } from '@invimport/contracts'
import { freePort, until } from '@invimport/test-kit/io'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('dev-pause', () => {
  const repository = fileURLToPath(new URL('../../../', import.meta.url))

  test(
    'batches are wiped while pnpm dev runs, which pauses for it and starts again by itself',
    { timeout: 180_000 },
    async () => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      assert.match(process.env.INTAKE_MEDIA_DECODER_IMAGE ?? '', /^sha256:[a-f0-9]{64}$/)
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'dev-pause-')))
      const root = join(directory, 'app')
      const port = await freePort()
      const origin = `http://127.0.0.1:${port}`
      const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        INTAKE_ENV_FILE: '',
        INTAKE_APP_STATE: root,
        INTAKE_DEV_PORT: String(port),
        INTAKE_DEV_ADMIN_URL: process.env.INTAKE_TEST_ADMIN_URL,
        INTAKE_MEDIA_DECODER_IMAGE: process.env.INTAKE_MEDIA_DECODER_IMAGE,
      }

      function launch(script: string, ...args: string[]) {
        const child = spawn(process.execPath, [script, ...args], {
          cwd: repository,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        for (const stream of [child.stdout, child.stderr]) {
          stream.on('data', (bytes) => {
            output += bytes.toString()
          })
        }
        const closed = once(child, 'close')
        return { child, closed, output: () => output }
      }

      const app = launch('tooling/dev.cjs')

      async function readyTimes(count: number) {
        await until(
          `ready ${count}`,
          async () => {
            assert.strictEqual(app.child.exitCode, null, app.output())
            return app.output().split('Development app ready:').length - 1
          },
          (times) => times === count,
          { timeoutMs: 75_000 },
        )
      }

      async function signIn() {
        const bootstrap = await (
          await fetch(`${origin}/api/v1/bootstrap`, { headers: { origin, ...clientLevel } })
        ).json()
        return async (path: string, body?: unknown) => {
          const response = await fetch(`${origin}/api/v1${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              origin,
              'content-type': 'application/json',
              ...clientLevel,
              [HISTORY_HEADER]: bootstrap.history_id,
              'x-intake-csrf': bootstrap.csrf_token,
              'idempotency-key': randomUUID(),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          })
          return { status: response.status, value: await response.json() }
        }
      }

      const record = async () =>
        JSON.parse(await readFile(join(root, 'running.json'), 'utf8')) as {
          supervisor: number
          pause: string
        }

      try {
        await readyTimes(1)
        const before = await signIn()
        const created = await before('/batches', { title: 'To be wiped', note: 'Controlled.' })
        assert.strictEqual(created.status, 201, JSON.stringify(created.value))

        const preview = launch('tooling/dev/wipe-batches.cjs')
        assert.strictEqual((await preview.closed)[0], 0, preview.output())
        assert.match(preview.output(), /With --write it pauses, then starts again/)
        assert.strictEqual((await before(`/batches/${created.value.id}`)).status, 200)

        const wipe = launch('tooling/dev/wipe-batches.cjs', '--write')
        assert.strictEqual((await wipe.closed)[0], 0, wipe.output() + app.output())
        assert.match(wipe.output(), /Pausing pnpm dev[^]*Removed the batches/)

        await readyTimes(2)
        const after = await signIn()
        assert.strictEqual((await after(`/batches/${created.value.id}`)).status, 404)
        const next = await after('/batches', { title: 'After the wipe', note: 'Controlled.' })
        assert.strictEqual(next.status, 201, JSON.stringify(next.value))
        const running = await record()
        assert.strictEqual(running.supervisor, app.child.pid)

        // Ctrl-C while a command still holds the pause ends it, and it doesn't start again.
        const command = connect(running.pause)
        command.write('pause\n')
        const [answer] = await once(command, 'data')
        assert.strictEqual(answer.toString(), 'paused\n')
        app.child.kill('SIGINT')
        assert.strictEqual((await app.closed)[0], 0, app.output())
        assert.strictEqual(app.output().split('Development app ready:').length - 1, 2)
      } finally {
        if (app.child.exitCode === null && app.child.signalCode === null) {
          app.child.kill('SIGTERM')
          assert.strictEqual((await app.closed)[0], 0, app.output())
        }
      }
    },
  )
})
