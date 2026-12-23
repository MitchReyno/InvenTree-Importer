import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun, withholdDatasheet } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  authorizeSupportedRequest,
  checkpointSupportedRequest,
  closeInterruptedWrites,
  latestSend,
  recordSupportedAssessment,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import type { SupportedRecoveryKind } from '#/execution/schema.ts'

useSystemClock()

const CREATE = { kind: 'create_location', body: {} }
const NOTHING = { pks: [] as string[], confirmed: false }

/** A run about to make its new location, and the journal of that step. */
async function journal() {
  const { plan, keys } = newRecordsPlan()
  const run = await effectsRun(plan)
  const { context, tables } = run
  const step = plan.effects.find((effect) => effect.operationKey === keys.createLocation)!
  const authorize = (
    kind: 'read' | 'create' | 'verify' = 'create',
    recovery?: SupportedRecovery,
    specification: unknown = CREATE,
  ) => authorizeSupportedRequest(context, step, kind, specification, recovery)
  const settle = (
    intentId: string,
    outcome: Parameters<typeof checkpointSupportedRequest>[4],
    evidence: { pks: string[]; confirmed: boolean } = NOTHING,
    reply: { status: number; bytes: Buffer } | null = null,
  ) => checkpointSupportedRequest(context, step, 'create', intentId, outcome, reply, evidence)
  /** A recovery of the step as apply reads it back. */
  const choose = async (kind: SupportedRecoveryKind) => {
    const id = await run.recover(keys.createLocation, kind)
    const row = tables.executor_supported_recovery!.find((held) => held.id === id)!
    const recovery: SupportedRecovery = {
      id,
      runId: RUN.runId,
      operationKey: keys.createLocation,
      actorId: RUN.actorId,
      cancelVersion: BigInt(row.cancel_version as string),
      kind,
    }
    return recovery
  }
  const location = () => run.state(keys.createLocation)
  return { ...run, keys, step, authorize, settle, choose, location }
}

const TAGGED = newRecordsPlan({ version: 5, makes: 'stock', stockTags: ['NOS'] })
const ITEM = '7101'
const CRASH = new Error('crash')

/** A run that died once its update of `kind` was journalled and before any reply was kept. */
async function interrupted(kind: 'link_stock_barcode' | 'stock_tags') {
  const run = await effectsRun(TAGGED.plan)
  const step = TAGGED.plan.effects.find((effect) => effect.kind === kind)!
  const died = run.apply([], {
    checkpoint: async (at, requested) => {
      const wanted = run.tables.executor_supported_intent!.at(-1)
      if (
        at === 'intent_committed' &&
        requested === 'create' &&
        wanted?.operation_key === step.operationKey
      ) {
        throw CRASH
      }
    },
  })
  await died.then(
    () => assert.fail('the run was to crash'),
    (error: unknown) => assert.strictEqual(error, CRASH),
  )
  return { run, step }
}

describe('effects-journal.service', () => {
  test('a request is journalled before it may be sent, and asked once', async () => {
    const { authorize, tables } = await journal()

    const intent = await authorize('read', undefined, { kind: 'get_location', pk: '12' })

    assert.deepInclude(tables.executor_supported_intent![0], {
      id: intent!.intentId,
      kind: 'read',
      attempt: 1,
      request_bytes: intent!.bytes,
    })
    await expect(authorize('read', undefined, { kind: 'get_location', pk: '12' })).rejects.toThrow(
      'selected_effect_recovery_required',
    )
    // Another question of the same step is its own attempt.
    await authorize('read', undefined, { kind: 'get_location', pk: '13' })
    assert.strictEqual(tables.executor_supported_intent!.at(-1)!.attempt, 2)
  })

  test('nothing is asked while another run holds the source', async () => {
    const { authorize, tables } = await journal()
    tables.executor_guard![0]!.active_run = null

    await expect(authorize()).rejects.toThrow('source_not_owned')
    assert.lengthOf(tables.executor_supported_intent!, 0)
  })

  test('a create is never sent beside one that may have been stored', async () => {
    const { authorize, settle } = await journal()
    const lost = await authorize()
    // Without a result the create may have been sent.
    await expect(authorize()).rejects.toThrow('unknown_effect_blocks_create')
    await settle(lost!.intentId, 'transport_loss')
    await expect(authorize()).rejects.toThrow('unknown_effect_blocks_create')
  })

  test('a confirmed create is not repeated, even when it is asked for', async () => {
    const { authorize, choose, location, settle } = await journal()
    const resume = await choose('resume_effect')
    const sent = await authorize()
    const reply = { status: 201, bytes: Buffer.from('{"pk":"12001"}') }
    await settle(sent!.intentId, 'response', { pks: ['12001'], confirmed: true }, reply)

    assert.strictEqual((await location()).certainty, 'confirmed')
    await expect(authorize('create', resume)).rejects.toThrow('effect_create_not_recoverable')
  })

  test('a create proven unsent is retried by a recovery of its own step only', async () => {
    const { authorize, choose, settle, tables } = await journal()
    const unsent = await authorize()
    await settle(unsent!.intentId, 'proven_not_sent')

    await expect(authorize()).rejects.toThrow('selected_effect_recovery_required')
    const resume = await choose('resume_effect')
    await expect(authorize('create', { ...resume, operationKey: testId('9', 9) })).rejects.toThrow(
      'recovery_authority_changed',
    )
    await authorize('create', resume)

    assert.deepInclude(tables.executor_supported_intent!.at(-1), {
      attempt: 2,
      recovery_id: resume.id,
    })
  })

  test('a cancellation stops a run, and voids the recoveries chosen before it', async () => {
    const { authorize, choose, client, tables } = await journal()
    const early = await choose('resume_effect')
    await cancelRun(client, RUN.runId, RUN.actorId)
    const late = await choose('resume_effect')

    assert.isNull(await authorize())
    assert.isNull(await authorize('create', early))
    assert.lengthOf(tables.executor_supported_intent!, 0)
    assert.isNotNull(await authorize('create', late))
  })

  test('a recovery that only looks cannot create', async () => {
    const { authorize, choose } = await journal()
    const resume = await choose('resume_effect')

    await expect(authorize('create', { ...resume, kind: 'verify_effect' })).rejects.toThrow(
      'assessment_is_read_only',
    )
    await expect(authorize('create', { ...resume, kind: 'resend_link' })).rejects.toThrow(
      'unknown_effect_blocks_create',
    )
  })

  test('a check is kept against the create it looked for', async () => {
    const { authorize, context, location, pool, settle, step } = await journal()
    const sent = await authorize()
    // The reply named the record without repeating what was sent.
    const partial = { status: 201, bytes: Buffer.from('{"pk":"12001"}') }
    await settle(sent!.intentId, 'response', { pks: ['12001'], confirmed: false }, partial)
    const asked = { kind: 'create_location', pk: '12001' }
    const look = (await authorize('verify', undefined, asked))!.intentId
    const reply = { status: 200, bytes: Buffer.from('{"pk":"12001"}') }
    await checkpointSupportedRequest(context, step, 'verify', look, 'response', reply, NOTHING)
    await recordSupportedAssessment(
      pool,
      RUN.runId,
      step.operationKey,
      look,
      sent!.intentId,
      'matches',
      '12001',
    )

    assert.deepInclude(await location(), { certainty: 'confirmed', verification: 'matches' })
  })

  test('a conflict is kept against the step whose read found it', async () => {
    const { plan, steps } = existingPartPlan()
    const { context, state } = await effectsRun(plan)
    await withholdDatasheet(context, steps.datasheet)

    assert.deepInclude(await state(steps.datasheet.operationKey), {
      certainty: 'none',
      conflict: 'datasheet_present',
    })
    assert.isNull((await state(steps.newParameter.operationKey)).conflict)
  })

  test('an update left open by a crash is recorded as lost on the item it named', async () => {
    for (const kind of ['link_stock_barcode', 'stock_tags'] as const) {
      const { run, step } = await interrupted(kind)
      assert.strictEqual(await latestSend(run.context, step), null)
      await closeInterruptedWrites(run.context, step, ITEM)
      const state = await run.state(step.operationKey)
      assert.deepInclude(state, { certainty: 'unknown', remotePks: [ITEM] })
      assert.strictEqual(await latestSend(run.context, step), state.createIntentId)
      await closeInterruptedWrites(run.context, step, ITEM)
      assert.strictEqual((await run.state(step.operationKey)).createIntentId, state.createIntentId)
    }
  })

  test('the latest of several finished sends is the one a read-back names', async () => {
    const run = await effectsRun(TAGGED.plan)
    await run.apply()
    const step = TAGGED.plan.effects.find((effect) => effect.operationKey === TAGGED.keys.newTags)!
    assert.strictEqual(
      await latestSend(run.context, step),
      (await run.state(TAGGED.keys.newTags)).createIntentId,
    )
  })
})
