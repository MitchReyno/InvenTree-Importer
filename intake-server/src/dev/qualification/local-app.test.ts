import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectionStatusDto } from '@invimport/contracts'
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

  const PROFILE = { origin: 'http://127.0.0.1:4320', capability: 'inventree-effects/2' }

  /** A running, writable local app's private state, with what a test changes. */
  function app(
    changes: { writer?: null; target?: object; profile?: object; running?: object | null } = {},
  ) {
    const root = directory()
    const keep = (name: string, value: object) =>
      writeFileSync(join(root, name), JSON.stringify(value), { mode: 0o600 })
    const writer = {
      runnerUrl: url('intake_runner'),
      applyUrl: url('intake_apply'),
      deploymentId: uuid(4),
      runnerConfigPath: join(root, 'retained/runner.json'),
    }
    keep('app.json', {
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
      ...(changes.writer === null ? {} : { writer }),
      ...changes.target,
    })
    keep('retained/runner.json', { profile: { ...PROFILE, ...changes.profile } })
    if (changes.running !== null) {
      keep('running.json', {
        origin: 'http://127.0.0.1:5173',
        children: [{ name: 'apply', pid: 700 }],
        ...changes.running,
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
    [
      'reads another server',
      {
        target: {
          version: 2,
          writer: undefined,
          instanceId: undefined,
          target: { kind: 'read-only', origin: 'https://inventory.example', credentialRef: 'x' },
        },
      },
      'qualification_refused_not_the_local_stack',
    ],
    [
      'has a runner for another server',
      { profile: { origin: 'https://inventory.example' } },
      'qualification_refused_not_the_local_stack',
    ],
    [
      'writes on an earlier version',
      { profile: { capability: 'inventree-effects/1' } },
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
    const status = (writes: string, state = 'reachable') =>
      ({ target: { writes, state } }) as ConnectionStatusDto
    requireLocalWrites(status('local_inventree'))
    for (const writes of ['designated_server', 'none', 'owned_fake']) {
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
    const state = { tokens: { reader: 'r', writer: 'w' }, admin_password: 'p' }
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 })
    assert.deepEqual(await localCredentials(env), { reader: 'r', writer: 'w', adminPassword: 'p' })
    writeFileSync(path, JSON.stringify({ ...state, tokens: null }))
    await expect(localCredentials(env)).rejects.toThrow('local_inventree_not_ready')
  })
})
