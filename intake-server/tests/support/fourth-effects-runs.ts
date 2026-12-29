import { assert } from 'vitest'
import { linkEffectKey } from '#/execution/effects/stock-steps.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { keyHash, type FourthEffects } from './fourth-effects.ts'

export const image = (label: string) => Buffer.from(`synthetic stock photo ${label}`)

/** The step a journalled intent is for, read from its retained specification. */
export async function intentKind(f: FourthEffects, intentId: string | undefined) {
  if (!intentId) {
    return null
  }
  const row = (
    await f.fixture.db.pool.query(
      'SELECT request_bytes FROM executor_supported_intent WHERE id=$1',
      [intentId],
    )
  ).rows[0]
  return (JSON.parse(row.request_bytes.toString('utf8')) as { kind?: string }).kind ?? null
}

export async function stateOf(f: Pick<FourthEffects, 'states'>, runId: string, key: string) {
  return (await f.states(runId)).find((state) => state.operationKey === key)!
}

export const inactive = { inactive: true, recoveryRequired: false }

/** What Review offers for one effect of an inactive run, judged with the run's other effects. */
export async function offer(f: FourthEffects, runId: string, state: SupportedState) {
  return supportedEffectResultState(state, inactive, await f.states(runId))
}

/** A link whose reply was lost and which has not committed yet, so its read-back finds no owner. */
export async function deferredLink(f: FourthEffects) {
  const { runId } = await f.reserve()
  await f.fixture.fake.fault('link_deferred')
  const result = await f.apply(runId)
  await f.fixture.fake.fault('')
  assert.strictEqual(result.state, 'recovery_required')
  const key = linkEffectKey(f.capture.a.id)
  const link = await stateOf(f, runId, key)
  assert.deepEqual([link.certainty, link.verification], ['unknown', 'missing_or_changed'])
  assert.strictEqual((await offer(f, runId, link)).recovery_action, 'resend_link')
  return { runId, key }
}

export async function oneKeyOnOneItem(f: FourthEffects) {
  const items = await f.fixture.fake.items()
  const keyed = items.filter((item) => item.barcode_hash === keyHash(f.stock('a').barcode))
  assert.strictEqual(items.length, 1)
  assert.strictEqual(keyed.length, 1)
}
