import { settingsSave } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
// Random orders of the values Examine and Research give and the operator replaces, through every
// writer, with a lead's reads and publishes split around them, against design "Verification
// strategy"'s override, reliance and wake invariants, checked after every step: what is due is told,
// what is told is true by a record of what was published and sent (`ValueRecord`), and no current
// output names a value that has changed.
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import {
  companiesAgree,
  lotFields,
  lotItemCount,
  operatorFactValue,
  partNumber,
  RELIED_VALUE_FIELDS,
  valueOverride,
  valueRef,
  valueText,
  type BatchMatchDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type FieldQuestionsDto,
  type LotField,
  type OperatorValue,
  type ProcessingRelianceDto,
  type ProcessingSnapshotDto,
  type RecordValue,
  type ReliedField,
  type SessionRevisionV2Dto,
  type ValueField,
} from '@invimport/contracts'
import { selectPendingLineages } from '#/agents/session/session-reads.repository.ts'
import {
  queueSessionResume,
  runSessionTurn,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { saveAgentSettings, readAgentSettings } from '#/agents/settings.service.ts'
import { transaction } from '#/db/database.ts'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { previewedCommands } from '#test/support/previewed-commands.ts'
import { notifyRevisionOnce } from '#/processing/currentness.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { checkedSelection } from '#/review/selection.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { catalogue, observeMaker } from '#test/support/field-figures.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { readValues, type ValueChange, type ValuesEntry } from '#test/support/relied-values.ts'
import { response, sessionResponses, type Response } from '#test/support/session-responses.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { ageNotices, overrideItems } from '#test/support/value-notices.ts'
import { ValueRecord, type StoredOutput } from '#test/support/value-record.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'
import { chosenOn } from '#test/support/shown-regions.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>
type Lot = CaptureSnapshotDto['lots'][number]

const LABELS = ['led 0603 red', '16 mhz crystal'] as const
/** What the runs did, so a search whose events were all refused fails instead of passing. */
const seen = new Map<string, number>()
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1)
/** What a long search must reach of Research's reliance on values. */
const USES = [
  'used values',
  'used none',
  'staled by a value',
  'refused a changed value',
  'kept on a value set again',
  'followed a count it also saw',
  'told an answer',
]
const STEPS = 14
/** A run forms its batch and takes about twenty steps, each reading the whole batch again. */
const RUN_MS = 120_000

/** The companies the operator can choose; an agent's "Vishay" is another's name in part. */
const COMPANIES = new Map([
  ['61', 'Lite-On'],
  ['62', 'Abracon'],
  ['63', 'Vishay Dale'],
  ['64', 'Texas Instruments'],
  ['65', 'STMicroelectronics'],
])
const makerOf = (pk: string) => ({ pk, name: COMPANIES.get(pk)! })

/**
 * The Parts InvenTree holds: two found by their MPN, and two by their name, of which one lists no
 * maker and one lists two.
 */
const PARTS = [
  { pk: '415', name: 'Part 415', rows: [{ mpn: 'LTST-C191KRKT', maker: makerOf('61') }] },
  { pk: '416', name: 'Part 416', rows: [{ mpn: 'ABM3-16.000MHZ', maker: makerOf('62') }] },
  { pk: '417', name: '1N914', rows: [] },
  {
    pk: '418',
    name: 'LM358',
    rows: [
      { mpn: 'LM358AP', maker: makerOf('64') },
      { mpn: 'LM358DT', maker: makerOf('65') },
    ],
  },
]
const MPNS = ['LTST-C191KRKT', 'ABM3-16.000MHZ', '1N914', 'LM358'] as const
const MAKERS = ['Lite-On', 'Vishay', 'STMicroelectronics'] as const

const lot = fc.nat(1)
const mpn = fc.nat(MPNS.length - 1)
const maker = fc.nat(MAKERS.length - 1)
const step = <K extends string, T extends object>(
  kind: K,
  weight: number,
  values: { [P in keyof T]: fc.Arbitrary<T[P]> },
) => ({
  weight,
  arbitrary: fc.record(values).map((value) => ({ kind, ...(value as T) })),
})

/**
 * What the sessions and the operator do. A publish uses the lead's last `read`, so an operator
 * event after a read and before a publish lands between two tool calls of one turn.
 */
const event = fc.oneof(
  step('read', 4, {}),
  step('facts', 5, {
    lot,
    quantity: fc.constantFrom('500', '480', 'undetermined'),
    packaging: fc.constantFrom('bag', 'reel'),
    condition: fc.constantFrom('new', 'damaged'),
  }),
  step('identity', 3, { lot, mpn, maker }),
  step('quantity', 5, {
    lot,
    /** `kept` sets what is in force again, and `counted` what the lot's observations count. */
    value: fc.constantFrom('500', '480', 'clear', 'unknown', 'unset', 'kept', 'counted'),
  }),
  step('stock', 4, {
    lot,
    field: fc.constantFrom('packaging', 'batch', 'condition'),
    value: fc.constantFrom('first', 'second', 'clear', 'unknown', 'inherit'),
  }),
  step('default', 2, { value: fc.constantFrom('reel', 'bag', 'unset') }),
  step('start', 3, { lot, mpn, both: fc.boolean(), dale: fc.boolean() }),
  step('link', 1, { lot }),
  step('answer_field', 2, {}),
  step('answer_question', 2, { lot, value: fc.constantFrom('480', '500') }),
  step('match', 4, { pick: fc.nat(5) }),
  step('research', 4, { lot, mpn, maker, choice: fc.boolean(), merge: fc.boolean() }),
  step('merge', 1, {}),
  step('correct', 2, {
    lot,
    what: fc.constantFrom('count', 'reading', 'region'),
    /** Which of the lot's observations. */
    item: fc.nat(1),
  }),
  step('same_item', 1, { lot }),
  step('confirm', 2, { lot }),
  step('bulk', 2, { value: fc.constantFrom('500', '480') }),
  step('turn', 2, { lot, value: fc.constantFrom('500', '480', '470'), reads: fc.boolean() }),
  step('move', 1, { from: lot }),
  step('media', 1, { change: fc.constantFrom('remove', 'restore') }),
  step('settings', 1, { low: fc.constantFrom('provisional', 'holding') }),
  step('idle', 4, { seconds: fc.constantFrom(0, 30, 61, 301), chat: fc.boolean() }),
  step('acknowledge', 1, {}),
  step('brief', 3, { lot }),
  step('uses', 6, {
    lot,
    named: fc.subarray([...RELIED_VALUE_FIELDS]),
    /** Relies on the quantity by its coarse field too. */
    coarse: fc.boolean(),
    /** Reads the lot first, rather than using what it read earlier. */
    fresh: fc.boolean(),
    /** Cites the lot's first observation too, as it is now. */
    cites: fc.boolean(),
  }),
  step('prepare', 2, { lot }),
  step('long_value', 1, {}),
)
/** `merge_lots` leaves one lot, so it only ends a run (`closing`). */
type Event = (typeof event extends fc.Arbitrary<infer T> ? T : never) | { kind: 'merge_lots' }

const reel: Event = {
  kind: 'facts',
  lot: 0,
  quantity: '500',
  packaging: 'bag',
  condition: 'new',
}

const uses = (
  index: number,
  named: ReliedField[],
  coarse: boolean,
  { fresh = true, cites = false } = {},
): Event => ({ kind: 'uses', lot: index, named, coarse, fresh, cites })

/**
 * How a run opens, in any order: a count replaced, a Part of another maker matched, an amendment
 * matched, one item of a lot marked the same as another, and Research writing from a lot's values.
 * Left to chance, few runs get to any.
 */
const opening = fc
  .shuffledSubarray<Event[]>(
    [
      [{ kind: 'read' }, reel, { kind: 'quantity', lot: 0, value: '480' }],
      [
        { kind: 'read' },
        { kind: 'identity', lot: 1, mpn: 0, maker: 1 },
        { kind: 'match', pick: 0 },
      ],
      [
        { kind: 'research', lot: 0, mpn: 1, maker: 1, choice: false, merge: true },
        { kind: 'match', pick: 0 },
      ],
      [
        { kind: 'move', from: 1 },
        { kind: 'same_item', lot: 0 },
      ],
      [
        { kind: 'read' },
        { kind: 'identity', lot: 1, mpn: 3, maker: 2 },
        { kind: 'match', pick: 0 },
      ],
      [
        { kind: 'read' },
        { kind: 'identity', lot: 0, mpn: 0, maker: 1 },
        { kind: 'start', lot: 0, mpn: 1, both: true, dale: false },
      ],
    ],
    { minLength: 2, maxLength: 4 },
  )
  .map((scripts) => scripts.flat())

/**
 * Research identifies a lot, the operator decides it is a new Part, Research writes from the lot's
 * values, one of those changes or an answer gives the count, it writes from what it read and then from a new read, and the
 * operator sets the quantity to what it is.
 */
const writes = fc
  .record({
    lot,
    change: fc.constantFrom<((lot: number) => Event)[]>(
      (lot) => ({ kind: 'quantity', lot, value: '480' }),
      (lot) => ({ kind: 'stock', lot, field: 'packaging', value: 'first' }),
      // What the lots are first counted as, or another number.
      (lot) => ({ kind: 'answer_question', lot, value: '500' }),
      (lot) => ({ kind: 'answer_question', lot, value: '480' }),
    ),
  })
  .map((given): Event[] => [
    { kind: 'research', lot: given.lot, mpn: 1, maker: 1, choice: false, merge: true },
    { kind: 'match', pick: 2 },
    uses(given.lot, ['quantity', 'packaging'], true),
    uses(given.lot, ['packaging'], false),
    given.change(given.lot),
    uses(given.lot, ['quantity', 'packaging'], true, { fresh: false }),
    uses(given.lot, ['quantity', 'packaging'], true),
    uses(given.lot, [], false),
    { kind: 'quantity', lot: given.lot, value: 'kept' },
  ])

/**
 * Two observations of one lot, each counted, the operator's quantity what they count, Research
 * writing from it and from the first of them, and then the two marked as one item.
 */
const counted = fc.constantFrom<Event[]>([
  { kind: 'move', from: 1 },
  { kind: 'correct', lot: 0, what: 'count', item: 0 },
  { kind: 'correct', lot: 0, what: 'count', item: 1 },
  { kind: 'quantity', lot: 0, value: 'counted' },
  { kind: 'read' },
  { kind: 'identity', lot: 0, mpn: 1, maker: 1 },
  { kind: 'match', pick: 2 },
  uses(0, ['quantity'], true, { cites: true }),
  uses(0, ['quantity'], false),
  { kind: 'same_item', lot: 0 },
])

/** First, so nothing has taken Research's work yet, in most runs. */
const writing = fc.option(
  fc.oneof({ arbitrary: writes, weight: 2 }, { arbitrary: counted, weight: 1 }),
  { nil: undefined, freq: 3 },
)

/** How some runs end: the lots merged, whose packaging differs, and the merged lot examined. */
const closing = fc
  .option(fc.constantFrom('first' as const, 'inherit' as const), { nil: undefined })
  .map((other): Event[] =>
    other
      ? [
          { kind: 'stock', lot: 0, field: 'packaging', value: 'second' },
          { kind: 'stock', lot: 1, field: 'packaging', value: other },
          { kind: 'merge_lots' },
          { kind: 'read' },
          { ...reel, quantity: '480' } as Event,
        ]
      : [],
  )

/** The batch as a browser reads it, with each lot's fields as the model places them now. */
async function readNow(batch: Batch) {
  const { fixture, batchId } = batch
  const read = async (path: string) => (await fixture.http(`/batches/${batchId}${path}`)).value
  const capture = (await read('')) as CaptureSnapshotDto
  const processing = (await read('/processing')) as ProcessingSnapshotDto
  const match = (await read('/match')) as BatchMatchDto
  const rows = await fixture.db.pool.query<{ id: string; lot: string; value: string }>(
    `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id' AS lot,
       convert_from(p.value_bytes,'UTF8') AS value
     FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id AND j.batch_id=$1
     JOIN processing_message m ON m.id=p.message_id
     WHERE convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1'
     ORDER BY a.number, m.sequence`,
    [batchId],
  )
  // The facts in force are the lot's last record, current or stale.
  const facts = new Map(rows.rows.map((row) => [row.lot, row]))
  const fields = new Map<string, LotField[]>()
  for (const item of capture.lots) {
    const latest = facts.get(item.id)
    const jobs = processing.jobs.map((job) =>
      job.subject_id === null
        ? {
            ...job,
            state: 'ready' as const,
            proposals: job.proposals
              .filter(({ value }) => value.schema_version !== 'examine-facts/1')
              .concat(
                latest
                  ? ([
                      { id: latest.id, message_id: latest.id, value: JSON.parse(latest.value) },
                    ] as never)
                  : [],
              ),
          }
        : job,
    )
    // The lot alone on its Part, as a sibling's value isn't one its sessions gave it.
    const alone = { ...capture, lots: [item] }
    const own = { ...match, lots: match.lots.filter((entry) => entry.lot_id === item.id) }
    const read = { capture: alone, processing: { ...processing, jobs } as never, match: own }
    fields.set(item.id, lotFields(read, item.id))
  }
  const given = new Map(
    [...facts].map(([id, row]) => [id, JSON.parse(row.value) as Record<string, unknown>]),
  )
  return { capture, processing, match, fields, facts: given }
}

type Now = Awaited<ReturnType<typeof readNow>>

/** The steps after which the server counts a lot's items again. */
const COUNTED = new Set<Event['kind']>(['correct', 'same_item', 'move', 'media'])
const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

/** The operator's value for a field, from Capture and the Part InvenTree lists for a decision. */
function operatorValue(now: Now, item: Lot, field: ValueField): OperatorValue | undefined {
  if (field !== 'mpn' && field !== 'manufacturer') {
    return operatorFactValue(now.capture, item.id, field)
  }
  const choice = now.capture.parts.find((part) => part.id === item.part_subject_id)?.choice
  if (choice?.mode === 'create' && choice.spec.manufacturer) {
    const { company, mpn: given } = choice.spec.manufacturer
    return field === 'mpn'
      ? { via: 'edit', value: given }
      : { via: 'edit', value: { company_pk: (company as { pk: string }).pk } }
  }
  const decision = now.match.lots.find((entry) => entry.lot_id === item.id)
  const basis = decision?.outcome?.basis
  const decided =
    basis?.kind === 'decision' &&
    (basis.decision === 'add_stock' || basis.decision === 'fill_gaps') &&
    choice?.mode === 'set' &&
    // A Part linked since is decided only once its search settles; until then the decision in
    // force is about the Part before it.
    decision?.target?.part_pk === choice.value.pk
      ? PARTS.find((part) => part.pk === choice.value.pk)
      : undefined
  if (decided?.rows.length !== 1) {
    // A Part that lists none gives nothing, and what one listing several gives is only checked for
    // being true.
    return undefined
  }
  const [row] = decided.rows
  return field === 'mpn'
    ? { via: 'match', value: row.mpn }
    : { via: 'match', value: { company_pk: row.maker.pk } }
}

/** A lot's value in force: the operator's, or what its last facts record says, in record form. */
function valueNow(now: Now, lotId: string, field: ReliedField): RecordValue | null {
  const sent = operatorFactValue(now.capture, lotId, field)
  if (sent && 'value' in sent) {
    return sent.value
  }
  const fact = now.facts.get(lotId)?.[field] as { value?: unknown; determined?: false } | undefined
  if (!fact) {
    return null
  }
  if (fact.determined === false) {
    return { unknown: true }
  }
  // Review's Keep records a "new" item as unopened.
  return fact.value === 'new' ? 'unopened' : (fact.value as RecordValue)
}

const refNow = (now: Now, lotId: string, field: ReliedField) =>
  valueRef(lotId, field, valueNow(now, lotId, field))

/** The value in force as a notice words it. */
function textNow(now: Now, lotId: string, field: ReliedField) {
  const sent = operatorFactValue(now.capture, lotId, field)
  const given = sent && 'value' in sent ? 'operator' : 'agent'
  return valueText(field, valueNow(now, lotId, field), given)
}

type Cited = ProcessingRelianceDto['sources'][number]

interface Relying {
  id: string
  lineage: string
  lot: string
  stale: boolean
  /** A proposal it cites is stale. */
  rested: boolean
  fields: string[]
  sources: Cited[]
  values: { lot_id: string; field: ReliedField; ref: string }[]
}

/** Every `research/1`, with what it rests on and whether it is stale. */
async function relyingOutputs(batch: Batch) {
  const stale = (id: string) =>
    `EXISTS (SELECT 1 FROM processing_proposal_stale s WHERE s.proposal_id=${id})`
  const rows = await batch.fixture.db.pool.query<Relying>(
    `SELECT p.id, processing_proposal_job(p.id) AS lineage, v.value->>'subject_id' AS lot,
       ${stale('p.id')} AS stale,
       EXISTS (SELECT 1 FROM jsonb_array_elements(p.relies_on->'sources') c
               WHERE c->>'kind'='proposal' AND ${stale("(c->>'proposal_id')::uuid")}) AS rested,
       p.relies_on->'fields' AS fields, p.relies_on->'sources' AS sources,
       COALESCE(p.relies_on->'values', '[]') AS values
     FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id AND j.batch_id=$1
     CROSS JOIN LATERAL (SELECT convert_from(p.value_bytes,'UTF8')::jsonb AS value) v
     WHERE v.value->>'schema_version'='research/1'`,
    [batch.batchId],
  )
  return rows.rows
}

/** Whether what an output rests on besides its values changed in this step. */
function restMoved(output: Relying, step: Event | undefined, before: Now, now: Now) {
  const partOf = ({ capture }: Now) => {
    const item = capture.lots.find((entry) => entry.id === output.lot)
    const part = capture.parts.find((entry) => entry.id === item?.part_subject_id)
    return [item?.part_subject_id, part?.choice]
  }
  // The coarse quantity stales an output for any word on it, unless its values say which it used.
  const named = output.values.some(({ field }) => field === 'quantity')
  const coarse = output.fields.includes('quantity') && (!named || !step)
  const moved = (source: Cited) => {
    if (source.kind === 'evidence_observation') {
      const item = now.capture.evidence_observations.find(
        ({ id }) => id === source.evidence_observation_id,
      )
      return item?.revision !== source.revision
    }
    const lot = now.capture.lots.find(
      ({ id }) => source.kind === 'observation_set' && id === source.lot_id,
    )
    return source.kind === 'observation_set' && lot?.observation_set_version !== source.version
  }
  return (
    coarse ||
    output.rested ||
    // Removed evidence stales what cites it, whatever Capture shows of it.
    step?.kind === 'media' ||
    !sameJson(partOf(before), partOf(now)) ||
    output.sources.some(moved)
  )
}

/** A `value` item, with the lineage told. */
interface ToldItem {
  key: string
  lineage: string
  item: SessionRevisionV2Dto
  values: ValueChange[]
  stale: string[]
}

/**
 * What outputs rest on, after each step: each current one names every value as it is now, each made
 * stale by a changed value has its session told that value, one that nothing touched stays current,
 * and nobody in the batch is told anything else.
 */
class Reliances {
  #before: Relying[] = []
  readonly #told: Set<string>
  readonly #record: ValueRecord

  /** `told` holds the items not to look at: those the run sent itself, and each once seen. */
  constructor(told: Set<string>, record: ValueRecord) {
    this.#told = told
    this.#record = record
  }

  async check(batch: Batch, step: Event | undefined, before: Now, now: Now) {
    const outputs = await relyingOutputs(batch)
    const live = now.capture.lots.filter((item) => !item.retired).map((item) => item.id)
    for (const lotId of live) {
      for (const field of RELIED_VALUE_FIELDS) {
        const stands = textNow(now, lotId, field)
        const what = JSON.stringify([step, lotId, field])
        assert.strictEqual(stands, this.#record.inForce(lotId, field), `not what was sent: ${what}`)
      }
    }
    const moved = ({ lot_id: lotId, field }: { lot_id: string; field: ReliedField }) =>
      refNow(before, lotId, field) !== refNow(now, lotId, field)
    const told = await this.#newItems(batch)
    this.#checkTold(told, outputs, step, now, moved)

    for (const output of outputs.filter((item) => live.includes(item.lot))) {
      const what = JSON.stringify([step, output])
      const was = this.#before.find((item) => item.id === output.id)
      const changed = output.values.filter(moved)
      if (!output.stale) {
        for (const { lot_id: lotId, field, ref } of output.values) {
          assert.strictEqual(ref, refNow(now, lotId, field), `current on a changed value: ${what}`)
        }
        if (step?.kind === 'quantity' && step.value === 'kept' && output.values.length) {
          saw('kept on a value set again')
        }
        continue
      }
      if (was?.stale !== false) {
        continue
      }
      if (!changed.length) {
        assert.isTrue(restMoved(output, step, before, now), `stale for nothing: ${what}`)
        continue
      }
      const item = told.find(({ stale }) => stale.includes(output.id))
      assert.isDefined(item, `stale and untold: ${what}`)
      assert.strictEqual(item!.lineage, output.lineage, what)
      assert.includeMembers(
        item!.values.map((change) => change.field),
        changed.map((value) => value.field),
        what,
      )
      saw('staled by a value')
      if (step?.kind === 'same_item') {
        const observed = output.sources.some(({ kind }) => kind === 'evidence_observation')
        saw(`followed a count${observed ? ' it also saw' : ''}`)
      }
    }
    this.#before = outputs
  }

  #checkTold(
    told: readonly ToldItem[],
    outputs: readonly Relying[],
    step: Event | undefined,
    now: Now,
    moved: (value: ValueChange) => boolean,
  ) {
    for (const { item, values, stale, lineage } of told) {
      const what = JSON.stringify([step, item])
      const own = outputs.filter(
        (output) => output.lineage === lineage && stale.includes(output.id),
      )
      for (const change of values) {
        assert.strictEqual(change.ref, refNow(now, change.lot_id, change.field), what)
        assert.strictEqual(change.to, this.#record.inForce(change.lot_id, change.field), what)
        assert.isTrue(moved(change), `told of a value that didn't change: ${what}`)
        const used = own.some(({ values: relied }) =>
          relied.some((value) => value.lot_id === change.lot_id && value.field === change.field),
        )
        assert.isTrue(used, `told of a value none of its outputs used: ${what}`)
        saw(`told value ${change.field}`)
      }
      const source = (item.source as { kind: string }).kind
      assert.strictEqual(source, step?.kind === 'facts' ? 'session' : 'operator', what)
      const items = told.filter((other) => other.lineage === lineage)
      assert.strictEqual(
        new Set(items.map(({ key }) => wholeKey(key))).size,
        1,
        `told twice in one write: ${what}`,
      )
    }
  }

  /** The value items any session of the batch was sent since the last check. */
  async #newItems(batch: Batch): Promise<ToldItem[]> {
    const rows = await batch.fixture.db.pool.query<{
      key: string
      lineage: string
      item: SessionRevisionV2Dto
    }>(
      `SELECT i.idempotency_key AS key, i.session_lineage_id AS lineage, i.payload AS item
       FROM agent_session_inbox i JOIN agent_session_lineage l ON l.id=i.session_lineage_id
       WHERE l.batch_id=$1 AND i.idempotency_key LIKE 'value:%' ORDER BY i.seq`,
      [batch.batchId],
    )
    const fresh = rows.rows.filter(({ key }) => !this.#told.has(wholeKey(key)))
    fresh.forEach(({ key }) => this.#told.add(wholeKey(key)))
    return fresh.map((row) => ({
      ...row,
      values: (row.item.changes ?? []).filter((change) => change.kind === 'value'),
      stale: (row.item.changes ?? []).flatMap((change) =>
        change.kind === 'proposal' ? [change.proposal_id] : [],
      ),
    }))
  }
}

/**
 * After an answer, every session but the asker whose current output used the lot's quantity has it
 * once, wherever its notices put it, and nobody has it twice.
 */
async function checkAnswerTold(
  batch: Batch,
  questionId: string,
  lotId: string,
  before: readonly Relying[],
) {
  const sent = await batch.fixture.db.pool.query<{ lineage: string; times: number }>(
    `SELECT i.session_lineage_id AS lineage, count(*)::int AS times
     FROM agent_session_inbox i JOIN agent_session_lineage l ON l.id=i.session_lineage_id
     CROSS JOIN LATERAL jsonb_array_elements(i.payload->'changes') c
     WHERE l.batch_id=$1 AND i.kind='revision' AND c->>'question_id'=$2 GROUP BY 1`,
    [batch.batchId, questionId],
  )
  const times = new Map(sent.rows.map((row) => [row.lineage, row.times]))
  assert.isFalse(times.has(batch.leadJob), 'the asker told of its own answer')
  for (const [lineage, count] of times) {
    assert.strictEqual(count, 1, `told an answer twice: ${lineage}`)
  }
  const used = before.filter(
    ({ stale, lot, fields, values }) =>
      !stale &&
      lot === lotId &&
      (fields.includes('quantity') || values.some(({ field }) => field === 'quantity')),
  )
  for (const { lineage } of used) {
    assert.isTrue(times.has(lineage), `not told an answer: ${lineage}`)
    saw('told an answer')
  }
}

/** The key of the item a part belongs to, or the item's own. */
const wholeKey = (key: string) => key.replace(/:part\d+$/, '')

interface Expected {
  key: string
  proposalId: string
  lot: string
  field: ValueField
  pair: string
  agent: string
}

/** Every override of a lot: the agent's values as `given` had them against the operator's `now`. */
function overridesIn(given: Now, now: Now, item: Lot, record: ValueRecord): Expected[] {
  return [...RELIED_VALUE_FIELDS, 'mpn' as const, 'manufacturer' as const].flatMap((field) => {
    const placed = given.fields.get(item.id)?.find((entry) => entry.key === field)
    const operator = operatorValue(now, item, field)
    const output = placed && record.output(placed.proposal_id)
    if (output?.lot !== item.id || !operator || !('value' in operator)) {
      return []
    }
    const company = field === 'manufacturer' ? output.companyPk : undefined
    const agent: LotField = company ? { ...placed!, value: { company_pk: company } } : placed!
    const { value } = operator
    const same =
      field === 'mpn'
        ? partNumber(agent.text) === partNumber(value as string)
        : typeof value === 'object' &&
          'company_pk' in value &&
          companiesAgree(COMPANIES.get(value.company_pk)!, agent.text)
    if (same) {
      return []
    }
    const override = valueOverride({ field, agent, operator })
    return override
      ? [
          {
            key: `${item.id}:${field}:${override.pair}`,
            proposalId: agent.proposal_id,
            lot: item.label,
            field,
            pair: override.pair,
            agent: agent.text,
          },
        ]
      : []
  })
}

/** Each lineage's told overrides, checking that none repeats and that each new one is true. */
async function toldByLineage(batch: Batch, record: ValueRecord, checked: Set<string>) {
  const lineages = await batch.fixture.db.pool.query<{ id: string }>(
    'SELECT id FROM processing_job WHERE batch_id=$1',
    [batch.batchId],
  )
  const told = new Map<string, Set<string>>()
  for (const { id } of lineages.rows) {
    const keys = new Set<string>()
    for (const { overrides, item } of await overrideItems(batch, id)) {
      assert.deepEqual((item.source as { kind: string }).kind, 'operator')
      for (const change of overrides) {
        const key = `${change.lot_id}:${change.field}:${change.pair}`
        assert.isFalse(keys.has(key), `told twice on ${id}: ${JSON.stringify(change)}`)
        assert.notStrictEqual(change.agent_value, change.operator_value, JSON.stringify(change))
        assert.isString(change.agent_value)
        assert.isString(change.operator_value)
        keys.add(key)
        if (!checked.has(`${id}:${key}`)) {
          record.check(id, change)
          checked.add(`${id}:${key}`)
          saw(`true ${change.field} (${change.via})`)
        }
      }
    }
    told.set(id, keys)
  }
  return told
}

/** Whether a session still works, or will, for the lineage that gave the proposal. */
async function originator(batch: Batch, proposalId: string) {
  const rows = await batch.fixture.db.pool.query<{ lineage: string; live: boolean }>(
    `SELECT j.id AS lineage,
       (j.state='unclaimed' OR a.state NOT IN ('cancelled','superseded')) AS live
     FROM processing_job j LEFT JOIN processing_attempt a ON a.id=j.current_attempt_id
     WHERE j.id=processing_proposal_job($1)`,
    [proposalId],
  )
  return rows.rows[0]
}

/** Whether a wake would queue the lead now, rolled back so its turn can go on. */
async function wouldQueue(batch: Batch) {
  const undone = new Error('rolled_back')
  let queued = false
  await transaction(batch.fixture.runner.pool, async (client) => {
    queued = (await queueSessionResume(client, batch.leadJob)) !== undefined
    throw undone
  }).catch((error: unknown) => {
    if (error !== undone) {
      throw error
    }
  })
  return queued
}

async function run(
  batch: Batch,
  reader: Awaited<ReturnType<typeof fakeMatchReader>>['reader'],
  { events, responses }: { events: Event[]; responses: Response[] },
  trace: string[],
) {
  const { fixture, batchId } = batch
  const { pool } = fixture.db
  const session = tools(batch)
  let lead = await running(fixture, batch.leadAttempt)
  /** Value items the run sent itself, which no write of the server's explains. */
  const synthetic = new Set<string>()
  /** What each lot's Research last read of its values, which it writes from. */
  const readings = new Map<string, ValuesEntry>()
  const responding = sessionResponses(batch, LABELS, () => lead)
  const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
  const refs = await catalogue(batch)
  const dale = { ...refs.company, observation_id: randomUUID(), pk: '63' }
  await observeMaker(batch, dale.observation_id, dale.pk, COMPANIES.get(dale.pk)!)
  const record = new ValueRecord(PARTS, COMPANIES)
  const reliances = new Reliances(synthetic, record)
  const checked = new Set<string>()
  // Forming the batch published these.
  const formed = await pool.query<{ id: string; lineage: string; value: string }>(
    `SELECT p.id, a.job_id AS lineage, convert_from(p.value_bytes,'UTF8') AS value
     FROM processing_proposal p JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id AND j.batch_id=$1
     JOIN processing_message m ON m.id=p.message_id ORDER BY a.number, m.sequence`,
    [batchId],
  )
  for (const { id, lineage, value } of formed.rows) {
    record.stored(id, lineage, JSON.parse(value) as StoredOutput)
  }
  await grantMedia(pool, fixture.api.name, 'api')
  // By ID, as a merged amendment renames its lot.
  const opened = await snapshotOf(fixture, batchId)
  const lotIds = LABELS.map((label) => opened.lots.find((item) => item.label === label)!.id)
  const lotOf = (snapshot: CaptureSnapshotDto, index: number) =>
    snapshot.lots.find((item) => item.id === lotIds[index])!
  const firstObservation = (snapshot: CaptureSnapshotDto, item: Lot) =>
    snapshot.evidence_observations.find((entry) => entry.id === item.evidence_observation_ids[0])
  const readBrief = async () => {
    const brief = await result(session.read_batch(lead, {}))
    assert.strictEqual(brief.ok, true, JSON.stringify(brief))
    return snapshotOf(fixture, batchId)
  }
  let read = await readBrief()
  const reliance = (index: number) => {
    const item = lotOf(read, index)
    const observation = firstObservation(read, item)
    if (!observation || item.observation_set_version === null) {
      return undefined
    }
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    return {
      lot: item,
      observation,
      reading,
      sources: [
        note,
        { kind: 'observation_set', lot_id: item.id, version: item.observation_set_version },
        { ...reading, revision: observation.revision },
      ],
    }
  }
  const edit = async (change: Record<string, unknown>) => {
    const before = await snapshotOf(fixture, batchId)
    const { status } = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: chosenOn(before.evidence_observations, change),
    })
    if (status === 200) {
      record.edited(change as CaptureEditDto['change'], before)
    }
    return status
  }

  /** Records what the lead published about a lot. */
  const gave = (
    published: { ok?: unknown; id?: unknown },
    schema: string,
    lotId: string,
    values: Parameters<ValueRecord['publish']>[1]['values'],
  ) => {
    if (published.ok) {
      record.publish(String(published.id), { lot: lotId, lineage: batch.leadJob, schema, values })
    }
  }

  /** Runs one event: the lots a writer judged, or none for one that writes no value. */
  const act = async (step: Event, before: Now): Promise<{ outcome: string; lots: number[] }> => {
    const written = (outcome: string | number, ...lots: number[]) => ({
      outcome: String(outcome),
      lots: outcome === 200 || outcome === 'published' ? lots : [],
    })
    const fresh = before.capture
    switch (step.kind) {
      case 'read':
        read = await readBrief()
        return written('read')
      case 'facts': {
        const relied = reliance(step.lot)
        if (!relied) {
          return written('no observation')
        }
        const from = { confidence: 'high', sources: [relied.reading] }
        const published = await result(
          session.propose(lead, {
            proposal: {
              schema_version: 'examine-facts/1',
              subject_id: relied.lot.id,
              summary: 'The lot as counted.',
              sources: [note],
              relies_on: { fields: ['quantity'], sources: relied.sources },
              quantity:
                step.quantity === 'undetermined'
                  ? {
                      determined: false,
                      why: 'The label is torn across the count.',
                      question: { prompt: 'How many parts are on the reel?', free_text: true },
                    }
                  : { value: step.quantity, basis: 'Printed on the reel.', ...from },
              packaging: { value: { kind: step.packaging, seal: 'opened' }, ...from },
              condition: { value: step.condition, ...from },
            },
          }),
        )
        gave(published, 'examine-facts/1', relied.lot.id, {
          quantity: step.quantity === 'undetermined' ? 'not determined' : step.quantity,
          packaging: `${step.packaging}, opened`,
          condition: step.condition,
        })
        return written(published.ok ? 'published' : String(published.error), step.lot)
      }
      case 'identity': {
        const relied = reliance(step.lot)
        if (!relied) {
          return written('no observation')
        }
        const published = await result(
          session.propose(lead, {
            proposal: {
              schema_version: 'examine-identity/2',
              subject_id: relied.lot.id,
              summary: 'What the lot is.',
              sources: [note],
              relies_on: { fields: ['identity'], sources: relied.sources },
              markings: [{ observation_id: relied.observation.id, text: [relied.lot.label] }],
              candidates: [
                {
                  mpn: MPNS[step.mpn],
                  manufacturer: MAKERS[step.maker],
                  confidence: 'high',
                  sources: [relied.reading],
                },
              ],
            },
          }),
        )
        gave(published, 'examine-identity/2', relied.lot.id, {
          mpn: MPNS[step.mpn],
          manufacturer: MAKERS[step.maker],
        })
        return written(published.ok ? 'published' : String(published.error), step.lot)
      }
      case 'quantity': {
        const item = lotOf(fresh, step.lot)
        const held: Partial<Record<typeof step.value, unknown>> = {
          500: '500',
          480: '480',
          kept: valueNow(before, item.id, 'quantity'),
          counted: String(lotItemCount(fresh.evidence_observations, item.id) ?? ''),
        }
        const set = step.value in held
        const value = held[step.value]
        if (set && !(typeof value === 'string' && value)) {
          return written(`nothing ${step.value}`)
        }
        const quantity = set ? { mode: 'set', value } : { mode: step.value }
        return written(await edit({ kind: 'lot', id: item.id, quantity }), step.lot)
      }
      case 'stock': {
        const item = lotOf(fresh, step.lot)
        const values = {
          packaging: [
            { kind: 'bag', seal: 'opened' },
            { kind: 'reel', seal: 'sealed' },
          ],
          batch: ['2318', '2401'],
          condition: ['unopened', 'damaged'],
        }[step.field as 'packaging' | 'batch' | 'condition']
        const picked = step.value === 'first' ? values[0] : values[1]
        const selection = ['first', 'second'].includes(step.value)
          ? { mode: 'set', value: picked }
          : { mode: step.value }
        const held = fresh.stock.lots.find((entry) => entry.lot_id === item.id) as
          Record<string, unknown> | undefined
        const base = { [step.field]: held?.[step.field] ?? { mode: 'inherit' } }
        const stock = { [step.field]: selection, base }
        return written(await edit({ kind: 'lot', id: item.id, stock }), step.lot)
      }
      case 'default': {
        const packaging =
          step.value === 'unset'
            ? { mode: 'unset' }
            : { mode: 'set', value: { kind: step.value, seal: 'opened' } }
        const change = settingsSave(fresh, { stock: { packaging } as never })
        return written(await edit(change), 0, 1)
      }
      case 'start': {
        const item = lotOf(fresh, step.lot)
        if (item.part_subject_id) {
          return written('has a Part')
        }
        const beside = lotOf(fresh, 1 - step.lot)
        const both = step.both && !beside.part_subject_id
        const status = await edit({
          kind: 'start_part',
          label: item.label,
          lot_ids: both ? [item.id, beside.id] : [item.id],
          spec: {
            name: item.label,
            category: refs.category,
            parameters: [],
            manufacturer: { company: step.dale ? dale : refs.company, mpn: MPNS[step.mpn] },
            supplier: null,
            tags: [],
          },
        })
        return written(status, step.lot, ...(both ? [1 - step.lot] : []))
      }
      case 'link': {
        const part = lotOf(fresh, 1 - step.lot).part_subject_id
        const item = lotOf(fresh, step.lot)
        if (!part || part === item.part_subject_id) {
          return written('no other Part')
        }
        return written(await edit({ kind: 'lot', id: item.id, part_subject_id: part }), step.lot)
      }
      case 'merge_lots': {
        const review = previewedCommands(pool, fixture.config)
        const change = {
          kind: 'merge_lots' as const,
          lot_ids: [...lotIds],
          label: 'Merged',
          quantity: '960',
          part_subject_id: null,
          confirm_same_physical_contribution: true as const,
        }
        const expected = { expected_revision: fresh.revision }
        await review.restructure(batchId, randomUUID(), { ...expected, change })
        const merged = (await snapshotOf(fixture, batchId)).lots.find(
          (item) => item.label === 'Merged',
        )!
        record.merged(lotIds, merged.id, '960')
        lotIds.fill(merged.id)
        return written(200, 0)
      }
      case 'answer_field': {
        const { questions } = (await fixture.http(`/batches/${batchId}/field-questions`))
          .value as FieldQuestionsDto
        const asked = questions.find((question) => question.field === 'quantity')
        if (!asked) {
          return written('nothing asked')
        }
        const answered = await fixture.http(`/batches/${batchId}/field-answers`, {
          lot_id: asked.lot_id,
          field: asked.field,
          basis: asked.basis,
          expected_capture_revision: fresh.revision,
          answer: { kind: 'number', value: '42' },
        })
        if (answered.status === 200) {
          record.sent(asked.lot_id, 'quantity', '42', 'answer')
        }
        const index = lotIds.indexOf(asked.lot_id)
        return written(answered.status, index)
      }
      case 'answer_question': {
        const item = lotOf(fresh, step.lot)
        const asked = await result(
          session.ask(lead, { ...syntheticQuestion(item.id), conflict: randomUUID() }),
        )
        if (!asked.ok || asked.existing_question) {
          return written(asked.ok ? 'already asked' : String(asked.error))
        }
        const using = await relyingOutputs(batch)
        const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
          schema_version: 'bench-intake-answer/2',
          expected_question_revision: '1',
          expected_capture_revision: fresh.revision,
          attempt_id: batch.leadAttempt,
          input_sha256: (await inputOf(fixture, batch.leadAttempt)).digest,
          steps: [
            { step_id: 'left', value: { kind: 'number', value: step.value, basis: 'counted' } },
            { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
          ],
        })
        if (answered.status === 200) {
          record.sent(item.id, 'quantity', step.value, 'answer')
          await checkAnswerTold(batch, String(asked.id), item.id, using)
        }
        return written(answered.status, step.lot)
      }
      case 'match': {
        for (const settled of await settleMatch(fixture, reader)) {
          saw(`settled ${settled}`)
        }
        const { questions } = (await fixture.http(`/batches/${batchId}/match`))
          .value as BatchMatchDto
        const asked = questions.find((question) => question.state === 'open')
        if (!asked) {
          return written('nothing asked')
        }
        const answer = asked.steps[0].answer
        const options = answer.kind === 'choice' ? answer.options : []
        const option = options[step.pick % options.length]
        const answered = await fixture.http(
          `/batches/${batchId}/match/questions/${asked.id}/answers`,
          {
            expected_question_revision: asked.revision,
            steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option.id } }],
          },
        )
        saw(`match option ${option.id.replace(/_\d+$/, '')} ${answered.status}`)
        if (answered.status === 200) {
          const { lots, parts } = await snapshotOf(fixture, batchId)
          const item = lots.find((entry) => entry.id === asked.lot_id)
          const choice = parts.find((part) => part.id === item?.part_subject_id)?.choice
          const adds = /^(add_stock|fill_gaps)_/.test(option.id) && choice?.mode === 'set'
          const was = fresh.lots.find((entry) => entry.id === asked.lot_id)
          // A decision that adds to no Part leaves a lot on its own draft, as the operator named it.
          const kept = was?.part_subject_id && was.part_subject_id === item?.part_subject_id
          if (adds || !kept) {
            record.identified(asked.lot_id, adds ? { part: choice.value.pk } : undefined)
          }
        }
        const index = lotIds.indexOf(asked.lot_id)
        return written(answered.status, ...(index < 0 ? [] : [index]))
      }
      case 'brief': {
        const item = lotOf(fresh, step.lot)
        const { research, state } = await researching(item)
        if (!research) {
          return written(`Research is ${state}`)
        }
        const entry = await readValues(batch, research.attempt_id, item.id)
        if (!entry) {
          return written('withheld')
        }
        for (const slot of entry.values) {
          assert.strictEqual(slot.ref, refNow(before, item.id, slot.field), JSON.stringify(slot))
          const text = valueText(slot.field, slot.value ?? null, slot.from?.kind)
          assert.strictEqual(text, record.inForce(item.id, slot.field), JSON.stringify(slot))
        }
        readings.set(item.id, entry)
        return written('read')
      }
      case 'uses': {
        const item = lotOf(fresh, step.lot)
        if (step.fresh) {
          await act({ kind: 'brief', lot: step.lot }, before)
        }
        const { research, state } = await researching(item)
        const given = readings.get(item.id)
        if (!research || !given) {
          return written(research ? 'nothing read' : `Research is ${state}`)
        }
        const { note: cited, reliesOn } = citations(
          (await inputOf(fixture, research.attempt_id)).manifest,
        )
        const values = given.values
          .filter(({ field }) => step.named.includes(field))
          .map(({ field, ref }) => ({ lot_id: item.id, field, ref }))
        const fields = step.coarse ? ['identity', 'quantity'] : ['identity']
        const observation = step.cites ? firstObservation(fresh, item) : undefined
        const observed = observation
          ? [
              {
                kind: 'evidence_observation',
                evidence_observation_id: observation.id,
                revision: observation.revision,
              },
            ]
          : []
        const token = await caughtUp(research.attempt_id)
        const published = await result(
          session.propose(token, {
            proposal: {
              schema_version: 'research/1',
              subject_id: item.id,
              summary: 'Written from the lot’s values.',
              sources: [cited],
              relies_on: {
                ...reliesOn,
                sources: [...reliesOn.sources, ...observed],
                fields,
                ...(values.length ? { values } : {}),
              },
              notes: [{ record: 'stock', text: 'As the lot is packed.' }],
            },
          }),
        )
        const changed = values.some(({ field, ref }) => ref !== refNow(before, item.id, field))
        const what = JSON.stringify([published, values])
        assert.isFalse(published.ok && changed, `took a changed value: ${what}`)
        assert.isFalse(published.ok && step.coarse && !values.length, `took no value: ${what}`)
        if (/changed since you read it/.test(String(published.message))) {
          assert.isTrue(changed, `refused a value still in force: ${what}`)
          saw('refused a changed value')
        }
        if (published.ok) {
          record.publish(String(published.id), {
            lot: item.id,
            lineage: research.job_id,
            schema: 'research/1',
            values: {},
          })
          saw(`used ${values.length ? 'values' : 'none'}`)
        }
        return written(published.ok ? 'published' : String(published.error), step.lot)
      }
      case 'prepare': {
        const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
        const scope = {
          expected_batch_revision: fresh.revision,
          selected_lot_ids: [lotOf(fresh, step.lot).id],
        }
        const checkedNow = await transaction(pool, (client) =>
          checkedSelection(client, config, batchId, scope),
        ).then(
          () => 200,
          (error: unknown) => String(error),
        )
        return written(checkedNow, step.lot)
      }
      case 'long_value':
        await longValue(fresh)
        return written('sent')
      case 'research': {
        const item = lotOf(fresh, step.lot)
        const { research, state } = await researching(item)
        if (!research) {
          return written(`Research is ${state}`)
        }
        const { manifest } = await inputOf(fixture, research.attempt_id)
        const cited = citations(manifest)
        const evidence = { confidence: 'high', sources: [cited.note] }
        const values = step.choice
          ? {
              schema_version: 'research/1',
              manufacturer: {
                company: { choice: 'existing', reference: refs.company, ...evidence },
                mpn: MPNS[step.mpn],
                ...evidence,
              },
            }
          : {
              schema_version: 'research-identity/1',
              resolution: 'resolved',
              mpn: MPNS[step.mpn],
              mpn_evidence: evidence,
              manufacturer: MAKERS[step.maker],
              manufacturer_evidence: evidence,
            }
        const token = await caughtUp(research.attempt_id)
        const published = await result(
          session.propose(token, {
            proposal: {
              subject_id: item.id,
              summary: 'What Research found.',
              sources: [cited.note],
              relies_on: cited.reliesOn,
              ...values,
            },
          }),
        )
        saw(`research ${step.choice ? 'choice' : 'amendment'} ${published.ok}`)
        if (published.ok) {
          record.publish(String(published.id), {
            lot: item.id,
            lineage: research.job_id,
            schema: values.schema_version,
            values: {
              mpn: MPNS[step.mpn],
              manufacturer: step.choice ? 'Lite-On' : MAKERS[step.maker],
            },
            ...(step.choice ? { companyPk: refs.company.pk } : {}),
          })
        }
        if (published.ok && step.merge) {
          const merged = await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
          trace.push(`  ${merged.join()}`)
        }
        return written(published.ok ? 'published' : String(published.error), step.lot)
      }
      case 'merge':
        return written(
          (await applyPendingIdentityWork(fixture.writer.pool, fixture.config)).join() || 'none',
        )
      case 'correct': {
        const item = lotOf(fresh, step.lot)
        const id = item.evidence_observation_ids[step.item]
        const observation = fresh.evidence_observations.find((entry) => entry.id === id)
        if (!observation || observation.region.kind !== 'pixels') {
          return written('nothing to correct')
        }
        const width = observation.region.width > 2 ? observation.region.width - 1 : 2
        const marking = observation.readings.markings[0] === 'one' ? 'other' : 'one'
        const status = await edit({
          kind: 'observation',
          observation_id: observation.id,
          evidence_version_id: observation.evidence_version_id,
          page: observation.page,
          region: step.what === 'region' ? { ...observation.region, width } : observation.region,
          ...(step.what === 'reading' ? { readings: { markings: [marking] } } : {}),
          ...(step.what === 'count' ? { visible_count: (observation.visible_count ?? 0) + 1 } : {}),
        })
        return written(status, step.lot)
      }
      case 'same_item': {
        const [first, second] = lotOf(fresh, step.lot).evidence_observation_ids
        if (!first || !second) {
          return written('one observation')
        }
        const marked = fresh.evidence_observations.find((item) => item.id === second)?.same_item_as
        const status = await edit({
          kind: 'observation_same_item',
          observation_id: second,
          same_as: marked ? null : first,
        })
        return written(status, step.lot)
      }
      case 'confirm': {
        const { records } = await recordsWithProcessing(fixture.api.pool, fixture.config, batchId)
        const record = records.records.find(
          (item) => item.key === `stock_item:${lotOf(fresh, step.lot).id}`,
        )
        const value = record?.proposed_values?.find((item) => item.confirm)
        return value?.confirm
          ? written(await edit(value.confirm), step.lot)
          : written('nothing to confirm')
      }
      case 'bulk': {
        const review = previewedCommands(pool, fixture.config)
        return review
          .bulkEdit(batchId, randomUUID(), {
            expected_revision: fresh.revision,
            lot_ids: lotIds,
            change: { quantity: { mode: 'set', value: step.value } },
          })
          .then(
            () => {
              lotIds.forEach((id) => record.sent(id, 'quantity', step.value))
              return written(200, 0, 1)
            },
            () => written('refused'),
          )
      }
      case 'turn':
        return written(await turn(step), step.lot)
      case 'move': {
        const observation = firstObservation(fresh, lotOf(fresh, step.from))
        if (!observation) {
          return written('nothing to move')
        }
        const status = await edit({
          kind: 'observation_move',
          observation_id: observation.id,
          lot_id: lotOf(fresh, 1 - step.from).id,
        })
        return written(status, 0, 1)
      }
      case 'media': {
        const rows = await pool.query<{ revision: string; evidence_id: string }>(
          `SELECT b.revision::text, v.evidence_id FROM media_batch b
           JOIN capture_evidence_observation o ON o.batch_id=b.batch_id
           JOIN media_version v ON v.id=o.evidence_version_id
           WHERE b.batch_id=$1 ORDER BY o.id LIMIT 1`,
          [batchId],
        )
        const [{ revision, evidence_id: evidenceId }] = rows.rows
        const change = { kind: step.change as 'remove' | 'restore', evidence_ids: [evidenceId] }
        return confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: revision,
          change,
        }).then(
          () => written(`${step.change}d`),
          () => written('refused'),
        )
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
          low_confidence: step.low as 'provisional' | 'holding',
        })
        return written('saved')
      }
      case 'idle':
        return written(await idle(step.seconds, step.chat))
      case 'acknowledge':
        await acknowledge(lead)
        return written('acknowledged')
    }
  }

  /** The lot's Research while it can still work, or why not. */
  const researching = async (item: Lot) => {
    const row = (await batch.successors(item.id)).find((job) => job.stage === 'research')
    const works = row && ['queued', 'running'].includes(row.attempt_state)
    return { research: works ? row : undefined, state: row?.attempt_state ?? 'not queued' }
  }

  /** A Research session that has read its inbox, as it must before it publishes. */
  const caughtUp = async (attemptId: string) => {
    const token = await running(fixture, attemptId)
    const page = await result(session.read_inbox(token, { after_seq: '0' }))
    await result(session.read_inbox(token, { after_seq: '0', read_token: page.read_token }))
    return token
  }

  /**
   * A value notice too long for one item, whose later parts hold no value, on the lead's lineage,
   * the one whose wakes are checked. A write that stales over a hundred outputs sends one.
   */
  const longValue = async (capture: CaptureSnapshotDto) => {
    const [item] = capture.lots
    const ref = valueRef(item.id, 'quantity', '500')
    const changes = [
      { kind: 'value' as const, lot_id: item.id, field: 'quantity' as const, to: '500', ref },
      ...Array.from({ length: 101 }, () => ({
        kind: 'proposal' as const,
        proposal_id: randomUUID(),
        proposal_kind: 'research/1' as const,
        state: 'stale' as const,
        reason: 'operator_correction' as const,
      })),
    ]
    const key = `value:${randomUUID()}:1:${batch.leadJob}`
    synthetic.add(key)
    await transaction(fixture.api.pool, (client) =>
      notifyRevisionOnce(
        client,
        batch.leadJob,
        key,
        { fields: ['quantity'], reason: 'The quantity changed.', changes },
        { origin: { by: 'operator' }, briefRevision: capture.revision },
      ),
    )
  }

  /** Reads the lead's whole inbox: each read acknowledges the items up to its `after_seq`. */
  const acknowledge = async (token: string) => {
    let after = '0'
    for (;;) {
      const page = await result(session.read_inbox(token, { after_seq: after }))
      assert.isTrue(page.ok, JSON.stringify(page))
      const last = page.items?.at(-1)
      if (!last) {
        return
      }
      after = last.seq
    }
  }

  /** The lead's unread items: any but a value notice wakes it, and those do once settled. */
  const pending = async () => {
    const rows = await pool.query<{ key: string; age: number }>(
      `SELECT i.idempotency_key AS key, extract(epoch FROM now() - i.created_at)::float8 AS age
       FROM agent_session_inbox i WHERE i.session_lineage_id=$1 AND i.seq > COALESCE(
         (SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1), 0)`,
      [batch.leadJob],
    )
    const quiet = rows.rows.filter((row) => /^(override|value):/.test(row.key))
    const others = rows.rows.filter((row) => !quiet.includes(row)).map((row) => row.key)
    const ages = quiet.map((row) => row.age)
    const settled = ages.length > 0 && (Math.min(...ages) >= 60 || Math.max(...ages) >= 300)
    return { others, ages, wakes: others.length > 0 || settled }
  }

  /**
   * The lead finishes with what its inbox holds, its notices aged: only settled notices, or any
   * other item, wake it. Then its turn goes on.
   */
  const idle = async (seconds: number, chat: boolean) => {
    if (chat) {
      const sent = await fixture.http(`/batches/${batchId}/processing/${batch.leadJob}/inbox`, {
        idempotency_key: randomUUID(),
        text: 'Go on.',
        attempt_id: batch.leadAttempt,
      })
      assert.strictEqual(Math.floor(sent.status / 100), 2, JSON.stringify(sent.value))
    }
    await ageNotices(batch, batch.leadJob, seconds)
    await pool.query("UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1", [
      batch.leadAttempt,
    ])
    const { others, ages, wakes } = await pending()
    const swept = (await selectPendingLineages(fixture.runner.pool, fixture.config, 20)).some(
      (row) => row.lineageId === batch.leadJob,
    )
    const queued = await wouldQueue(batch)
    const what = JSON.stringify({ others, ages })
    assert.strictEqual(swept, wakes, `the sweep of an idle lead with ${what}`)
    assert.strictEqual(queued, wakes, `the wake of an idle lead with ${what}`)
    await pool.query("UPDATE agent_session SET session_state='running' WHERE attempt_id=$1", [
      batch.leadAttempt,
    ])
    return wakes ? 'woken' : ages.length ? 'settling' : 'nothing pending'
  }

  /**
   * A turn of the lead's in which the operator sets a quantity, which it reads or never sees. It
   * settles through the runner, which queues it again only for what may wake it.
   */
  const turn = async (step: Extract<Event, { kind: 'turn' }>) => {
    await pool.query("UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1", [
      batch.leadAttempt,
    ])
    let status = 0
    const driver: SessionDriver = async ({ capability, onStarted }) => {
      await onStarted({ providerSessionId: `synthetic-${batchId}`, actualModel: 'synthetic' })
      await acknowledge(capability)
      status = await edit({
        kind: 'lot',
        id: lotIds[step.lot],
        quantity: { mode: 'set', value: step.value },
      })
      if (step.reads) {
        await acknowledge(capability)
      }
    }
    const deps = { ...batch.deps, drivers: { 'synthetic-session/1': driver } }
    const settled = await runSessionTurn(deps, batch.leadAttempt, new AbortController().signal)
    const left = await pending()
    trace.push(`  ${settled} with ${JSON.stringify(left)}`)
    assert.strictEqual(settled === 'queued', left.wakes, 'the turn settled as if it owed another')
    saw(`turn left ${left.ages.length ? 'overrides' : 'none'}, ${settled}`)
    lead = await running(fixture, batch.leadAttempt)
    return status
  }

  /** What the writer judged is told: before its own stale rows, and after them. */
  const checkTold = async (step: Event, before: Now, lots: readonly number[]) => {
    const now = await readNow(batch)
    if (COUNTED.has(step.kind)) {
      // Counting an item again moves the lot's own count, which the operator sent with it.
      for (const item of now.capture.lots) {
        const was = before.capture.lots.find((entry) => entry.id === item.id)
        if (item.quantity.mode === 'set' && !sameJson(was?.quantity, item.quantity)) {
          record.sent(item.id, 'quantity', item.quantity.value)
        }
      }
    }
    const told = await toldByLineage(batch, record, checked)
    const due = lots.flatMap((index) => {
      const item = lotOf(now.capture, index)
      // A decision unpins the research/1 choice it replaces before it is judged.
      const hidden = step.kind === 'start' ? overridesIn(before, now, item, record) : []
      return [...overridesIn(now, now, item, record), ...hidden]
    })
    for (const expected of due) {
      const { lineage, live } = await originator(batch, expected.proposalId)
      if (live) {
        assert.isTrue(
          told.get(lineage)?.has(expected.key),
          `untold after ${step.kind}: ${JSON.stringify(expected)}`,
        )
        saw(`told ${expected.field}`)
      }
    }
    return now
  }

  let now = await readNow(batch)
  for (const { id, quantity } of now.capture.lots) {
    // What the operator had counted before the run.
    if (quantity.mode === 'set') {
      record.sent(id, 'quantity', quantity.value)
    }
  }
  for (const [index, step] of events.entries()) {
    trace.push(JSON.stringify(step))
    const { outcome, lots } = await act(step, now)
    trace.push(`  ${outcome}`)
    saw(`${step.kind} ${outcome}`)
    const before = now
    now = await checkTold(step, now, lots)
    await reliances.check(batch, step, before, now)
    // After the step and before the next, so it lands between two calls of the lead's turn.
    const said = responses[index]
    if (said) {
      trace.push(`  ${JSON.stringify(said)} ${await responding.respond(said)}`)
      const answered = await readNow(batch)
      await reliances.check(batch, undefined, now, answered)
      now = answered
    }
  }
  await cancelled(batch, lotOf(now.capture, 0).id, edit)
}

/** A cancelled lead is told nothing more, whatever the operator replaces. */
async function cancelled(
  batch: Batch,
  lotId: string,
  edit: (change: Record<string, unknown>) => Promise<number>,
) {
  await batch.fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
    batch.leadAttempt,
  ])
  const before = (await overrideItems(batch, batch.leadJob)).length
  const status = await edit({ kind: 'lot', id: lotId, quantity: { mode: 'set', value: '7' } })
  assert.strictEqual(status, 200)
  assert.lengthOf(await overrideItems(batch, batch.leadJob), before)
}

describe('value-notices-sequence', () => {
  test(
    'random orders of agents’ values and the operator’s tell each override once and wake when settled',
    { timeout: runs('intake/value-notices') * RUN_MS + 60_000 },
    async (t) => {
      await check(
        'intake/value-notices',
        'agents-and-operator',
        [
          writing,
          opening,
          fc.array(event, { minLength: STEPS, maxLength: STEPS }),
          fc.array(fc.option(response, { nil: undefined, freq: 1 }), {
            minLength: STEPS,
            maxLength: STEPS,
          }),
          closing,
        ],
        async (written, opened, events, responses, closed) => {
          const batch = await formedBatch(t, { identify: true })
          const { fake, reader } = await fakeMatchReader(t, batch.fixture)
          await fake.seedMatch({
            parts: PARTS.map((part) => ({
              pk: Number(part.pk),
              name: part.name,
              ipn: `IPN-${part.pk}`,
            })),
            manufacturerParts: PARTS.flatMap((part) =>
              part.rows.map((row, index) => ({
                pk: Number(part.pk) * 10 + index,
                part: Number(part.pk),
                mpn: row.mpn,
                manufacturer: Number(row.maker.pk),
                manufacturer_name: row.maker.name,
              })),
            ),
          })
          const trace: string[] = []
          try {
            const said = responses as Response[]
            const steps = [...(written ?? []), ...opened, ...events, ...closed]
            await run(batch, reader, { events: steps, responses: said }, trace)
          } catch (error) {
            throw new Error(`${String(error)}\ntrace:\n${trace.join('\n')}`)
          }
        },
      )
      console.log(`value-notices-sequence: ${JSON.stringify(Object.fromEntries(seen))}`)
      // A short search can miss Research's part by chance, and a replay is one run.
      const long = runs('intake/value-notices') > 4
      const wanted = process.env.SEQUENCE_REPLAY ? [] : ['told quantity', ...(long ? USES : [])]
      for (const what of wanted) {
        assert.isAbove(seen.get(what) ?? 0, 0, `${what}: ${JSON.stringify([...seen])}`)
      }
    },
  )
})
