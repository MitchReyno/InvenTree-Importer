import { useSystemClock } from '#test/support/clocks.ts'
// Random orders of the lead's identity and facts publishes at each level against answers, Part
// starts, operator edits, confirmations, settings saves, preparation and successor claims and
// turns, with the field-outcome invariants of design "Verification strategy" checked after every
// step.
import { assert, describe, test } from 'vitest'
import { runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import {
  stillOffered,
  valueOutcome,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type FieldQuestionDto,
  type RecordConfirmChangeDto,
} from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import {
  batchReadConfig,
  identityHoldsStages,
  readStageHolds,
  lotFieldState,
} from '#/processing/field-questions.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>
type Lot = CaptureSnapshotDto['lots'][number]

const LABELS = ['led 0603 red', '16 mhz crystal'] as const
const MPNS = ['LTST-C191KRKT', 'ABM3-16.000MHZ'] as const
/** What the runs did, so a search whose events were all refused fails instead of passing. */
const seen = new Map<string, number>()
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1)
const STEPS = 16
/** A run forms its batch and takes sixteen steps, each reading the batch fresh twice. */
const RUN_MS = 120_000

/** Doubtful values ask, so they come up as often as the others together. */
const level = fc.constantFrom('high', 'medium', 'low', 'low', 'undetermined', 'undetermined')

/** The Low setting a run starts from, so each covers one or the other before any save. */
const lowSetting = fc.constantFrom('provisional' as const, 'holding' as const)

/**
 * What the lead does and what lands between its calls. A publish uses the lead's last `read`, so
 * an operator event after a read and before a publish lands between two tool calls of one turn.
 */
const event = fc.oneof(
  { arbitrary: fc.constant({ kind: 'read' as const }), weight: 3 },
  {
    arbitrary: fc.record({ kind: fc.constant('facts' as const), lot: fc.nat(1), level }),
    weight: 4,
  },
  {
    arbitrary: fc.record({ kind: fc.constant('identity' as const), lot: fc.nat(1), level }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      lot: fc.nat(1),
      stale: fc.boolean(),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant('start' as const),
      lot: fc.nat(1),
      stale: fc.boolean(),
    }),
    weight: 2,
  },
  { arbitrary: fc.record({ kind: fc.constant('quantity' as const), lot: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('confirm' as const), lot: fc.nat(1) }), weight: 2 },
  // One shown earlier, whatever has been published since.
  { arbitrary: fc.constant({ kind: 'confirm_late' as const }), weight: 2 },
  {
    arbitrary: fc.record({ kind: fc.constant('confirm_all' as const), lot: fc.nat(1) }),
    weight: 1,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant('settings' as const),
      low: lowSetting,
    }),
    weight: 3,
  },
  { arbitrary: fc.constant({ kind: 'prepare' as const }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('claim' as const), lot: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('turn' as const), lot: fc.nat(1) }), weight: 2 },
)
type Event = typeof event extends fc.Arbitrary<infer T> ? T : never

const doubtfulLevel = fc.constantFrom('low' as const, 'undetermined' as const)

/**
 * How a run opens: a doubtful identity, then a lot's doubtful facts and an answer to them, mostly
 * with the current basis. Left to chance, a few runs can miss a doubtful identity, and most answers
 * find a lot with nothing doubtful yet or the operator's quantity.
 */
const opening = fc
  .record({
    identityLot: fc.nat(1),
    identityLevel: doubtfulLevel,
    lot: fc.nat(1),
    level: doubtfulLevel,
    stale: fc.constantFrom(false, false, false, true),
  })
  .map(({ identityLot, identityLevel, lot, level, stale }): Event[] => [
    { kind: 'identity', lot: identityLot, level: identityLevel },
    { kind: 'facts', lot, level },
    { kind: 'answer', lot, stale },
  ])

/** Each active lot's fields and asked questions worked out again from a fresh read. */
async function freshState(batch: Batch) {
  const { fixture, batchId } = batch
  return transaction(fixture.db.pool, async (client) => {
    const config = await batchReadConfig(client, fixture.config, batchId)
    assert.ok(config, 'the batch has no read config')
    const { snapshot } = await captureInTransaction(client, config, batchId)
    const lots = snapshot.lots.filter((lot) => !lot.retired && !lot.excluded)
    return {
      snapshot,
      lots: await Promise.all(
        lots.map(async (lot) => {
          const state = await lotFieldState(client, config, snapshot, lot.id)
          const settings = state.settings
          return {
            lot,
            ...state,
            outcomes: settings
              ? state.fields.map((field) => ({ field, outcome: valueOutcome(field, settings) }))
              : [],
            holds: await identityHoldsStages(client, lot.id),
          }
        }),
      ),
    }
  })
}

type Fresh = Awaited<ReturnType<typeof freshState>>['lots'][number]

/** The issue Review raises for a lot by design D8, worked out from the fresh outcomes. */
function expectedIssues(fresh: Fresh) {
  const agent = fresh.outcomes.filter(({ outcome }) => outcome.from === 'agent')
  return [
    ...(agent.some(({ outcome }) => outcome.used === 'held') ? ['field_unanswered'] : []),
    ...(agent.some(({ field, outcome }) => outcome.used === 'provisional' && field.asks)
      ? ['value_unconfirmed']
      : []),
  ]
}

async function shown(batch: Batch) {
  const { fixture, batchId } = batch
  const read = await recordsWithProcessing(fixture.api.pool, fixture.config, batchId)
  return { records: read.records.records, questions: read.fieldQuestions }
}

/** The invariants that hold after every step. */
async function checkInvariants(batch: Batch, trace: string[]) {
  const fresh = await freshState(batch)
  const { records, questions } = await shown(batch)
  for (const lot of fresh.lots) {
    const where = `lot ${lot.lot.label}`
    // The questions shown are the questions worked out from a fresh model.
    assert.deepEqual(
      questions.filter((question) => question.lot_id === lot.lot.id),
      lot.asked.map(({ question }) => question),
      `${where}: questions shown`,
    )
    // No field the operator gave a value for is asked.
    const asked = new Set(lot.asked.map(({ question }) => question.field))
    if (lot.given.quantity) {
      assert.isFalse(asked.has('quantity'), `${where}: the operator's quantity is asked`)
    }
    if (lot.given.identity) {
      assert.isFalse(asked.has('mpn') || asked.has('manufacturer'), `${where}: identity asked`)
    }
    // An answered or operator value is the operator's, used as given.
    for (const { field, outcome } of lot.outcomes) {
      if (outcome.from === 'operator') {
        assert.strictEqual(outcome.used, 'accepted', `${where}: ${field.key} from the operator`)
      }
    }
    // Records use the stock record's quantity by its fresh outcome.
    const record = records.find((item) => item.key === `stock_item:${lot.lot.id}`)
    const quantity = lot.outcomes.find(({ field }) => field.key === 'quantity')
    const origin = record?.fields.find((field) => field.name === 'quantity')?.origin
    const used = origin && 'used' in origin ? origin.used : undefined
    if (quantity?.outcome.from === 'agent' && lot.lot.quantity.mode !== 'set') {
      const expected =
        quantity.outcome.used === 'accepted' || quantity.outcome.used === 'provisional'
          ? quantity.outcome.used
          : undefined
      assert.strictEqual(used, expected, `${where}: the quantity record's use`)
    } else {
      assert.isUndefined(used, `${where}: an agent use on the operator's quantity`)
    }
    // Review's blocking issue is the held values first, then the unconfirmed ones that ask.
    const issue = expectedIssues(lot).at(0)
    const codes = recordCodes(records, lot.lot)
    for (const code of ['field_unanswered', 'value_unconfirmed']) {
      if (code !== issue) {
        assert.notInclude(codes, code, `${where}: ${code} raised`)
      }
    }
  }
  trace.push('  ok')
  return fresh
}

/** The decision codes Records gives a lot's own record. */
function recordCodes(records: readonly BatchRecordDto[], lot: Lot) {
  return records
    .filter((record) => record.key === `stock_item:${lot.id}`)
    .flatMap((record) => (record.decision ? [record.decision.code] : []))
}

async function run(batch: Batch, events: Event[], trace: string[]) {
  const { fixture, batchId } = batch
  const session = tools(batch)
  const lead = await running(fixture, batch.leadAttempt)
  const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
  const refs = await catalogue(batch)
  let read = await snapshotOf(fixture, batchId)
  /** Each basis shown so far by lot and field, so a stale answer sends one no longer shown. */
  const bases = new Map<string, string[]>()
  /** The newest basis shown for the field that is not the current one, or one never shown. */
  const oldBasis = (key: string, current: string | undefined) =>
    (bases.get(key) ?? []).findLast((basis) => basis !== current) ?? 'f'.repeat(64)
  const lotOf = (snapshot: CaptureSnapshotDto, index: number) =>
    snapshot.lots.find((lot) => lot.label === LABELS[index])!
  /** What a publish for the lot relies on, from the lead's last read. */
  const reliance = (index: number) => {
    const lot = lotOf(read, index)
    const observation = read.evidence_observations.find(
      (item) => item.id === lot.evidence_observation_ids[0],
    )
    if (!observation || lot.observation_set_version === null) {
      return undefined
    }
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    return {
      lot,
      observation,
      reading,
      sources: [
        note,
        { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version },
        { ...reading, revision: observation.revision },
      ],
    }
  }
  const edit = async (change: object, extra: object = {}) =>
    fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: (await snapshotOf(fixture, batchId)).revision,
      change,
      ...extra,
    })
  /** Changes Records offered so far, to send again once they may no longer be. */
  const offers: RecordConfirmChangeDto[] = []
  const offeredStill = (sent: { value: unknown }) =>
    assert.notStrictEqual(
      (sent.value as { code?: string }).code,
      'proposal_changed',
      'a change just read was refused as no longer offered',
    )
  const questionsFor = async (lotId: string) => {
    const { questions } = await shown(batch)
    const mine = questions.filter((question) => question.lot_id === lotId)
    for (const question of mine) {
      const key = `${lotId}:${question.field}`
      bases.set(key, [...(bases.get(key) ?? []), question.basis])
    }
    return mine
  }
  const answerOf = (question: FieldQuestionDto) => {
    const step = question.step.answer
    if (step.kind === 'choice') {
      return { kind: 'choice', option_id: step.options[0].id }
    }
    return question.field === 'quantity'
      ? { kind: 'number', value: '42' }
      : { kind: 'text', text: 'Tube' }
  }

  await checkInvariants(batch, trace)
  for (const step of events) {
    trace.push(JSON.stringify(step))
    switch (step.kind) {
      case 'read':
        read = await snapshotOf(fixture, batchId)
        break
      case 'facts': {
        const relied = reliance(step.lot)
        if (!relied) {
          trace.push('  no observation to rely on')
          break
        }
        const quantity =
          step.level === 'undetermined'
            ? {
                determined: false,
                why: 'The label is torn across the count.',
                question: { prompt: 'How many parts are on the reel?', free_text: true },
              }
            : {
                value: '50',
                basis: 'Estimated from the reel’s width.',
                confidence: step.level,
                sources: [relied.reading],
                ...(step.level === 'low'
                  ? { question: { prompt: 'How many parts are on the reel?', free_text: true } }
                  : {}),
              }
        const published = await result(
          session.propose(lead, {
            proposal: {
              schema_version: 'examine-facts/1',
              subject_id: relied.lot.id,
              summary: 'The lot as counted.',
              sources: [note],
              relies_on: { fields: ['quantity'], sources: relied.sources },
              quantity,
            },
          }),
        )
        trace.push(`  ${published.ok ? `published ${published.id}` : published.error}`)
        saw(published.ok ? `facts ${step.level}` : `facts ${published.error}`)
        break
      }
      case 'identity': {
        const relied = reliance(step.lot)
        if (!relied) {
          trace.push('  no observation to rely on')
          break
        }
        const doubtful = step.level === 'low' || step.level === 'undetermined'
        const published = await result(
          session.propose(lead, {
            proposal: {
              schema_version: 'examine-identity/2',
              subject_id: relied.lot.id,
              summary: 'What the lot is.',
              sources: [note],
              relies_on: { fields: ['identity'], sources: relied.sources },
              markings: [{ observation_id: relied.observation.id, text: [relied.lot.label] }],
              candidates:
                step.level === 'undetermined'
                  ? [{ type: relied.lot.label, confidence: 'medium', sources: [relied.reading] }]
                  : [{ mpn: MPNS[step.lot], confidence: step.level, sources: [relied.reading] }],
              ...(step.level === 'undetermined'
                ? { undetermined: { mpn: { why: 'The marking is worn away.' } } }
                : {}),
              ...(doubtful
                ? { questions: { mpn: { prompt: 'Which part number is on it?', free_text: true } } }
                : {}),
            },
          }),
        )
        trace.push(`  ${published.ok ? `published ${published.id}` : published.error}`)
        saw(published.ok ? `identity ${step.level}` : `identity ${published.error}`)
        break
      }
      case 'answer': {
        const snapshot = await snapshotOf(fixture, batchId)
        const stockQuestion = async (index: number) => {
          const lot = lotOf(snapshot, index)
          const question = (await questionsFor(lot.id)).find(
            (item) => item.field !== 'mpn' && item.field !== 'manufacturer',
          )
          return { lot, question }
        }
        // The other lot's question, when the step's lot asks nothing.
        const first = await stockQuestion(step.lot)
        const { lot, question } = first.question ? first : await stockQuestion(1 - step.lot)
        if (!question) {
          trace.push('  no stock question')
          saw('answer none')
          break
        }
        const key = `${lot.id}:${question.field}`
        const basis = step.stale ? oldBasis(key, question.basis) : question.basis
        const sent = await fixture.http(`/batches/${batchId}/field-answers`, {
          lot_id: lot.id,
          field: question.field,
          basis,
          expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
          answer: answerOf(question),
        })
        const code = (sent.value as { code?: string }).code
        trace.push(`  ${sent.status} ${code ?? ''}`)
        // An answer applies only with the basis its question is shown with now.
        if (basis !== question.basis) {
          assert.strictEqual(code, 'field_question_changed', 'an answer with an old basis applied')
        } else {
          assert.notStrictEqual(code, 'field_question_changed', 'a current answer was refused')
        }
        if (sent.status === 200) {
          const answered = (await freshState(batch)).lots.find((item) => item.lot.id === lot.id)!
          const outcome = answered.outcomes.find(({ field }) => field.key === question.field)
          // The answered field is the operator's, used as given, and asked no more.
          assert.strictEqual(outcome?.outcome.from, 'operator', `${question.field} answered`)
          assert.isFalse(
            answered.asked.some((item) => item.question.field === question.field),
            `${question.field} is still asked`,
          )
        }
        saw(`answer ${step.stale ? 'stale' : 'current'} ${sent.status}`)
        break
      }
      case 'start': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        if (lot.part_subject_id) {
          trace.push('  the lot has a Part')
          break
        }
        const identity = (await questionsFor(lot.id)).find(
          (item) => item.field === 'mpn' || item.field === 'manufacturer',
        )
        const basis =
          identity && !step.stale ? identity.basis : oldBasis(`${lot.id}:mpn`, identity?.basis)
        const sent = await edit(
          {
            kind: 'start_part',
            label: LABELS[step.lot],
            lot_ids: [lot.id],
            spec: {
              name: LABELS[step.lot],
              category: refs.category,
              parameters: [],
              manufacturer: { company: refs.company, mpn: MPNS[step.lot] },
              supplier: null,
              tags: [],
            },
          },
          { field_basis: { lot_id: lot.id, basis, manufacturer_name: null } },
        )
        const code = (sent.value as { code?: string }).code
        trace.push(`  ${sent.status} ${code ?? ''}`)
        // A Part start from an identity answer stands only while its question is asked so.
        if (!identity || basis !== identity.basis) {
          assert.strictEqual(code, 'field_question_changed', 'a start with an old basis applied')
        } else {
          assert.strictEqual(sent.status, 200, JSON.stringify(sent.value))
        }
        saw(
          `start ${identity ? (basis === identity.basis ? 'current' : 'stale') : 'unasked'} ${sent.status}`,
        )
        break
      }
      case 'quantity': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        const sent = await edit({
          kind: 'lot',
          id: lot.id,
          quantity: { mode: 'set', value: '470' },
        })
        trace.push(`  ${sent.status}`)
        saw(`quantity ${sent.status}`)
        break
      }
      case 'confirm': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        const record = (await shown(batch)).records.find(
          (item) => item.key === `stock_item:${lot.id}`,
        )
        const value = record?.proposed_values?.find((item) => item.confirm)
        if (!value?.confirm) {
          trace.push('  nothing to confirm')
          break
        }
        offers.push(value.confirm)
        const sent = await edit(value.confirm, { confirms_proposed: true })
        trace.push(`  ${value.field} ${sent.status}`)
        offeredStill(sent)
        saw(`confirm ${value.field} ${sent.status}`)
        break
      }
      case 'confirm_late': {
        const now = await shown(batch)
        offers.push(...now.records.flatMap(({ confirm_all: all }) => all ?? []))
        const change = offers.find((item) => !stillOffered(now, item)) ?? offers[0]
        if (!change) {
          trace.push('  nothing offered yet')
          break
        }
        const current = stillOffered(now, change)
        const sent = await edit(change, { confirms_proposed: true })
        const refused = (sent.value as { code?: string }).code === 'proposal_changed'
        trace.push(`  ${current ? 'current' : 'old'} ${sent.status}`)
        assert.strictEqual(refused, !current, 'an old offer applied, or a current one was refused')
        saw(`confirm_late ${current ? 'current' : 'old'} ${sent.status}`)
        break
      }
      case 'confirm_all': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        const record = (await shown(batch)).records.find(
          (item) => item.lot_ids.includes(lot.id) && item.confirm_all,
        )
        if (!record?.confirm_all) {
          trace.push('  no Confirm all')
          break
        }
        offers.push(record.confirm_all)
        const sent = await edit(record.confirm_all, { confirms_proposed: true })
        offeredStill(sent)
        trace.push(`  ${record.key} ${sent.status}`)
        saw(`confirm_all ${sent.status}`)
        if (sent.status === 200) {
          // Confirm all writes no held value.
          const held = (await freshState(batch)).lots
            .find((item) => item.lot.id === lot.id)
            ?.outcomes.filter(
              ({ outcome }) => outcome.used === 'held' && outcome.from === 'operator',
            )
          assert.deepEqual(held ?? [], [], 'Confirm all wrote a held value')
        }
        break
      }
      case 'settings': {
        const saved = await readAgentSettings(fixture.api.pool, fixture.config)
        await saveAgentSettings(fixture.api.pool, fixture.config, {
          ...singleProvider({
            expected_revision: saved.revision,
            selection: {
              provider: 'claude',
              authentication: 'api_key',
              model: 'claude-sonnet-5-5',
            },
          }),
          low_confidence: step.low,
        })
        saw(`settings ${step.low}`)
        break
      }
      case 'prepare': {
        // Review's material for every active lot, read as preparation reads it.
        const snapshot = await snapshotOf(fixture, batchId)
        const lots = snapshot.lots.filter((lot) => !lot.retired && !lot.excluded)
        const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
        const material = await transaction(fixture.api.pool, (client) =>
          materializeWithMedia(
            client,
            config,
            snapshot,
            lots.map((lot) => lot.id),
            false,
          ),
        )
        const { agentValues = [] } = JSON.parse(material.bytes.toString('utf8')) as {
          agentValues?: { subjectId: string; proposalId: string; fields: string[] }[]
        }
        // Review blocks each lot with the issue its fresh outcomes give, and no other.
        const fresh = await freshState(batch)
        for (const lot of fresh.lots) {
          const codes = material.issues
            .filter((issue) => issue.lot_id === lot.lot.id)
            .map((issue) => issue.code)
          const expected = expectedIssues(lot)
          assert.sameMembers(
            codes.filter((code) => ['field_unanswered', 'value_unconfirmed'].includes(code)),
            expected,
            `lot ${lot.lot.label}: Review's issues`,
          )
          // Without an accepted or operator quantity, the lot still needs one.
          const quantity = lot.outcomes.find(({ field }) => field.key === 'quantity')
          const hasQuantity =
            lot.lot.quantity.mode === 'set' ||
            (quantity?.outcome.from === 'agent' && quantity.outcome.used === 'accepted')
          assert.strictEqual(
            codes.includes('quantity_required'),
            !hasQuantity,
            `lot ${lot.lot.label}: quantity_required with ${JSON.stringify(quantity?.outcome)}`,
          )
          // The plan names the output behind an accepted agent quantity, and only then.
          const sources = agentValues.filter(
            (item) => item.subjectId === lot.lot.id && item.fields.includes('quantity'),
          )
          assert.deepEqual(
            sources.map((item) => item.proposalId),
            quantity?.outcome.from === 'agent' && quantity.outcome.used === 'accepted'
              ? [quantity.field.proposal_id]
              : [],
            `lot ${lot.lot.label}: the plan's source for its quantity`,
          )
          saw(`prepare ${expected.at(0) ?? 'clear'}`)
          if (sources.length) {
            saw('prepare with an accepted quantity')
          }
        }
        trace.push('  material checked')
        break
      }
      case 'claim': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        trace.push(`  ${(await batch.successors(lot.id)).length} successors`)
        break
      }
      case 'turn': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
        if (research?.attempt_state !== 'queued') {
          trace.push(`  Research is ${research?.attempt_state ?? 'not queued'}`)
          break
        }
        const holds = (await freshState(batch)).lots.find((item) => item.lot.id === lot.id)?.holds
        const before = await turnsSent(batch, research.attempt_id)
        const ran = await runSessionTurn(
          batch.deps,
          research.attempt_id,
          new AbortController().signal,
        )
        trace.push(`  ${String(ran)}${holds ? ' (identity holds)' : ''}`)
        // No full-mode Research turn is sent for a lot whose identity holds its stages.
        if (holds) {
          assert.strictEqual(
            await turnsSent(batch, research.attempt_id),
            before,
            'a Research turn was sent while the identity held it',
          )
        }
        saw(`turn ${holds ? 'held' : 'free'}`)
        break
      }
    }
    await checkInvariants(batch, trace)
  }
  await checkSharedHolds(batch)
}

/** One read of many lots gives each the hold a fresh check gives it. */
async function checkSharedHolds(batch: Batch) {
  const { lots } = await freshState(batch)
  await transaction(batch.fixture.db.pool, async (client) => {
    const shared = readStageHolds(client)
    for (const { lot, holds } of lots) {
      assert.strictEqual(await shared(lot.id), holds, `lot ${lot.label}: the shared hold`)
      saw(`shared ${holds ? 'held' : 'free'}`)
    }
  })
}

/** What an attempt's session has sent so far: a held turn sends nothing. */
async function turnsSent(batch: Batch, attemptId: string) {
  const rows = await batch.fixture.db.pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM processing_message WHERE attempt_id=$1`,
    [attemptId],
  )
  return Number(rows.rows[0].count)
}

describe('field-outcomes-sequence', () => {
  test(
    'random orders of publishes, answers, starts and settings keep the field-outcome invariants',
    { timeout: runs('intake/field-outcomes') * RUN_MS + 60_000 },
    async (t) => {
      await check(
        'intake/field-outcomes',
        'lead-and-operator',
        [lowSetting, opening, fc.array(event, { minLength: STEPS - 3, maxLength: STEPS - 3 })],
        async (low, opened, events) => {
          const batch = await formedBatch(t)
          const trace: string[] = []
          try {
            await run(batch, [{ kind: 'settings', low }, ...opened, ...events], trace)
          } catch (error) {
            throw new Error(`${String(error)}\ntrace:\n${trace.join('\n')}`)
          }
        },
      )
      console.log(`field-outcomes-sequence: ${JSON.stringify(Object.fromEntries(seen))}`)
      // A search whose doubtful values or answers never took effect checked little.
      for (const kinds of [
        ['facts low', 'facts undetermined'],
        ['identity low', 'identity undetermined'],
        ['answer current 200'],
        ['settings'],
        ['confirm_late old 409'],
      ]) {
        assert.isTrue(
          [...seen.keys()].some((key) => kinds.some((kind) => key.startsWith(kind))),
          `no ${kinds.join(' or ')} event took effect: ${JSON.stringify([...seen])}`,
        )
      }
    },
  )
})
