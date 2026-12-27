import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectionStatusDto } from '@invimport/contracts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import type { LocalDevState, ReadOnlyDevState } from '../state.ts'
import { localCredentials, requireLocalApp, requireLocalWrites } from './local-app.ts'

describe('local-app', () => {
  const DATABASE = `intake_dev_${'a'.repeat(32)}`

  const url = (user: string) => `postgresql://${user}:x@127.0.0.1:55433/${DATABASE}`

  const uuid = (last: number) => `00000000-0000-4000-8000-00000000000${last}`

  function directory() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'qualification-')))
    onTestFinished(() => rmSync(root, { recursive: true }))
    mkdirSync(join(root, 'retained'), { mode: 0o700 })
    return root
  }

  /** app.json as setup keeps it for the local stack, before it is made writable. */
  const stateIn = (root: string): LocalDevState => ({
    version: 3,
    serverId: 'd'.repeat(32),
    instanceId: '1'.repeat(32),
    databaseName: DATABASE,
    identity: { actor: uuid(1), target: uuid(2), context: uuid(3) },
    target: {
      kind: 'local-inventree',
      origin: 'http://127.0.0.1:4320',
      credentialRef: 'local_inventree_dev',
    },
    apiUrl: url('intake_api'),
    processingUrl: url('intake_processing'),
    mediaUrl: url('intake_media'),
    schedulerUrl: url('intake_scheduler'),
    blobRoot: join(root, 'retained/blobs'),
    channelSecret: 'f'.repeat(64),
  })

  type RunnerProfile = ManualRunnerConfig['profile']

  const runnerIn = (root: string, profile: Partial<RunnerProfile>): ManualRunnerConfig => ({
    runnerDatabaseUrl: url('intake_runner'),
    schedulerDatabaseUrl: url('intake_scheduler'),
    applyDatabaseUrl: url('intake_apply'),
    gateRoot: join(root, 'retained/gate'),
    deploymentId: uuid(4),
    profile: {
      kind: 'designated-inventree',
      targetId: uuid(2),
      contextId: uuid(3),
      origin: 'http://127.0.0.1:4320',
      credential: 'inv-2-writer',
      protectedOrigins: ['http://127.0.0.1:4330'],
      effectsCapability: DESIGNATED_FIFTH_EFFECTS_CAPABILITY,
      ...profile,
    },
    mediaBlobRoot: join(root, 'retained/blobs'),
  })

  interface Changes {
    writer?: null
    readOnlyServer?: true
    runner?: Partial<RunnerProfile> | null
    running?: object | null
  }

  /** A running, writable local app's private state, with what a test changes. */
  function app({ writer, readOnlyServer, runner = {}, running = {} }: Changes = {}) {
    const root = directory()
    const keep = (name: string, value: object) =>
      writeFileSync(join(root, name), JSON.stringify(value), { mode: 0o600 })
    const { instanceId: _, ...local } = stateIn(root)
    const elsewhere: ReadOnlyDevState = {
      ...local,
      version: 2,
      target: { kind: 'read-only', origin: 'https://inventory.example', credentialRef: 'x' },
    }
    const writable: LocalDevState = {
      ...stateIn(root),
      writer: {
        runnerUrl: url('intake_runner'),
        applyUrl: url('intake_apply'),
        deploymentId: uuid(4),
        runnerConfigPath: join(root, 'retained/runner.json'),
      },
    }
    if (readOnlyServer) {
      keep('app.json', elsewhere)
    } else {
      keep('app.json', writer === null ? stateIn(root) : writable)
    }
    if (runner) {
      keep('retained/runner.json', runnerIn(root, runner))
    }
    if (running) {
      // As `publishRunning` in `tooling/dev.cjs` writes it.
      keep('running.json', {
        supervisor: 600,
        origin: 'http://127.0.0.1:5173',
        children: [
          { name: 'api', pid: 690, startedAt: 'Mon Dec 28 01:00:00 2026' },
          { name: 'apply', pid: 700, startedAt: 'Mon Dec 28 01:00:01 2026' },
        ],
        ...running,
      })
    }
    return root
  }

  test('a running app that writes to the local stack is taken', async () => {
    assert.deepEqual(await requireLocalApp(app()), {
      origin: 'http://127.0.0.1:5173',
      runnerPid: 700,
    })
  })

  for (const [name, changes, code] of [
    ['is read-only', { writer: null }, 'qualification_refused_app_is_read_only'],
    ['was started read-only again', { runner: null }, 'qualification_refused_app_is_read_only'],
    ['reads another server', { readOnlyServer: true }, 'qualification_refused_not_the_local_stack'],
    [
      'has a runner for another server',
      { runner: { origin: 'https://inventory.example' } },
      'qualification_refused_not_the_local_stack',
    ],
    [
      'writes on an earlier version',
      { runner: { effectsCapability: 'inventree-effects/1' } },
      'qualification_refused_not_on_the_fifth_effects_version',
    ],
    ['isn’t running', { running: null }, 'qualification_needs_a_running_writable_app'],
    ['has no runner', { running: { children: [] } }, 'qualification_needs_a_running_writable_app'],
    [
      'is served elsewhere',
      { running: { origin: 'https://bench.example' } },
      'qualification_refused_app_is_not_local',
    ],
  ] as const) {
    test(`an app that ${name} is refused`, async () => {
      await expect(requireLocalApp(app(changes))).rejects.toThrow(code)
    })
  }

  test('state no app has made yet says an app is needed', async () => {
    await expect(requireLocalApp(directory())).rejects.toThrow(
      'qualification_needs_a_running_writable_app',
    )
  })

  test('the running app must say it writes to the local stack and can reach it', () => {
    type Target = ConnectionStatusDto['target']

    const status = (writes: Target['writes'], state: Target['state'] = 'reachable') =>
      ({ target: { writes, state } }) as ConnectionStatusDto
    requireLocalWrites(status('local_inventree'))
    for (const writes of ['designated_server', 'none', 'owned_test', undefined] as const) {
      assert.throws(
        () => requireLocalWrites(status(writes)),
        'qualification_refused_not_the_local_stack',
      )
    }
    assert.throws(
      () => requireLocalWrites(status('local_inventree', 'unavailable')),
      'qualification_needs_a_reachable_inventree',
    )
  })

  test('the stack’s credentials come from its private file, all or none', async () => {
    const root = directory()
    const env = { INTAKE_DEV_STATE: root }
    const path = join(root, 'inventree-dev.json')
    await expect(localCredentials(env)).rejects.toThrow('local_inventree_not_ready')
    // As `ensureState` and init's token hand-off in `tooling/inventree-dev/lib.cjs` leave it.
    const token = (letter: string) => `inv-2-${letter.repeat(20)}.${letter.repeat(40)}-20261228`
    const tokens = { reader: token('a'), writer: token('b') }
    const state = { version: 1, admin_password: 'c'.repeat(24), initialized: true, tokens }
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 })
    assert.deepEqual(await localCredentials(env), { ...tokens, adminPassword: 'c'.repeat(24) })
    writeFileSync(path, JSON.stringify({ ...state, tokens: null }))
    await expect(localCredentials(env)).rejects.toThrow('local_inventree_not_ready')
    writeFileSync(path, JSON.stringify({ ...state, admin_password: undefined }))
    await expect(localCredentials(env)).rejects.toThrow('local_inventree_not_ready')
  })
})
