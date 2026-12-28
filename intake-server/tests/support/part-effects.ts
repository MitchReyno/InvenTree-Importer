import { randomUUID } from 'node:crypto'
import { assert, expect } from 'vitest'
import { partTransferKey, type PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import {
  gapsFillKey,
  partImageKey,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { answerOffered } from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { fifthEffectsFixture, fourthEffectsFixture } from './fourth-effects.ts'
import { stageEffectsFixture } from './stage-effects.ts'

/** The existing Part whose effects are left unknown before someone deletes it. */
export const PART = '144'

export const PART_EFFECT_KINDS = [
  'part_attachment',
  'datasheet_fill',
  'part_image',
  'parameter_fill',
  'parameter_create',
] as const
export type PartEffectKind = (typeof PART_EFFECT_KINDS)[number]
export type PartEffectsVersion = 3 | 4 | 5

/** An image upload is refused without its type's signature (`/5`'s fake), and nothing reads further. */
export function pngOf(text: string) {
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(text)])
}

/** Answers that don't say the record read was deleted (`detailReadFault`). */
const UNPROVING = [
  'unauthorized',
  'forbidden',
  'unavailable',
  'lost',
  'proxy_missing',
  'other_model',
  'unknown_route',
] as const
export const UNPROVING_PART_READS = UNPROVING.map((answer) => `part_read_${answer}`)
/** The same answers to the read of the effect's own attachment or parameter. */
export const UNPROVING_OWN_READS = UNPROVING.map((answer) => `own_read_${answer}`)

/** The record of its own an effect makes or fills; a Part image is a field of the Part. */
export function ownModel(kind: string): 'attachment' | 'parameter' | null {
  if (kind === 'part_image') {
    return null
  }
  return kind === 'parameter_fill' || kind === 'parameter_create' ? 'parameter' : 'attachment'
}

const FIXTURES = { 3: stageEffectsFixture, 4: fourthEffectsFixture, 5: fifthEffectsFixture }

/** A fixture with an existing Part that has one empty parameter row and no image. */
export async function partEffectsFixture(version: PartEffectsVersion) {
  const f = await FIXTURES[version]()
  await f.fixture.fake.seedMatch({
    // The later fixtures seed the Part themselves.
    parts: version === 3 ? [{ pk: Number(PART), name: 'RES-0144', image: null }] : [],
    parameters: [{ pk: 5501, model_type: 'part', model_id: Number(PART), template: 202, data: '' }],
  })
  if (version === 5) {
    // `/5`'s fake takes a parameter or company part only of a template or company it holds.
    await f.fixture.fake.seedCatalogue({
      templates: [
        { pk: 201, name: 'Frequency' },
        { pk: 202, name: 'Tolerance' },
      ],
      companies: [
        { pk: 601, name: 'Maker', is_manufacturer: true, is_supplier: false },
        { pk: 602, name: 'Seller', is_manufacturer: false, is_supplier: true },
      ],
    })
  }
  return f
}

export type PartEffects = Awaited<ReturnType<typeof partEffectsFixture>>

/**
 * One effect of `kind` on the existing Part: the plan fields it needs, its key, and the fault that
 * leaves it unknown with its PK retained.
 */
export async function partEffect(
  f: PartEffects,
  version: PartEffectsVersion,
  kind: PartEffectKind,
): Promise<{ plan: Partial<StageEffectsPlanInput>; key: string; uncertain: string }> {
  const target = { partSubjectId: f.capture.partId, part: PART }
  const wrongFile = version === 3 ? 'part_attachment_wrong_content' : 'attachment_wrong_bytes'
  if (kind === 'parameter_fill') {
    const fill = {
      kind: 'parameter' as const,
      ...target,
      template: '202',
      value: '1%',
      expected: { row: '5501', data: '' as const },
    }
    return { plan: { gapsFills: [fill] }, key: gapsFillKey(fill), uncertain: 'parameter_fill_drop' }
  }
  if (kind === 'parameter_create') {
    const fill = {
      kind: 'parameter' as const,
      ...target,
      template: '201',
      value: '10k',
      expected: { row: null },
    }
    return { plan: { gapsFills: [fill] }, key: gapsFillKey(fill), uncertain: 'parameter_malformed' }
  }
  if (kind === 'part_image') {
    const evidence = await f.seedVersion('image/png', pngOf('synthetic Part image'))
    const image = {
      ...target,
      partOperationKey: null,
      version: evidence,
      expected: { image: null },
    }
    return {
      plan: { evidence: [evidence], partImages: [image] },
      key: partImageKey(image),
      uncertain: 'part_image_wrong_content',
    }
  }
  const evidence = await f.seedVersion(
    'application/pdf',
    Buffer.from(`%PDF-1.7\n% RES-0144 ${kind}\n%%EOF\n`),
  )
  if (kind === 'datasheet_fill') {
    const fill = {
      kind: 'datasheet' as const,
      ...target,
      artifactKey: randomUUID(),
      version: evidence,
      expected: { datasheet: null },
    }
    return {
      plan: { evidence: [evidence], gapsFills: [fill] },
      key: gapsFillKey(fill),
      uncertain: wrongFile,
    }
  }
  const transfer: PartTransfer = {
    ...target,
    artifactKey: randomUUID(),
    destinationKey: `existing:${PART}`,
    partOperationKey: null,
    version: evidence,
    prior: null,
  }
  return {
    plan: { evidence: [evidence], partAttachments: [transfer] },
    key: partTransferKey(transfer),
    uncertain: wrongFile,
  }
}

export async function stateOf(f: PartEffects, runId: string, key: string) {
  return (await f.states(runId)).find((state) => state.operationKey === key)!
}

export async function offer(f: PartEffects, runId: string, key: string) {
  const states = await f.states(runId)
  const recoveryRequired = (await f.snapshot(runId)).state === 'recovery_required'
  const { effect_answers: _answers, ...result } = supportedEffectResultState(
    states.find((state) => state.operationKey === key)!,
    { inactive: true, recoveryRequired },
    states,
  )
  return result
}

/** The record the operator may keep as InvenTree has it, or null when none is offered. */
export async function keepableRecord(f: PartEffects, runId: string, key: string) {
  const state = await stateOf(f, runId, key)
  return answerOffered(state, 'keep_as_found', new Date())
    ? state.answerFacts!.check!.remotePk
    : null
}

/** An upload's 400 can follow a kept file, so it settles nothing by itself. */
const UPLOADS = ['part_attachment', 'datasheet_fill', 'stock_attachment', 'manufacturer_datasheet']

/**
 * A write InvenTree answered with nothing but 400s is over: never left unknown, and refused unless a
 * later read showed something else. A refused one offers nothing. Returns the refused kinds.
 */
export async function assertRefusalsSettled(
  f: Pick<PartEffects, 'fixture'>,
  runId: string,
  states: SupportedState[],
) {
  const { rows } = await f.fixture.db.pool.query<{ key: string }>(
    `SELECT i.operation_key AS key FROM executor_supported_intent i
     LEFT JOIN executor_supported_result r ON r.intent_id = i.id
     WHERE i.run_id = $1 AND i.kind = 'create' AND r.outcome IS DISTINCT FROM 'proven_not_sent'
     GROUP BY i.operation_key HAVING bool_and(COALESCE(r.status, 0) = 400)`,
    [runId],
  )
  const answered = new Set(rows.map(({ key }) => key))
  for (const state of states.filter(({ kind }) => !UPLOADS.includes(kind))) {
    const over = state.rejected || state.conflict !== null || state.certainty === 'confirmed'
    assert.ok(!answered.has(state.operationKey) || over, `a refused ${state.kind} is over`)
    assert.ok(!state.rejected || answered.has(state.operationKey), 'only a 400 refuses')
    if (state.rejected) {
      const offer = supportedEffectResultState(
        state,
        { inactive: true, recoveryRequired: false },
        states,
      )
      assert.deepEqual(
        [state.certainty, state.conflict, offer.recovery_action, offer.effect_answers],
        ['none', null, null, undefined],
        `a refused ${state.kind} offers nothing`,
      )
    }
  }
  return states.filter((state) => state.rejected).map((state) => state.kind)
}

/**
 * No reply of the run came from the fake's refusal to guess (`fake_unmodelled`), but for the
 * `unrecorded` ones the test knows it can reach.
 */
export async function assertModelled(
  f: Pick<PartEffects, 'fixture'>,
  runId: string,
  unrecorded: string[] = [],
) {
  const { rows } = await f.fixture.db.pool.query<{ request: string; reply: string }>(
    `SELECT convert_from(i.request_bytes, 'UTF8') AS request,
            convert_from(r.response_bytes, 'UTF8') AS reply
     FROM executor_supported_result r JOIN executor_supported_intent i ON i.id = r.intent_id
     WHERE i.run_id = $1 AND r.status = 501`,
    [runId],
  )
  const known = unrecorded.map((reason) => JSON.stringify({ fake_unmodelled: reason }))
  const guessed = rows.filter(({ reply }) => !known.includes(reply))
  assert.deepEqual(guessed, [], 'the fake models every request the run sent')
}

export async function writes(f: PartEffects) {
  return (await f.requests()).filter(
    (record) => record.method !== 'GET' && !record.path.startsWith('/api/barcode/'),
  )
}

export async function verify(f: PartEffects, runId: string, key: string) {
  const recovery = await f.recover(runId, key, 'verify_effect')
  return f.apply(runId, { recoveryIds: [recovery] })
}

/** Applies until `done` says the run has got far enough, then stops it as a supervisor does. */
export async function applyUntil(
  f: PartEffects,
  runId: string,
  done: () => boolean | Promise<boolean>,
) {
  let stopping = await done()
  await f
    .apply(runId, {
      stopped: () => stopping,
      checkpoint: async (phase, kind) => {
        stopping ||= phase === 'result_committed' && kind === 'create' && (await done())
      },
    })
    .catch((error: Error) => assert.match(error.message, /stop/))
}

/** An effect never sent on a record proven deleted: truthful, never offered and never sent. */
export async function assertNeverSent(f: PartEffects, runId: string, key: string) {
  const state = await stateOf(f, runId, key)
  assert.deepEqual([state.certainty, state.targetDeleted], ['none', true], state.kind)
  assert.deepEqual(await offer(f, runId, key), { recovery_action: null, target_deleted: true })
  await expect(f.recover(runId, key, 'resume_effect')).rejects.toThrow(
    /effect_create_not_recoverable/,
  )
}

/** A later round of the same source, for a lot the first run didn't approve. */
export function laterRun(f: PartEffects) {
  return f.reserve({ operations: [f.stock('b', { part: '29' })] })
}
