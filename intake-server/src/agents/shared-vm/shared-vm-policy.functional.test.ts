import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { freePort } from '@invimport/test-kit/io'
import { leadSession } from '#test/support/sessions.ts'

useSystemClock()

describe('shared-vm-policy', () => {
  const SELECTION = { provider: 'claude', authentication: 'subscription', model: 'haiku' } as const

  const WORKER_EXIT_TIMEOUT_MS = 20000

  const validOrigins = 'http://127.0.0.1:4330,https://inventory.example.com'

  interface Misconfiguration {
    label: string
    /** The refusal code the worker reports. */
    code: string
    /** Environment overrides, after any files or listeners the case needs. */
    prepare: (
      root: string,
      t: TestHooks,
      fixture: Awaited<ReturnType<typeof processingFixture>>,
    ) => Promise<Record<string, string>>
  }

  const misconfigurations: Misconfiguration[] = [
    {
      label: 'without protected origins',
      code: 'session_agent_configuration_required',
      prepare: async () => ({}),
    },
    {
      label: 'with a bridge port it cannot use',
      code: 'session_agent_configuration_required',
      prepare: async () => ({ INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins, INTAKE_VM_PORT: 'x' }),
    },
    {
      label: 'without its pairing files',
      code: 'session_agent_startup_refused',
      prepare: async () => ({ INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins }),
    },
    {
      label: 'whose pairing CA is not a certificate',
      code: 'session_agent_startup_refused',
      prepare: async (root) => {
        await pairedCertificates(root)
        await writeFile(join(root, 'bench-coordinator', 'ca.pem'), 'not a certificate\n')
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
        }
      },
    },
    {
      label: 'whose bridge port is already in use',
      code: 'session_agent_startup_refused',
      prepare: async (root, t) => {
        await pairedCertificates(root)
        const port = await freePort()
        const holder = createServer()
        holder.listen(port, '127.0.0.1')
        await once(holder, 'listening')
        testCleanup(t).after(() => holder.close())
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_VM_PORT: String(port),
        }
      },
    },
    {
      label: 'without a scheduler database',
      code: 'agent_database_required',
      // Everything else is valid, so the worker would otherwise go on to recover sessions.
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: '',
        }
      },
    },
    {
      label: 'whose scheduler database names another host',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/dbos?host=192.0.2.10',
        }
      },
    },
    {
      label: 'whose scheduler database the driver cannot parse',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/%C3',
        }
      },
    },
    {
      label: 'whose scheduler database has no user',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/dbos',
        }
      },
    },
    {
      label: 'whose scheduler database port is out of range',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://dbos@127.0.0.1/dbos?port=65536',
        }
      },
    },
    {
      label: 'whose scheduler database name decodes to a NUL',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://dbos@127.0.0.1:5432/%00',
        }
      },
    },
    {
      label: 'whose scheduler database options decode to a NUL',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL:
            'postgres://dbos@127.0.0.1:5432/dbos?application_name=bench%00intake',
        }
      },
    },
    {
      label: 'whose scheduler database authority is a socket path',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL:
            'postgres://dbos@%2Ffixture/scheduler_db?host=127.0.0.1',
        }
      },
    },
    {
      label: 'whose scheduler database name is longer than DBOS allows',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: `postgres://bench@127.0.0.1/${'s'.repeat(64)}`,
        }
      },
    },
    {
      label: 'whose scheduler database rejects its credentials',
      code: 'session_agent_startup_refused',
      prepare: async (root, _t, fixture) => {
        await pairedCertificates(root)
        const rejected = new URL(fixture.scheduler.url)
        rejected.password = 'not-the-password'
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: rejected.toString(),
        }
      },
    },
  ]

  for (const misconfiguration of misconfigurations) {
    test(
      `a VM tool worker ${misconfiguration.label} refuses before it recovers retained sessions`,
      { timeout: 60000 },
      async (t) => {
        let worker: ChildProcess | undefined
        // Settles once the worker exits or fails to start, whichever comes first.
        let finished: Promise<{ code: number | null } | { error: Error }> | undefined
        let root: string | undefined
        const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
        // One ordered teardown: the worker is reaped before its database is dropped.
        testCleanup(t).after(async () => {
          if (worker && finished && worker.exitCode === null && worker.signalCode === null) {
            worker.kill('SIGKILL')
            const reaped = await Promise.race([
              finished,
              delay(WORKER_EXIT_TIMEOUT_MS).then(() => undefined),
            ])
            // An unreaped worker keeps its database: dropping it under a live child is worse.
            assert.ok(reaped, 'the worker was not reaped after SIGKILL')
          }
          await fixture.dispose()
          if (root) {
            await rm(root, { recursive: true, force: true })
          }
        })
        const capture = await fixture.seedCapture()
        const { attempt } = await leadSession(fixture, capture, {
          state: 'running',
          profile: { id: 'shared-vm-agent/4', agent: SELECTION, settingsRevision: '1' },
        })
        const stateOf = async () =>
          (
            await fixture.db.pool.query<{ session_state: string }>(
              'SELECT session_state FROM agent_session WHERE attempt_id=$1',
              [attempt],
            )
          ).rows[0]?.session_state
        const before = await stateOf()
        root = await mkdtemp(join(tmpdir(), 'bench-worker-origins-'))
        const stateRoot = join(root, 'state')
        await mkdir(stateRoot, { mode: 0o700 })
        const overrides = await misconfiguration.prepare(root, t, fixture)
        const spawned = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            fileURLToPath(new URL('../session/session-worker-main.ts', import.meta.url)),
          ],
          {
            cwd: fileURLToPath(new URL('../../../', import.meta.url)),
            env: {
              PATH: process.env.PATH,
              HOME: root,
              USER: process.env.USER,
              INTAKE_VM_PAIR: join(root, 'pair'),
              INTAKE_VM_PORT: String(await freePort()),
              INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
              INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
              INTAKE_AGENT_STATE_ROOT: stateRoot,
              INTAKE_ACTOR_ID: fixture.config.actorId,
              INTAKE_TARGET_ID: fixture.config.targetId,
              INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
              INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
              INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
              ...overrides,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        worker = spawned
        finished = new Promise((resolve) => {
          spawned.once('exit', (code) => resolve({ code }))
          spawned.once('error', (error) => resolve({ error }))
        })
        let output = ''
        spawned.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
        const outcome = await Promise.race([
          finished,
          delay(WORKER_EXIT_TIMEOUT_MS).then(() => 'still running' as const),
        ])
        assert.notStrictEqual(
          outcome,
          'still running',
          'the worker did not refuse within its deadline',
        )
        assert.ok(typeof outcome === 'object' && 'code' in outcome, 'the worker did not start')
        assert.strictEqual(outcome.code, 1)
        assert.match(output, new RegExp(`"code":"${misconfiguration.code}"`))
        assert.strictEqual(before, 'running')
        assert.strictEqual(await stateOf(), before)
      },
    )
  }
})
