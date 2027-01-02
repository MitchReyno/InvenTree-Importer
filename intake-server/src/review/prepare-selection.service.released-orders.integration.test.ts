import { assert, describe, test, type TestContext } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { neverMade, resumable } from '#/execution/effects/state-rules.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { lastAnswer, onceWaited } from '#test/support/create-answers.ts'
import { loseSend } from '#test/support/losing-rounds.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

const KINDS = [
  'create_order',
  'order_note',
  'create_order_line',
  'issue_order',
  'create_stock',
  'complete_order',
] as const
type Kind = (typeof KINDS)[number]

/** A batch whose order has a note, and whose first round is lost one kind of step at a time. */
async function orderedRounds(t: TestContext) {
  const batch = await orderedBatch(t)
  const { fixture, fake } = batch
  await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  await batch.accepted({ ...batch.ordered(), notes: { batch: null, order: 'Two bags' } })
  const rounds = importRounds(fixture, batch)

  const checked = new Set<string>()
  const chosen = (states: SupportedState[]) => {
    const unknown = states.find(({ certainty }) => certainty === 'unknown')
    if (!unknown) {
      const next = states.find(resumable)
      return next && { key: next.operationKey, choice: 'resume_effect' as const }
    }
    const context = { inactive: true, recoveryRequired: true }
    const { recovery_action: offered } = supportedEffectResultState(unknown, context, states)
    const answer = lastAnswer(unknown)
    const choice =
      (offered === 'verify_effect' && checked.has(unknown.operationKey)) || !offered
        ? answer
        : offered
    checked.add(unknown.operationKey)
    return { key: unknown.operationKey, choice: choice ?? offered! }
  }
  /** Applies a round to its end, with every send of `kind` lost before InvenTree has it. */
  const losing = (runId: string, kind: Kind) =>
    onceWaited(async () => {
      const lost = (state: SupportedState) => state.kind === kind
      await loseSend(fixture.db.pool, rounds, runId, lost)
      for (let tries = 0; tries < 24; tries += 1) {
        const states = await rounds.states(runId)
        const next = chosen(states)
        if (!next) {
          return states
        }
        const recoveryIds = [await rounds.recover(runId, next.key, next.choice)]
        await loseSend(fixture.db.pool, rounds, runId, lost, recoveryIds)
      }
      return assert.fail('the round ends')
    })
  const again = async (runId: string, fact: 'may_prepare_again' | 'prepared_again') => {
    const { status, value } = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(status, 200)
    return Object.fromEntries(
      (value as ManualRunDto).supported_effects!.map((item) => [item.kind, Boolean(item[fact])]),
    )
  }
  return { ...batch, ...rounds, losing, again }
}

describe('what each step of an order does after its round is over', () => {
  for (const kind of KINDS) {
    test(`a round that never made its ${kind}`, async (t) => {
      const { a, b, prepared, finishing, plan, approved, losing, again } = await orderedRounds(t)
      await prepared([a])
      const runId = await approved(await finishing(true, [a]))
      const states = await losing(runId, kind)
      // A note goes again only when the order itself does.
      const goesAgain = Object.fromEntries(
        states.map((state) => [
          state.kind,
          neverMade(state) && (state.kind !== 'order_note' || kind === 'create_order'),
        ]),
      )
      assert.strictEqual(goesAgain.create_stock, !['order_note', 'complete_order'].includes(kind))
      assert.deepEqual(await again(runId, 'may_prepare_again'), goesAgain)

      const lots = goesAgain.create_stock ? [a] : [b]
      await prepared(lots)
      const next = await finishing(true, lots)
      const { effects, operations } = await plan(next)
      const planned = [
        ...effects!.map((step) => step.kind as string),
        ...operations.map(() => 'create_stock'),
      ]
      assert.includeMembers(
        planned,
        Object.keys(goesAgain).filter((step) => goesAgain[step]),
      )
      await approved(next)
      // Leaving the order as it was offers nothing, but a later round can still issue or complete it.
      const left = states.filter(({ conflict }) => conflict === 'order_left_as_is')
      const leftKinds = left.map((state) => [state.kind, true])
      assert.lengthOf(left, kind === 'issue_order' || kind === 'complete_order' ? 1 : 0)
      const expected = { ...goesAgain, ...Object.fromEntries(leftKinds) }
      assert.deepEqual(await again(runId, 'prepared_again'), expected)
    })
  }

  test('only a later round takes up an order’s completion, whichever lots it has', async (t) => {
    const { a, b, prepared, finishing, approved, losing, again } = await orderedRounds(t)
    const runs: string[] = []
    for (const lot of [a, b]) {
      await prepared([lot])
      const runId = await approved(await finishing(true, [lot]))
      await losing(runId, 'complete_order')
      runs.push(runId)
    }
    const [first, second] = runs as [string, string]
    assert.isTrue((await again(first, 'prepared_again')).complete_order)
    assert.isFalse((await again(second, 'prepared_again')).complete_order)
  })
})
