import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { applyTarget, type ApplyTargetView } from './apply-target.service.ts'

const DEPLOYMENT = 'deployment'
const TARGET = 'target'
const NONE: ApplyTargetView = {
  writes: 'none',
  label: null,
  writer: null,
  stockDetails: false,
  purchaseOrders: false,
}

/** The deployment tables, holding one designation or one plain deployment of `target`. */
function deployments(
  row: { kind?: 'local' | 'external'; target: string; capability?: string } | undefined,
) {
  return fakePool([
    {
      match: 'from "deployment_designation"',
      reply: () =>
        row?.kind
          ? [
              [
                DEPLOYMENT,
                row.target,
                'context',
                'http://127.0.0.1:8000',
                row.capability ?? 'inventree-effects/1',
                row.kind,
                'Workshop',
                'writer',
                '7',
                1,
              ],
            ]
          : [],
    },
    {
      match: 'from "executor_deployment"',
      reply: ([, target]) =>
        row && !row.kind && row.target === target
          ? [[DEPLOYMENT, row.capability ?? 'owned-fake-effects/4']]
          : [],
    },
  ])
}

describe('apply-target.service', () => {
  test('a designated deployment names its label and writer, local or external', async () => {
    const view = { label: 'Workshop', writer: 'writer', stockDetails: false, purchaseOrders: false }

    assert.deepEqual(
      await applyTarget(deployments({ kind: 'local', target: TARGET }).pool, DEPLOYMENT, TARGET),
      { writes: 'local_inventree', ...view },
    )
    assert.deepEqual(
      await applyTarget(deployments({ kind: 'external', target: TARGET }).pool, DEPLOYMENT, TARGET),
      { writes: 'designated_server', ...view },
    )
  })

  test("any other deployment of this target is the owned fake's", async () => {
    assert.deepEqual(await applyTarget(deployments({ target: TARGET }).pool, DEPLOYMENT, TARGET), {
      writes: 'owned_test',
      label: null,
      writer: null,
      stockDetails: false,
      purchaseOrders: false,
    })
  })

  test('only a fifth effects deployment adds stock with its details, and purchase orders', async () => {
    const cases = [
      { kind: 'external' as const, target: TARGET, capability: 'inventree-effects/2' },
      { target: TARGET, capability: 'owned-fake-effects/5' },
    ]
    for (const row of cases) {
      const view = await applyTarget(deployments(row).pool, DEPLOYMENT, TARGET)
      assert.strictEqual(view.stockDetails, true, row.capability)
      assert.strictEqual(view.purchaseOrders, true, row.capability)
    }
  })

  test("no deployment, an unknown one or another target's writes nowhere", async () => {
    const without = deployments(undefined)

    assert.deepEqual(await applyTarget(without.pool, undefined, TARGET), NONE)
    assert.deepEqual(without.queries, [])
    assert.deepEqual(await applyTarget(without.pool, DEPLOYMENT, TARGET), NONE)
    for (const row of [{ kind: 'local' as const, target: 'other' }, { target: 'other' }]) {
      assert.deepEqual(await applyTarget(deployments(row).pool, DEPLOYMENT, TARGET), NONE)
    }
  })
})
