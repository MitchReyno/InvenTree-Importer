import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

describe('apply-child-log', () => {
  // Neither matches a redactor shape, so only their registration can hide them.
  const PASSWORD = 'qJ7nX2pL5wR9tB4k'
  const CREDENTIAL = 'Vq83mZt-synthcred-cx1'

  /**
   * Answers every startup with a PostgreSQL ErrorResponse quoting both credentials, so the apply
   * child's first query fails with an error that would print them unless they are registered.
   */
  async function refusingDatabase() {
    const server = createServer((socket) => {
      socket.once('data', () => {
        const fields = Buffer.concat(
          [
            ['S', 'FATAL'],
            ['C', '28P01'],
            ['M', `role refused ${PASSWORD} and ${CREDENTIAL}`],
          ].map(([type, value]) => Buffer.from(`${type}${value}\0`)),
        )
        const body = Buffer.concat([fields, Buffer.from([0])])
        const length = Buffer.alloc(4)
        length.writeInt32BE(body.length + 4)
        socket.end(Buffer.concat([Buffer.from('E'), length, body]))
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return server
  }

  /** A gate whose activation lets the supervisor claim the writer. */
  async function activeGate() {
    const root = await mkdtemp(join(tmpdir(), 'apply-child-log-'))
    await chmod(root, 0o700)
    await writeFile(join(root, 'activation.json'), JSON.stringify({ enabled: true }), {
      mode: 0o600,
    })
    return root
  }

  /** Runs the real supervisor in its own process and returns that process's stderr. */
  async function supervise(env: Record<string, string>, input: Record<string, unknown>) {
    const supervisor = fork(
      fileURLToPath(new URL('../../tests/support/workers/executor-supervisor.ts', import.meta.url)),
      [],
      {
        execArgv: ['--import', 'tsx'],
        env: { PATH: process.env.PATH, ...env },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      },
    )
    let stderr = ''
    supervisor.stderr!.on('data', (bytes: Buffer) => {
      stderr += bytes.toString()
    })
    const closed = once(supervisor, 'close')
    supervisor.send(input)
    const [code] = await closed
    return { code: code as number, stderr }
  }

  test(
    "the supervisor relays the apply child's failure record, with its cause and no credential",
    { timeout: 30_000 },
    async () => {
      const database = await refusingDatabase()
      const gateRoot = await activeGate()
      try {
        const { port } = database.address() as AddressInfo
        const { code, stderr } = await supervise(
          { INTAKE_LOG_LEVEL: 'warn' },
          {
            databaseUrl: `postgres://apply:${PASSWORD}@127.0.0.1:${port}/intake`,
            gateRoot,
            runId: '00000000-0000-4000-8000-000000000001',
            profile: { kind: 'owned-disposable', credential: CREDENTIAL },
          },
        )

        assert.strictEqual(code, 1)
        const lines = stderr.split('\n').filter(Boolean)
        assert.strictEqual(lines.length, 1, stderr)
        const record = JSON.parse(lines[0]!) as Record<string, unknown>
        assert.strictEqual(record.event, 'apply_run_failed')
        assert.strictEqual(record.role, 'apply')
        assert.strictEqual(record.run_id, '00000000-0000-4000-8000-000000000001')
        const cause = (record.error as { cause: Record<string, unknown> }).cause
        assert.strictEqual(cause.code, '28P01')
        assert.match(
          String(cause.message),
          /^role refused \[redacted: [^\]]+\] and \[redacted: [^\]]+\]$/,
        )
        assert.strictEqual(stderr.includes(PASSWORD), false)
        assert.strictEqual(stderr.includes(CREDENTIAL), false)
      } finally {
        database.close()
        await rm(gateRoot, { recursive: true, force: true })
      }
    },
  )

  test(
    'an invalid log level stops the supervisor before it claims the writer',
    { timeout: 30_000 },
    async () => {
      const gateRoot = await activeGate()
      try {
        const { code } = await supervise(
          { INTAKE_LOG_LEVEL: 'loud' },
          {
            databaseUrl: 'postgres://apply@127.0.0.1:1/intake',
            gateRoot,
            runId: '00000000-0000-4000-8000-000000000001',
            profile: { kind: 'owned-disposable', credential: CREDENTIAL },
          },
        )

        assert.strictEqual(code, 1)
        // The claim directory is made only by a claim, so its absence shows none was taken.
        await expect(writeFile(join(gateRoot, 'writer', 'probe'), '')).rejects.toMatchObject({
          code: 'ENOENT',
        })
      } finally {
        await rm(gateRoot, { recursive: true, force: true })
      }
    },
  )
})
