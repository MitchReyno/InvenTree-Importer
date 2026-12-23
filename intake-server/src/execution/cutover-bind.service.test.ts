import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, journalCreate, ORIGIN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { bindEarlierClaimLocation } from './cutover-bind.service.ts'

const LINE = testId('c', 1)
const CREATE = testId('9', 1)
const activation = {
  enabled: true,
  deploymentId: STOCK_PLAN.deploymentId,
  epoch: STOCK_PLAN.epoch,
  targetId: STOCK_PLAN.targetId,
  contextId: STOCK_PLAN.contextId,
  origin: ORIGIN,
  continuity: STOCK_PLAN.continuity,
  build: STOCK_PLAN.build,
  capability: STOCK_PLAN.capability,
}

/** A retained deployment whose run sent one create, and its gate, `changed` as given. */
async function retained(
  t: TestHooks,
  {
    changed = {},
    create = {},
    witnessed = true,
    claimRoot = null as string | null,
    isRetained = true,
  } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bind-gate-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'witnesses'), { mode: 0o700 })
  await writeFile(join(root, 'activation.json'), canonical({ ...activation, ...changed }), {
    mode: 0o600,
  })
  const db = fakeExecutor({
    claimRoot,
    retained: isRetained ? [STOCK_PLAN.deploymentId] : [testId('b', 6)],
  })
  const { tables } = db
  if (!isRetained) {
    // Another deployment of the target is the retained one.
    tables.executor_deployment!.push({ ...tables.executor_deployment![0], id: testId('b', 6) })
  }
  journalCreate(tables, LINE, { id: CREATE, ...create })
  if (witnessed) {
    const digest = (value: unknown) => (value as Buffer).toString('hex')
    const witness = canonical({
      intentId: CREATE,
      deploymentId: STOCK_PLAN.deploymentId,
      requestDigest: digest(tables.executor_intent![0]!.request_digest),
      planDigest: digest(tables.executor_approval![0]!.plan_digest),
    })
    await writeFile(join(root, 'witnesses', `${CREATE}.json`), witness, { mode: 0o600 })
  }
  const bind = (earlierWriterExited?: boolean) =>
    bindEarlierClaimLocation(db.pool, {
      runner: { deploymentId: STOCK_PLAN.deploymentId, gateRoot: root },
      ...(earlierWriterExited === undefined ? {} : { earlierWriterExited }),
    })
  return { ...db, root, bind }
}

describe('cutover-bind.service', () => {
  test('a retained deployment’s own gate becomes the target’s claim location', async (t) => {
    const { bind, root, tables } = await retained(t)

    assert.deepEqual(await bind(true), { claimRoot: root })
    assert.deepEqual(tables.executor_target_claim, [
      { target_id: STOCK_PLAN.targetId, claim_root: root },
    ])
    // Once bound, repeating it needs no confirmation.
    assert.deepEqual(await bind(), { claimRoot: root })
  })

  test('the earlier writer must be confirmed gone, and hold no claim', async (t) => {
    const { bind, root, tables } = await retained(t)

    await expect(bind()).rejects.toThrow('earlier_writer_exit_unconfirmed')
    await mkdir(join(root, 'writer'))
    await expect(bind(true)).rejects.toThrow('earlier_writer_still_claimed')
    assert.lengthOf(tables.executor_target_claim!, 0)
  })

  test('a gate activated for anything else is refused', async (t) => {
    for (const changed of [
      { deploymentId: testId('b', 9) },
      { epoch: testId('b', 9) },
      { origin: 'http://127.0.0.1:4311' },
      { build: 'other' },
    ]) {
      const { bind } = await retained(t, { changed })
      await expect(bind(true), JSON.stringify(changed)).rejects.toThrow(
        'earlier_gate_activation_mismatch',
      )
    }
  })

  test('a gate without the witness of a create that may have been sent is refused', async (t) => {
    const sent = await retained(t, { witnessed: false })
    const inFlight = await retained(t, { witnessed: false, create: { inFlight: true } })
    const neverSent = await retained(t, { witnessed: false, create: { certainty: 'none' } })

    await expect(sent.bind(true)).rejects.toThrow('earlier_gate_witness_missing')
    await expect(inFlight.bind(true)).rejects.toThrow('earlier_gate_witness_missing')
    assert.strictEqual((await neverSent.bind(true)).claimRoot, neverSent.root)
  })

  test('a location bound to another gate is kept', async (t) => {
    const { bind } = await retained(t, { claimRoot: '/another/gate' })

    await expect(bind(true)).rejects.toThrow('writer_claim_location_mismatch')
  })

  test('while a target has a retained deployment, only that one names its gate', async (t) => {
    const { bind } = await retained(t, { isRetained: false })

    await expect(bind(true)).rejects.toThrow('earlier_runner_configuration_mismatch')
  })
})
