import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  activateEffectsDeployment,
  effectsRunnerConfigNames,
  publicationStep,
  RUNTIME_PRIVILEGES,
} from './effects-activation.service.ts'

useSystemClock()

const TARGET = testId('b', 1)
const PROFILE = {
  kind: 'owned-disposable',
  origin: 'http://127.0.0.1:4311',
  protectedOrigins: ['https://protected.invalid'],
  effectsCapability: 'owned-fake-effects/2',
  targetId: TARGET,
  contextId: testId('b', 2),
  credential: 'synthetic-writer',
}

/** An earlier runner whose database hangs up on every login, and a pool that grants its locks. */
async function earlierRunner(
  t: TestHooks,
  { profile = {}, extra = {}, held = true, identity = () => [] as unknown[] } = {},
) {
  let logins = 0
  const server = createServer((socket) => {
    logins += 1
    socket.on('error', () => undefined)
    socket.destroy()
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const dir = await mkdtemp(join(tmpdir(), 'activation-'))
  testCleanup(t).after(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const url = (role: string) =>
    `postgresql://intake_${role}:secret@127.0.0.1:${(server.address() as AddressInfo).port}/intake_dev`
  const config = {
    runnerDatabaseUrl: url('runner'),
    schedulerDatabaseUrl: url('scheduler'),
    applyDatabaseUrl: url('apply'),
    gateRoot: '/private/gate',
    deploymentId: testId('b', 3),
    profile: { ...PROFILE, ...profile },
    ...extra,
  }
  const runnerConfigPath = join(dir, 'runner.json')
  await writeFile(runnerConfigPath, JSON.stringify(config), { mode: 0o600 })
  const fake = fakePool([
    { match: 'AS held', reply: () => [{ held }] },
    { match: 'SELECT pg_advisory_lock', reply: identity },
    { match: 'pg_advisory_unlock_all', reply: () => [] },
  ])
  const activate = (enabled = true) =>
    activateEffectsDeployment(fake.pool, { runnerConfigPath, actorId: testId('b', 4) }, { enabled })
  return { ...fake, dir, activate, logins: () => logins }
}

describe('effects-activation.service', () => {
  describe('an activation', () => {
    test('is refused before any query when disabled, or for a runner it cannot succeed', async (t) => {
      const disabled = await earlierRunner(t)
      await expect(disabled.activate(false)).rejects.toThrow('effects_activation_disabled')
      assert.lengthOf(disabled.queries, 0)

      for (const change of [
        { extra: { verifyOnly: true } },
        { profile: { effectsCapability: 'owned-fake-effects/3' } },
        { profile: { effectsCapability: undefined } },
        {
          profile: {
            kind: 'designated-inventree',
            origin: 'https://inventory.example',
            effectsCapability: 'inventree-effects/1',
          },
        },
      ]) {
        const { activate, queries } = await earlierRunner(t, change)
        await expect(activate(), JSON.stringify(change)).rejects.toThrow(
          'effects_activation_runner_refused',
        )
        assert.lengthOf(queries, 0)
      }
    })

    test('does not wait for another one of the same target', async (t) => {
      const { activate, queries, releases, logins } = await earlierRunner(t, { held: false })

      await expect(activate()).rejects.toThrow('effects_activation_in_progress')

      assert.deepEqual(
        queries.map(({ values }) => values),
        [[`bench-effects-activation:${TARGET}`]],
      )
      assert.deepEqual(releases, [{ client: 0, discarded: undefined }])
      assert.strictEqual(logins(), 0)
    })

    test('writes nothing when the runner’s own database cannot be reached', async (t) => {
      const { activate, dir, queries, releases, logins } = await earlierRunner(t)

      await expect(activate()).rejects.toThrow('effects_runner_database_unreachable')

      assert.strictEqual(logins(), 1)
      assert.deepEqual(await readdir(dir), ['runner.json'])
      assert.match(queries.at(-1)!.text, /pg_advisory_unlock_all/)
      assert.deepEqual(releases, [{ client: 0, discarded: undefined }])
    })

    test('gives its locks back when it cannot take the second', async (t) => {
      const { activate, queries, logins } = await earlierRunner(t, {
        identity: () => {
          throw new Error('connection_lost')
        },
      })

      await expect(activate()).rejects.toThrow('connection_lost')
      assert.match(queries.at(-1)!.text, /pg_advisory_unlock_all/)
      assert.strictEqual(logins(), 0)
    })
  })

  test('publication continues from each state a crash can leave, and refuses the rest', () => {
    const kinds = ['next', 'predecessor', 'other', 'absent'] as const
    const steps = (switched: boolean) =>
      Object.fromEntries(
        kinds
          .flatMap((current) =>
            kinds.map((aside) => [
              `${current}/${aside}`,
              publicationStep(current, aside, switched),
            ]),
          )
          .filter(([, step]) => step !== 'refuse'),
      )
    const resumable = {
      'next/absent': 'done',
      'next/predecessor': 'remove_aside',
      'predecessor/absent': 'move_aside',
      'predecessor/predecessor': 'drop_duplicate_aside',
    }

    assert.deepEqual(steps(true), { ...resumable, 'absent/predecessor': 'link_next' })
    // Before the switch no publication has begun, so an empty gate is someone else's doing.
    assert.deepEqual(steps(false), resumable)
  })

  test('two targets never share a runner configuration', () => {
    const names = [testId('b', 5), testId('b', 6)].flatMap((id) =>
      Object.values(effectsRunnerConfigNames(id)),
    )

    assert.lengthOf(new Set(names), 4)
  })

  test('each login must hold a privilege the other lacks', () => {
    const held = (purpose: 'runner' | 'apply') =>
      new Set(
        RUNTIME_PRIVILEGES[purpose].map(({ privilege, object, column }) =>
          [privilege, object, column].join(' '),
        ),
      )
    const [runner, apply] = [held('runner'), held('apply')]

    assert.isNotEmpty([...runner].filter((privilege) => !apply.has(privilege)))
    assert.isNotEmpty([...apply].filter((privilege) => !runner.has(privilege)))
  })
})
