import { useSystemClock } from '#test/support/clocks.ts'
// Random orders of the lead's identity and facts publishes and Research's noted outputs against
// operator edits, regroups, evidence removal and restore and successor claims and turns, with a session's flag or
// question, or the operator's answer to one, after each. The invariants of design
// "Verification strategy" checked after every step.
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { cleanupScope, runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { citations, researchOutput, result, revisions, tools } from '#test/support/stage-outputs.ts'
import { response, sessionResponses, type Response } from '#test/support/session-responses.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { transaction } from '#/db/database.ts'
import { replacedNoteSql } from '#/processing/inputs.repository.ts'
import { onBrokenBasis } from '#/processing/identity-basis.service.ts'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { readMatch } from '#/processing/match/state.service.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { chosenOn } from '#test/support/shown-regions.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>
type Lot = CaptureSnapshotDto['lots'][number]

const LABELS = ['led 0603 red', '16 mhz crystal'] as const
/** What the runs did, so a search whose publishes were all refused fails instead of passing. */
const seen = new Map<string, number>()
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1)
const STEPS = 10
/** A run forms its batch and takes ten steps, each about a second with its checks. */
const RUN_MS = 30_000

const CORRECTIONS = ['count', 'reading', 'region', 'reading and count'] as const
type Correction = (typeof CORRECTIONS)[number]

/**
 * What the lead does and what lands between its calls. A publish uses the lead's last `read`, so
 * an operator event after a read and before a publish lands between two tool calls of one turn.
 */
const event = fc.oneof(
  { arbitrary: fc.constant({ kind: 'read' as const }), weight: 3 },
  {
    arbitrary: fc.record({
      kind: fc.constant('facts' as const),
      lot: fc.nat(1),
      quantity: fc.constantFrom('500', '480', 'undetermined'),
    }),
    weight: 4,
  },
  { arbitrary: fc.record({ kind: fc.constant('identity' as const), lot: fc.nat(1) }), weight: 2 },
  {
    arbitrary: fc.record({ kind: fc.constant('identity_on_facts' as const), lot: fc.nat(1) }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant('edit' as const),
      lot: fc.nat(1),
      what: fc.constantFrom(...CORRECTIONS),
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ kind: fc.constant('same_item' as const), lot: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('move' as const), from: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('quantity' as const), lot: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.constant({ kind: 'remove' as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: 'restore' as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: 'note' as const }), weight: 2 },
  {
    // Often corrected at once: Research has few chances to publish before other events end its turn.
    arbitrary: fc.record({
      kind: fc.constant('noted' as const),
      lot: fc.nat(1),
      corrected: fc.constantFrom('no', 'count', 'reading'),
      /** Whether that correction lands before the note is merged. */
      early: fc.boolean(),
      names: fc.subarray(['1N914', '1N4448'], { minLength: 1 }),
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ kind: fc.constant('claim' as const), lot: fc.nat(1) }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('turn' as const), lot: fc.nat(1) }), weight: 1 },
)
type Event = typeof event extends fc.Arbitrary<infer T> ? T : never

/** The lots' places in their sessions. */
async function memberships(batch: Batch) {
  const rows = await batch.fixture.db.pool.query<{ id: string }>(
    `SELECT l.attempt_id||':'||l.job_id AS id FROM processing_attempt_lot l
     JOIN processing_job j ON j.id=l.job_id WHERE j.batch_id=$1 AND l.state='active'`,
    [batch.batchId],
  )
  return rows.rows.map((row) => row.id)
}

/** Each active lot's facts proposals that Review takes as current, by lot. */
async function currentFacts(batch: Batch) {
  const rows = await batch.fixture.db.pool.query<{ id: string; lot_id: string; value: string }>(
    `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id' AS lot_id,
       convert_from(p.value_bytes,'UTF8') AS value
     FROM processing_proposal p
     JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id AND j.batch_id=$1
     WHERE convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1'`,
    [batch.batchId],
  )
  // A corrected note stales what cites it as it is read, with no stale row.
  const currentness = await transaction(batch.fixture.db.pool, (client) =>
    proposalCurrentnessFacts(
      client,
      batch.batchId,
      rows.rows.map((row) => row.id),
    ),
  )
  const byLot = new Map<
    string,
    { id: string; quantity?: { value?: string; confidence?: string } }[]
  >()
  for (const row of rows.rows.filter((each) => !currentness.get(each.id)?.stale)) {
    const value = JSON.parse(row.value) as { quantity?: { value?: string; confidence?: string } }
    byLot.set(row.lot_id, [...(byLot.get(row.lot_id) ?? []), { id: row.id, ...value }])
  }
  return byLot
}

/**
 * What a facts publish, a count or a same-item mark must leave as it was: identities, Match, what
 * it lets each lot's stages do and the successors' members.
 */
async function identitySide(batch: Batch, lots: readonly Lot[]) {
  const pool = batch.fixture.db.pool
  const identities = await pool.query<{ id: string; stale: string | null }>(
    `SELECT p.id, s.reason AS stale FROM processing_proposal p
     JOIN processing_attempt a ON a.id=p.attempt_id
     JOIN processing_job j ON j.id=a.job_id AND j.batch_id=$1
     LEFT JOIN processing_proposal_stale s ON s.proposal_id=p.id
     WHERE convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-identity/2'
     ORDER BY p.id`,
    [batch.batchId],
  )
  const members = await pool.query(
    `SELECT j.id AS job_id, j.current_attempt_id, a.state, m.job_id AS member, m.state AS member_state
     FROM processing_job j
     JOIN processing_attempt a ON a.id=j.current_attempt_id
     LEFT JOIN processing_attempt_lot m ON m.attempt_id=a.id
     WHERE j.batch_id=$1 AND j.stage IN ('research','images')
     ORDER BY j.id, m.job_id`,
    [batch.batchId],
  )
  const searches = await transaction(batch.fixture.db.pool, async (client) =>
    Promise.all(
      lots.map(async (lot) => String((await readMatch(client, lot.id))?.searchGeneration)),
    ),
  )
  const gates = await transaction(pool, async (client) => {
    const found: string[] = []
    for (const lot of lots) {
      for (const stage of ['research', 'images'] as const) {
        const gate = await matchGate(client, lot.id, stage)
        found.push(`${lot.label} ${stage} ${gate.allowed ? 'allowed' : gate.reason}`)
      }
    }
    return found
  })
  return { identities: identities.rows, members: members.rows, searches, gates }
}

/** The current Research outputs citing the observation, and whether Match has their notes. */
async function currentResearch(batch: Batch, observationId: string) {
  const rows = await batch.fixture.db.pool.query<{ id: string; job: string; noted: boolean }>(
    `SELECT p.id, j.id AS job, COALESCE(
       convert_from(m.identity_bytes,'UTF8')::jsonb->'notes' ? p.id::text, false) AS noted
     FROM processing_proposal p
     JOIN processing_job j ON j.id=processing_proposal_job(p.id) AND j.batch_id=$1
     LEFT JOIN processing_match m ON m.lot_id=j.subject_id
     WHERE convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='research/1'
       AND p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object(
             'kind','evidence_observation','evidence_observation_id',$2::text))
       AND NOT EXISTS (SELECT 1 FROM processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY p.id`,
    [batch.batchId, observationId],
  )
  return rows.rows
}

/** The names Research's notes could give that Match last searched the lot with, and where it was. */
async function searchedNow(batch: Batch, lotId: string) {
  const rows = await batch.fixture.db.pool.query<{
    revision: string
    generation: string
    names: string[]
  }>(
    `SELECT m.identity_revision::text AS revision, m.search_generation::text AS generation,
       ARRAY(SELECT k->>'mpn' FROM jsonb_array_elements(
         convert_from(s.request_bytes,'UTF8')::jsonb->'keys') k WHERE k->>'kind'='mpn') AS names
     FROM processing_match m
     JOIN processing_match_search s ON s.lot_id=m.lot_id AND s.generation=m.search_generation
     WHERE m.lot_id=$1`,
    [lotId],
  )
  return rows.rows[0]
}

/** A correction stales each of these outputs and tells its session so. */
async function checkToldStale(
  batch: Batch,
  observationId: string,
  what: string,
  outputs: Awaited<ReturnType<typeof currentResearch>>,
) {
  assert.deepEqual(await currentResearch(batch, observationId), [], 'an output stayed current')
  for (const { id, job, noted } of outputs) {
    const changes = (await revisions(batch.fixture, job)).flatMap((item) => item.changes ?? [])
    assert.ok(
      changes.some((change) => change.kind === 'proposal' && change.proposal_id === id),
      `the session of ${id} was not told it is stale`,
    )
    saw(`${what} staled a ${noted ? 'noted' : 'plain'} output`)
  }
}

async function quantityRecords(batch: Batch) {
  const { fixture } = batch
  const records = await recordsReader(
    fixture.api.pool,
    {
      actorId: fixture.config.actorId,
      targetId: fixture.config.targetId,
      targetContextId: fixture.config.targetContextId,
    },
    fixture.config,
    false,
  )(batch.batchId)
  return new Map(
    records.records
      .filter((record) => record.key.startsWith('stock_item:'))
      .map((record) => [
        record.key.slice('stock_item:'.length),
        {
          value: record.fields.find((field) => field.name === 'quantity')?.value,
          origin: record.fields.find((field) => field.name === 'quantity')?.origin,
          proposed: (record.proposed_values ?? []).filter(
            (value) => value.field === 'quantity' && value.step === 'examine',
          ),
        },
      ]),
  )
}

/** The invariants that hold after every step. */
async function checkInvariants(batch: Batch, trace: string[]) {
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  const facts = await currentFacts(batch)
  // At most one current facts record for each lot.
  for (const [lotId, current] of facts) {
    assert.isAtMost(current.length, 1, `lot ${lotId} has ${current.length} current facts`)
  }
  // Every change that breaks an identity's kept lot stales it when it is made. A corrected note
  // stales what cites it as it is read, with no stale row.
  const { identities } = await identitySide(batch, snapshot.lots)
  const unstaled = identities.filter((identity) => identity.stale === null).map(({ id }) => id)
  const broken = await transaction(batch.fixture.db.pool, (client) =>
    onBrokenBasis(client, { proposalIds: unstaled }),
  )
  const onReplaced = await batch.fixture.db.pool.query<{ id: string }>(
    `SELECT DISTINCT p.id FROM processing_proposal p
     CROSS JOIN LATERAL jsonb_path_query(
       jsonb_build_array(p.relies_on, convert_from(p.value_bytes,'UTF8')::jsonb),
       'lax $.**.sources[*] ? (@.kind == "note")') src
     WHERE p.id=ANY($1::uuid[]) AND ${replacedNoteSql("(src->>'note_id')::uuid")}`,
    [unstaled],
  )
  const byNote = new Set(onReplaced.rows.map((row) => row.id))
  assert.deepEqual(
    [...broken].filter((id) => !byNote.has(id)),
    [],
    'an identity with no stale row has a broken basis',
  )
  // No proposal relies on a facts record.
  const onFacts = await batch.fixture.db.pool.query(
    `SELECT p.id FROM processing_proposal p, jsonb_array_elements(p.relies_on->'sources') s
     JOIN processing_proposal f ON s->>'kind'='proposal' AND f.id=(s->>'proposal_id')::uuid
     WHERE convert_from(f.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1'`,
  )
  assert.deepEqual(onFacts.rows, [], 'a proposal relies on a facts record')
  // Review's estimate is the current facts record's, or none, unless the operator set the count.
  const records = await quantityRecords(batch)
  for (const lot of snapshot.lots) {
    if (lot.retired || lot.excluded || lot.quantity.mode === 'set') {
      continue
    }
    const shown = records.get(lot.id)
    const current = facts.get(lot.id)?.[0]
    const where = `lot ${lot.label}: ${JSON.stringify(shown)} with ${JSON.stringify(current)}`
    if (!current) {
      assert.deepEqual(shown?.proposed ?? [], [], `no current facts, yet ${where}`)
      assert.notStrictEqual(shown?.origin?.kind, 'undetermined', where)
    } else if (current.quantity?.value === undefined) {
      assert.deepEqual(shown?.proposed ?? [], [], where)
      if (current.quantity) {
        assert.deepEqual(
          shown?.origin && 'proposal_id' in shown.origin ? shown.origin.proposal_id : undefined,
          current.id,
          where,
        )
      }
    } else {
      for (const value of shown?.proposed ?? []) {
        assert.strictEqual(value.proposal_id, current.id, where)
        assert.strictEqual(value.value, current.quantity.value, where)
      }
      if (!lot.operator_edited) {
        // The estimate fills the field. A High one with its source is accepted, leaving nothing to
        // confirm; any other is provisional and still proposed (`valueOutcome`).
        const accepted = current.quantity.confidence === 'high'
        const origin = shown?.origin
        assert.ok(origin && 'proposal_id' in origin, `the estimate is missing: ${where}`)
        assert.strictEqual(origin.proposal_id, current.id, where)
        const used = 'used' in origin ? origin.used : undefined
        assert.strictEqual(used, accepted ? 'accepted' : 'provisional', where)
        assert.strictEqual(shown?.value, current.quantity.value, where)
        assert.lengthOf(shown.proposed, accepted ? 0 : 1, where)
      }
    }
  }
  trace.push('  ok')
}

async function run(
  batch: Batch,
  reader: MatchReader,
  { events, responses }: { events: Event[]; responses: Response[] },
  trace: string[],
) {
  const { fixture, batchId } = batch
  const session = tools(batch)
  const lead = await running(fixture, batch.leadAttempt)
  const responding = sessionResponses(batch, LABELS, () => lead)
  const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  // No facts cite the photo's own note, so only the last read can show it changed.
  let noteText = 'as first read'
  let readNote = noteText
  let eventsSinceRead = 0
  const readBrief = async () => {
    const brief = await result(session.read_batch(lead, {}))
    assert.strictEqual(brief.ok, true, JSON.stringify(brief))
    readNote = noteText
    eventsSinceRead = 0
    return snapshotOf(fixture, batchId)
  }
  let read = await readBrief()
  const lotOf = (snapshot: CaptureSnapshotDto, index: number) =>
    snapshot.lots.find((lot) => lot.label === LABELS[index])!
  const firstObservation = (snapshot: CaptureSnapshotDto, lot: Lot) =>
    snapshot.evidence_observations.find((item) => item.id === lot.evidence_observation_ids[0])
  /** What a publish for the lot relies on, from the lead's last read. */
  const reliance = (index: number) => {
    const lot = lotOf(read, index)
    const observation = firstObservation(read, lot)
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
  const publishIdentity = (relied: NonNullable<ReturnType<typeof reliance>>, onto: object[]) =>
    result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: relied.lot.id,
          summary: 'What the lot is.',
          sources: [note],
          relies_on: { fields: ['identity'], sources: [...relied.sources, ...onto] },
          markings: [{ observation_id: relied.observation.id, text: [relied.lot.label] }],
          candidates: [{ type: relied.lot.label, confidence: 'medium', sources: [relied.reading] }],
        },
      }),
    )
  const operatorEdit = async (change: Record<string, unknown>) => {
    const before = await snapshotOf(fixture, batchId)
    const response = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: chosenOn(before.evidence_observations, change),
    })
    return response.status
  }
  const media = async (kind: 'remove' | 'restore' | 'note') => {
    const rows = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN capture_evidence_observation o ON o.batch_id=b.batch_id
       JOIN media_version v ON v.id=o.evidence_version_id
       WHERE b.batch_id=$1 ORDER BY o.id LIMIT 1`,
      [batchId],
    )
    const { revision, evidence_id: evidenceId } = rows.rows[0]
    const text = `LED 0603 red; 16 MHz crystal, corrected at ${revision}`
    return confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision,
      change:
        kind === 'note'
          ? { kind: 'evidence_note', evidence_id: evidenceId, text }
          : { kind, evidence_ids: [evidenceId] },
    }).then(
      () => {
        noteText = kind === 'note' ? text : noteText
        return 'done'
      },
      (error: unknown) => `refused: ${String(error)}`,
    )
  }

  /** The operator corrects the lot's first observation, checking what that must stale and leave. */
  const correct = async (index: number, what: Correction) => {
    const fresh = await snapshotOf(fixture, batchId)
    const observation = firstObservation(fresh, lotOf(fresh, index))
    if (!observation || observation.region.kind !== 'pixels') {
      trace.push('  nothing to edit')
      return
    }
    const width = observation.region.width > 2 ? observation.region.width - 1 : 2
    // Between two readings, so an edit may put an earlier one back.
    const marking = observation.readings.markings[0] === 'one' ? 'other' : 'one'
    const before = await identitySide(batch, fresh.lots)
    const outputs = await currentResearch(batch, observation.id)
    const status = await operatorEdit({
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: what === 'region' ? { ...observation.region, width } : observation.region,
      ...(what.includes('reading') ? { readings: { markings: [marking] } } : {}),
      ...(what.includes('count') ? { visible_count: (observation.visible_count ?? 0) + 1 } : {}),
    })
    trace.push(`  ${what} ${status}`)
    const after = await identitySide(batch, fresh.lots)
    if (status === 200) {
      await checkToldStale(batch, observation.id, what, outputs)
    }
    if (what === 'count') {
      assert.deepEqual(after, before, 'a count correction moved them')
    } else if (status === 200) {
      const { rows } = await fixture.db.pool.query<{ id: string }>(
        `SELECT p.id FROM processing_proposal p
         JOIN processing_identity_basis b ON b.proposal_id=p.id
         WHERE b.members->b.lot_id::text @> jsonb_build_array(jsonb_build_object('id',$1::text))
           AND NOT EXISTS (SELECT 1 FROM processing_proposal_stale s WHERE s.proposal_id=p.id)`,
        [observation.id],
      )
      assert.deepEqual(rows, [], `a ${what} correction left an identity current`)
    }
  }

  await checkInvariants(batch, trace)
  for (const [index, step] of events.entries()) {
    trace.push(JSON.stringify(step))
    const held = await memberships(batch)
    switch (step.kind) {
      case 'read':
        read = await readBrief()
        break
      case 'facts': {
        const relied = reliance(step.lot)
        if (!relied) {
          trace.push('  no observation to rely on')
          break
        }
        const quantity =
          step.quantity === 'undetermined'
            ? {
                determined: false,
                why: 'The label is torn across the count.',
                question: { prompt: 'How many parts are on the reel?', free_text: true },
              }
            : {
                value: step.quantity,
                basis: 'Printed on the reel.',
                confidence: 'high',
                sources: [relied.reading],
              }
        const before = await identitySide(batch, read.lots)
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
        saw(published.ok ? 'facts published' : `facts ${published.error}`)
        if (published.ok && step.quantity !== 'undetermined') {
          assert.strictEqual(readNote, noteText, 'a count was taken from a corrected note')
        }
        if (eventsSinceRead === 0) {
          assert.notStrictEqual(published.error, 'stale', 'a fresh read was refused as stale')
        }
        // A facts publish leaves identities, Match's searches and the successors' members alone.
        assert.deepEqual(await identitySide(batch, read.lots), before, 'a facts publish moved them')
        break
      }
      case 'identity':
      case 'identity_on_facts': {
        const relied = reliance(step.lot)
        if (!relied) {
          trace.push('  no observation to rely on')
          break
        }
        const facts = (await currentFacts(batch)).get(relied.lot.id)?.[0]
        if (step.kind === 'identity_on_facts' && !facts) {
          trace.push('  no facts to rely on')
          break
        }
        const published = await publishIdentity(
          relied,
          step.kind === 'identity_on_facts' ? [{ kind: 'proposal', proposal_id: facts!.id }] : [],
        )
        trace.push(`  ${published.ok ? `published ${published.id}` : published.error}`)
        saw(`${step.kind} ${published.ok ? 'published' : published.error}`)
        if (step.kind === 'identity_on_facts') {
          assert.strictEqual(published.ok, false, 'an identity relying on facts was accepted')
        }
        break
      }
      case 'edit':
        await correct(step.lot, step.what)
        break
      case 'same_item': {
        let fresh = await snapshotOf(fixture, batchId)
        const other = firstObservation(fresh, lotOf(fresh, 1 - step.lot))
        // Each lot starts with one observation; the lead names the lot again once it has two.
        if (lotOf(fresh, step.lot).evidence_observation_ids.length === 1 && other) {
          await operatorEdit({
            kind: 'observation_move',
            observation_id: other.id,
            lot_id: lotOf(fresh, step.lot).id,
          })
          read = await snapshotOf(fixture, batchId)
          const relied = reliance(step.lot)
          const named = relied && (await publishIdentity(relied, []))
          trace.push(`  paired, ${named?.ok ? `published ${named.id}` : named?.error}`)
          fresh = await snapshotOf(fixture, batchId)
        }
        const [first, second] = lotOf(fresh, step.lot).evidence_observation_ids
        if (!first || !second) {
          trace.push('  one observation')
          break
        }
        const marked = fresh.evidence_observations.find((item) => item.id === second)?.same_item_as
        const before = await identitySide(batch, fresh.lots)
        const outputs = await currentResearch(batch, second)
        const status = await operatorEdit({
          kind: 'observation_same_item',
          observation_id: second,
          same_as: marked ? null : first,
        })
        trace.push(`  ${marked ? 'cleared' : 'marked'} ${status}`)
        if (status === 200) {
          await checkToldStale(batch, second, 'same item', outputs)
        }
        assert.deepEqual(
          await identitySide(batch, fresh.lots),
          before,
          'a same-item mark moved them',
        )
        break
      }
      case 'move': {
        const fresh = await snapshotOf(fixture, batchId)
        const observation = firstObservation(fresh, lotOf(fresh, step.from))
        if (!observation) {
          trace.push('  nothing to move')
          break
        }
        trace.push(
          `  ${await operatorEdit({
            kind: 'observation_move',
            observation_id: observation.id,
            lot_id: lotOf(fresh, 1 - step.from).id,
          })}`,
        )
        break
      }
      case 'quantity': {
        const lot = lotOf(await snapshotOf(fixture, batchId), step.lot)
        const before = (await currentFacts(batch)).get(lot.id)?.map((item) => item.id) ?? []
        trace.push(
          `  ${await operatorEdit({
            kind: 'lot',
            id: lot.id,
            quantity: { mode: 'set', value: '470' },
          })}`,
        )
        // The operator's count takes precedence over the facts' and leaves them current.
        assert.deepEqual(
          (await currentFacts(batch)).get(lot.id)?.map((item) => item.id) ?? [],
          before,
          'an operator quantity made the facts stale',
        )
        break
      }
      case 'remove':
      case 'restore':
      case 'note':
        trace.push(`  ${await media(step.kind)}`)
        break
      case 'noted': {
        const fresh = await snapshotOf(fixture, batchId)
        const lot = lotOf(fresh, step.lot)
        const observation = firstObservation(fresh, lot)
        const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
        const state = research?.attempt_state
        if (!observation || !research || (state !== 'queued' && state !== 'running')) {
          trace.push(`  Research is ${state ?? 'not queued'}`)
          break
        }
        const { manifest } = await inputOf(fixture, research.attempt_id)
        const output = researchOutput(lot.id, manifest, {
          match_notes: step.names.map((value) => ({
            kind: 'alias',
            text: 'Cross-reference',
            key: { kind: 'mpn', value },
          })),
        })
        const cited = {
          kind: 'evidence_observation',
          evidence_observation_id: observation.id,
          revision: observation.revision,
        }
        const { fields, sources } = output.relies_on
        const before = await searchedNow(batch, lot.id)
        const published = await result(
          session.propose(await running(fixture, research.attempt_id), {
            proposal: { ...output, relies_on: { fields, sources: [...sources, cited] } },
          }),
        )
        trace.push(`  ${published.ok ? `published ${published.id}` : published.error}`)
        if (published.ok) {
          if (step.early && step.corrected !== 'no') {
            await correct(step.lot, step.corrected)
          }
          const merged = await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
          trace.push(`  ${merged.join()} ${(await settleMatch(fixture, reader)).join()}`)
          const after = await searchedNow(batch, lot.id)
          const known = step.names.every((name) => before.names.includes(name))
          saw(`noted ${known ? 'known' : 'new'} names: ${merged.join() || 'nothing recorded'}`)
          if (known) {
            assert.deepEqual([merged, after], [[], before], 'known names moved Match')
          }
          if (merged.includes('merged')) {
            assert.includeMembers(after.names, step.names, 'a new name was not searched')
          }
          if (after.revision === before.revision) {
            assert.includeMembers(after.names, before.names, 'a name left the lot')
          }
          if (step.corrected === 'count') {
            assert.notInclude(merged, 'superseded', 'a count correction dropped a new name')
          }
          if (!step.early && step.corrected !== 'no') {
            await correct(step.lot, step.corrected)
          }
        }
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
        // The worker runs only a queued session's turn.
        if (research?.attempt_state !== 'queued') {
          trace.push(`  Research is ${research?.attempt_state ?? 'not queued'}`)
          break
        }
        trace.push(
          `  ${await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)}`,
        )
        break
      }
    }
    if (['facts', 'identity', 'identity_on_facts', 'edit'].includes(step.kind)) {
      assert.includeMembers(await memberships(batch), held, 'a lot left its session')
    }
    if (!['read', 'facts', 'identity', 'identity_on_facts'].includes(step.kind)) {
      eventsSinceRead += 1
      saw(`${step.kind} ${trace.at(-1)!.trim()}`)
    }
    // After the step and before the next, so it lands between two calls of the lead's turn.
    const said = responses[index]
    if (said) {
      const outcome = await responding.respond(said)
      trace.push(`  ${JSON.stringify(said)} ${outcome}`)
      saw(`${said.kind}: ${outcome}`)
      // An answer is a Capture edit.
      eventsSinceRead += outcome === 'answered' ? 1 : 0
    }
    await responding.check()
    await checkInvariants(batch, trace)
  }
  await responding.replaceLead()
}

describe('facts-identity-sequence', () => {
  test(
    'random orders of facts, identities and operator events keep the facts invariants',
    { timeout: runs('intake/facts-identity') * RUN_MS + 60_000 },
    async (t) => {
      await check(
        'intake/facts-identity',
        'lead-and-operator',
        [
          fc.array(event, { minLength: STEPS, maxLength: STEPS }),
          fc.array(response, { minLength: STEPS, maxLength: STEPS }),
        ],
        (events, responses) =>
          cleanupScope(async (step) => {
            // Drops its database before the next run.
            const batch = await formedBatch(step)
            const { reader } = await fakeMatchReader(step, batch.fixture)
            const trace: string[] = []
            try {
              // Every run publishes facts once: with few runs, the events alone may never manage it.
              const opening: Event = { kind: 'facts', lot: 0, quantity: '500' }
              await run(batch, reader, { events: [opening, ...events], responses }, trace)
            } catch (error) {
              throw new Error(`${String(error)}\ntrace:\n${trace.join('\n')}`)
            }
          }, t),
      )
      const facts = seen.get('facts published') ?? 0
      assert.isAbove(facts, 0, JSON.stringify([...seen]))
      console.log(`facts-identity-sequence: ${JSON.stringify(Object.fromEntries(seen))}`)
    },
  )
})
