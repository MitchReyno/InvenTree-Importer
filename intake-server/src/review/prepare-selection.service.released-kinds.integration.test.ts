import { assert, describe, test } from 'vitest'
import type { BatchRecordsDto, ManualRunDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { decodeEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { neverMade } from '#/execution/effects/state-rules.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCHES, kindsOf, VERSIONS, type KindsBatch } from '#test/support/every-kind-batches.ts'
import { loseSends } from '#test/support/losing-rounds.ts'
import { approveOf, importRounds } from '#test/support/rounds.ts'

import { prepare, prepared } from '#test/support/batch-routes.ts'

useSystemClock()

function roundsOf({ fixture, batchId, lotId }: KindsBatch) {
  const { pool } = fixture.db
  const approve = approveOf(fixture)
  const rounds = importRounds(fixture, {
    prepared: () => prepared(fixture, batchId, [lotId]),
    approve,
  })
  const read = async <T>(path: string) => {
    const { status, value } = await fixture.http(path)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as T
  }
  const planOf = async (runId: string) => {
    const { rows } = await pool.query(
      `SELECT a.plan_bytes, a.plan_digest FROM executor_run r
       JOIN executor_approval a ON a.id = r.approval_id WHERE r.id = $1`,
      [runId],
    )
    return decodeEffectsPlan(rows[0].plan_bytes, rows[0].plan_digest)
  }

  return {
    approve,
    losing: (runId: string, loses: (kind: string) => boolean) =>
      loseSends(pool, rounds, runId, loses),
    planOf,
    next: () => prepare(fixture, batchId, [lotId]),
    first: async () => rounds.approved(await prepared(fixture, batchId, [lotId])),
    effects: async (runId: string) =>
      (await read<ManualRunDto>(`/runs/${runId}`)).supported_effects!,
    /** What Records says the last round did with each fill and change of the existing Part. */
    planned: async () => {
      const { records } = await read<BatchRecordsDto>(`/batches/${batchId}/records`)
      return records.flatMap(({ fills = [], part_changes = [] }) =>
        [...fills, ...part_changes].flatMap((item) => item.last_planned?.outcome ?? []),
      )
    },
  }
}

/** Whether a plan makes what a step of an earlier one would. An upload's key also names the Part's spec. */
function plans(plan: EffectsPlan, earlier: EffectsPlan, key: string) {
  const upload = earlier.effects.find(
    (item) => item.kind === 'part_attachment' && item.operationKey === key,
  )
  return [...plan.effects, ...plan.operations].some(
    (item) =>
      item.operationKey === key ||
      (upload &&
        'kind' in item &&
        item.kind === 'part_attachment' &&
        item.input.version_id === upload.input.version_id),
  )
}

/** Whether each step was never made. */
const over = (states: readonly SupportedState[]) =>
  Object.fromEntries(
    states.map((state) => [`${state.kind} ${state.operationKey}`, neverMade(state)]),
  )

/** Steps that wait for the stock, so losing it alone loses them. */
const OF_STOCK = [
  'create_stock',
  'link_stock_barcode',
  'stock_tags',
  'stock_note',
  'stock_attachment',
]
const EXISTING_PART = [
  'part_image',
  'datasheet_fill',
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
]

describe('what each kind of step does after its round is over', () => {
  for (const version of VERSIONS) {
    for (const name of ['existing', 'created'] as const) {
      test(`${name} Part, on the ${version} version`, async (t) => {
        const batch = await BATCHES[name](t, version)
        const { approve, effects, first, losing, next, planned, planOf } = roundsOf(batch)
        const kinds = kindsOf(name, version)

        /** Prepares and approves the next round, which every reader of the last one must agree on. */
        const agree = async (runId: string, states: SupportedState[]) => {
          const never = over(states)
          const said = await effects(runId)
          const facts = (fact: 'may_prepare_again' | 'prepared_again', all = said) =>
            Object.fromEntries(
              all.map((item) => [`${item.kind} ${item.operation_key}`, Boolean(item[fact])]),
            )
          assert.deepEqual(facts('may_prepare_again'), never)
          for (const { kind, operation_key: key, wanted_by: lots = [] } of said) {
            assert.strictEqual(lots.length > 0, never[`${kind} ${key}`], `${kind} is still wanted`)
          }
          const outcomes = await planned()
          const result = await next()
          assert(result.status === 'prepared', JSON.stringify(result))
          const { status, value } = await approve(result.preparation)
          assert.strictEqual(status, 200, JSON.stringify(value))
          const later = value.run_id as string
          const [plan, earlier] = [await planOf(later), await planOf(runId)]
          const again = Object.fromEntries(
            states.map(({ kind, operationKey: key }) => [
              `${kind} ${key}`,
              plans(plan, earlier, key),
            ]),
          )
          assert.deepEqual(again, never)
          assert.deepEqual(facts('prepared_again', await effects(runId)), never)
          const own = states.filter(
            ({ kind }) => name === 'existing' && EXISTING_PART.includes(kind),
          )
          assert.deepEqual(
            outcomes.sort(),
            own.map((state) => (neverMade(state) ? 'not_made' : 'made')).sort(),
          )
          return later
        }

        const one = await first()
        await batch.taken?.(true)
        const lost = await losing(one, () => true)
        await batch.taken?.(false)
        assert.deepEqual(lost.map(({ kind }) => kind as string).sort(), kinds)
        assert.deepEqual(
          lost.filter((state) => !neverMade(state)).map(({ kind }) => kind),
          [],
        )
        const two = await agree(one, lost)
        const made = await losing(two, (kind) => kind === 'create_stock')
        assert.sameMembers(
          made.filter(neverMade).map(({ kind }) => kind as string),
          kinds.filter((kind) => OF_STOCK.includes(kind)),
        )
        await agree(two, made)
      })
    }
  }
})
