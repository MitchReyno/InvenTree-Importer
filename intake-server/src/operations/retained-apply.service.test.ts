import { canonical } from '@invimport/contracts/json'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, ORIGIN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { upgradeRetainedApply } from './retained-apply.service.ts'

/** An installed runner whose deployment is from before the claim location, unless `retained` is not. */
async function installed(t: TestHooks, { retained = true } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'retained-apply-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const gateRoot = join(root, 'gate')
  await mkdir(join(gateRoot, 'witnesses'), { recursive: true, mode: 0o700 })
  const { deploymentId, epoch, targetId, contextId, continuity, build, capability } = STOCK_PLAN
  const activation = { deploymentId, epoch, targetId, contextId, continuity, build, capability }
  await writeFile(
    join(gateRoot, 'activation.json'),
    canonical({ enabled: true, origin: ORIGIN, ...activation }),
    { mode: 0o600 },
  )
  const url = (role: string) => `postgresql://intake_${role}:secret@127.0.0.1/intake`
  const config = {
    runnerDatabaseUrl: url('runner'),
    schedulerDatabaseUrl: url('scheduler'),
    applyDatabaseUrl: url('apply'),
    gateRoot,
    deploymentId,
    profile: {
      kind: 'owned-disposable',
      origin: ORIGIN,
      protectedOrigins: ['https://protected.invalid'],
      targetId,
      contextId,
      credential: 'synthetic-writer',
    },
  }
  const runnerConfigPath = join(root, 'runner.json')
  await writeFile(runnerConfigPath, JSON.stringify(config), { mode: 0o600 })
  const granted: string[] = []
  const db = fakeExecutor({
    claimRoot: null,
    retained: retained ? [deploymentId] : [],
    routes: [
      {
        match: /^GRANT /,
        reply: (_values, text) => {
          granted.push(/ TO (\S+)$/.exec(text)![1]!)
          return []
        },
      },
      { match: 'to_regclass', reply: ([relation]) => [{ relation }] },
    ],
  })
  const upgrade = (earlierWriterExited: boolean) =>
    upgradeRetainedApply(db.pool, { runnerConfigPath, earlierWriterExited })
  return { ...db, gateRoot, granted, upgrade }
}
const LOGINS = ['intake_runner', 'intake_apply']

describe('retained-apply.service', () => {
  test('a retained deployment’s logins are granted again, and its gate is bound', async (t) => {
    const { granted, gateRoot, tables, upgrade } = await installed(t)

    assert.strictEqual(await upgrade(true), 'bound')

    assert.deepEqual([...new Set(granted)], LOGINS)
    assert.deepEqual(tables.executor_target_claim, [
      { target_id: STOCK_PLAN.targetId, claim_root: gateRoot },
    ])
  })

  test('the first bind needs the operator to say the earlier writer has exited', async (t) => {
    const { tables, upgrade } = await installed(t)

    await expect(upgrade(false)).rejects.toThrow()
    assert.lengthOf(tables.executor_target_claim!, 0)

    await upgrade(true)
    assert.strictEqual(await upgrade(false), 'bound', 'a repeat needs no confirmation')
  })

  test('a later deployment registers its own gate, so only its grants are renewed', async (t) => {
    const { granted, tables, upgrade } = await installed(t, { retained: false })

    assert.strictEqual(await upgrade(true), 'not_retained')

    assert.deepEqual([...new Set(granted)], LOGINS)
    assert.lengthOf(tables.executor_target_claim!, 0)
  })
})
