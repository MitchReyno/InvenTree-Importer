import { useSystemClock } from '#test/support/clocks.ts'
// Random orders of identity changes, operator edits and Match settlements against the real turns of
// lot groups whose sessions read, publish, keep outputs, amend, ask, flag and close questions. An outside event
// inside a turn lands between two of its tool calls. The invariants of the design's "Verification
// strategy" are checked after every step.
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { assert, beforeEach, describe, test } from 'vitest'
import { cleanupScope, runs, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import {
  applyOutputPatch,
  conforms,
  type OutputPatchDto,
  type ProcessingInputV7Dto,
  type RevisionChangeDto,
  type StageProposalDto,
} from '@invimport/contracts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import {
  lotSessionWork,
  memberRunnable,
  memberWork,
  type MemberWork,
} from '#/agents/session/group/group-turn.service.ts'
import { queryDatabase, transaction } from '#/db/database.ts'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { edit, matchOf, snapshotOf } from '#test/support/batch-routes.ts'
import { jobRevision, recordingScheduler } from '#test/support/continuation.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { problem, sessionIssues, shownFlags } from '#test/support/lot-flags.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { formedBatch, settleClear, settleMatch, type Batch } from '#test/support/lot-pipeline.ts'
import { answer } from '#test/support/match-lots.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { citations, researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { running } from '#test/support/stage-sessions.ts'
import { identityFailuresSql } from './inputs.repository.ts'
import { selectOutputsToDecide } from './identity-notices.repository.ts'
import { attemptNotHeld, lotMayRunSql } from './match/held.repository.ts'
import { matchGate } from './match/gate.service.ts'
import { applyPendingIdentityWork } from './match/identity-work.service.ts'
import {
  effectiveMatch,
  identityPinCurrent,
  identitySources,
  lotMayRun,
} from './match/modes.service.ts'
import { currentOutcome, readMatch, searchPending } from './match/state.service.ts'
import { proposalCurrentnessFacts } from './read.service.ts'
import { processingAttempts, processingJobs } from './schema.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'

useSystemClock()

const STEPS = 12
/** A run forms its batch and takes its steps, each up to a few seconds with its checks. */
const RUN_MS = 90_000
const LABELS = ['led 0603 red', '16 mhz crystal'] as const
/** What an identity says: two part numbers InvenTree lacks, and one it has under a maker. */
const NAMED = ['LTST-C191KRKT', 'LTST-C191KGKT', 'KNOWN-1'] as const

/** What the runs did, so a search whose steps were all refused fails instead of passing. */
const seen = new Map<string, number>()
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1)

const lot = fc.nat(1)
const pick = fc.nat(9)
const stage = fc.constantFrom('research' as const, 'images' as const)

/** What happens outside a turn, or between two of its calls. */
const outside = fc.oneof(
  {
    // `onLeadIdentity`: other identifiers, or the same with other evidence, confidence or NSN.
    arbitrary: fc.record({
      kind: fc.constant('identity' as const),
      lot,
      named: fc.constantFrom(...NAMED, 'the same', 'the same', 'the same'),
      confidence: fc.constantFrom('high', 'medium'),
      nsn: fc.boolean(),
    }),
    weight: 5,
  },
  {
    // `observationCorrected`.
    arbitrary: fc.record({
      kind: fc.constant('correct' as const),
      lot,
      what: fc.constantFrom('reading', 'region', 'count'),
    }),
    weight: 4,
  },
  // `applyPendingIdentityWork`, then `settlePendingSearches`.
  {
    arbitrary: fc.record({ kind: fc.constant('settle' as const), clear: fc.boolean() }),
    weight: 6,
  },
  // An identity InvenTree has a Part for, which Match asks about.
  { arbitrary: fc.record({ kind: fc.constant('found' as const), lot }), weight: 2 },
  // `answerSessionQuestion`, and Match's `answerQuestion`.
  { arbitrary: fc.record({ kind: fc.constant('answer' as const), pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant('decide' as const), pick }), weight: 2 },
  // The operator puts the lot on a draft Part, then on another.
  { arbitrary: fc.record({ kind: fc.constant('relink' as const), lot }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('move' as const), from: lot }), weight: 1 },
  // The operator says what the lot is: a draft with its maker and part number.
  {
    arbitrary: fc.record({
      kind: fc.constant('state' as const),
      lot,
      mpn: fc.constantFrom(NAMED[0], NAMED[1]),
    }),
    weight: 1,
  },
  // `evidenceRemoved`, and the photo put back.
  {
    arbitrary: fc.record({
      kind: fc.constant('media' as const),
      change: fc.constantFrom('remove' as const, 'restore' as const),
    }),
    weight: 2,
  },
  { arbitrary: fc.record({ kind: fc.constant('same_item' as const), lot }), weight: 1 },
  // Check again, and a search InvenTree doesn't answer.
  { arbitrary: fc.record({ kind: fc.constant('check' as const), lot }), weight: 2 },
  { arbitrary: fc.constant({ kind: 'unavailable' as const }), weight: 1 },
)
type Outside = typeof outside extends fc.Arbitrary<infer T> ? T : never

/** One tool call of a group's turn, about one of its lots. */
const inTurn = fc.oneof(
  { arbitrary: fc.constant({ kind: 'read_inbox' as const }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant('read_lot' as const), lot }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant('publish' as const), lot }), weight: 6 },
  {
    // `keep_output`, of any output its lineage published for the lot.
    arbitrary: fc.record({
      kind: fc.constant('keep' as const),
      lot,
      pick,
      patches: fc.boolean(),
      restates: fc.boolean(),
    }),
    weight: 5,
  },
  { arbitrary: fc.record({ kind: fc.constant('amend' as const), lot, alias: pick }), weight: 3 },
  {
    arbitrary: fc.record({ kind: fc.constant('ask' as const), lot, blocks: fc.boolean() }),
    weight: 3,
  },
  { arbitrary: fc.record({ kind: fc.constant('flag' as const), lot }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant('close' as const), pick }), weight: 2 },
  // An item handed to the provider mid-turn, acknowledged as it is taken.
  { arbitrary: fc.constant({ kind: 'steer' as const }), weight: 2 },
)
type InTurn = typeof inTurn extends fc.Arbitrary<infer T> ? T : never

const event = fc.oneof(
  { arbitrary: outside, weight: 5 },
  {
    arbitrary: fc.record({
      kind: fc.constant('turn' as const),
      stage,
      /** Whether it reads its inbox and lots before anything else, as an agent does. */
      reads: fc.boolean(),
      steps: fc.array(
        fc.oneof({ arbitrary: inTurn, weight: 3 }, { arbitrary: outside, weight: 1 }),
        {
          minLength: 2,
          maxLength: 7,
        },
      ),
    }),
    weight: 6,
  },
  { arbitrary: fc.constant({ kind: 'wake' as const }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('fresh' as const), stage, lot }), weight: 1 },
)
type Event = typeof event extends fc.Arbitrary<infer T> ? T : never

/** Every run has one lot corrected mid-turn after both published, which few reach by chance. */
const OPENING: Event[] = [
  { kind: 'identity', lot: 0, named: NAMED[0], confidence: 'high', nsn: false },
  { kind: 'settle', clear: true },
  {
    kind: 'turn',
    stage: 'research',
    reads: false,
    steps: [
      { kind: 'read_inbox' },
      { kind: 'read_lot', lot: 0 },
      { kind: 'publish', lot: 0 },
      { kind: 'ask', lot: 0, blocks: true },
      { kind: 'correct', lot: 0, what: 'reading' },
      { kind: 'publish', lot: 0 },
      { kind: 'publish', lot: 1 },
    ],
  },
  { kind: 'identity', lot: 0, named: NAMED[1], confidence: 'high', nsn: false },
  { kind: 'settle', clear: true },
  {
    kind: 'turn',
    stage: 'research',
    reads: false,
    steps: [
      { kind: 'ask', lot: 0, blocks: false },
      { kind: 'keep', lot: 0, pick: 0, patches: false, restates: false },
      { kind: 'read_inbox' },
      { kind: 'read_lot', lot: 0 },
      { kind: 'keep', lot: 0, pick: 0, patches: false, restates: false },
      { kind: 'keep', lot: 0, pick: 0, patches: false, restates: false },
      { kind: 'keep', lot: 0, pick: 0, patches: true, restates: true },
      { kind: 'publish', lot: 0 },
    ],
  },
]

/** After the opening, each other kind of event with something for it to change. */
const EACH_KIND: Event[] = [
  // Searched twice before the session reads it, once without an answer from InvenTree.
  { kind: 'identity', lot: 0, named: NAMED[0], confidence: 'high', nsn: false },
  { kind: 'settle', clear: true },
  { kind: 'check', lot: 0 },
  { kind: 'unavailable' },
  { kind: 'check', lot: 0 },
  { kind: 'settle', clear: true },
  { kind: 'wake' },
  {
    kind: 'turn',
    stage: 'research',
    reads: true,
    steps: [
      { kind: 'publish', lot: 0 },
      { kind: 'amend', lot: 0, alias: 1 },
    ],
  },
  { kind: 'settle', clear: true },
  // Caught up, then its identity stops holding and comes back the same.
  {
    kind: 'turn',
    stage: 'research',
    reads: true,
    steps: [
      { kind: 'publish', lot: 0 },
      { kind: 'correct', lot: 0, what: 'reading' },
    ],
  },
  { kind: 'identity', lot: 0, named: 'the same', confidence: 'high', nsn: false },
  { kind: 'settle', clear: true },
  { kind: 'same_item', lot: 0 },
  { kind: 'same_item', lot: 0 },
  { kind: 'media', change: 'remove' },
  { kind: 'media', change: 'restore' },
  { kind: 'state', lot: 1, mpn: NAMED[1] },
  { kind: 'identity', lot: 0, named: NAMED[0], confidence: 'high', nsn: false },
  { kind: 'settle', clear: true },
]

type Item = {
  id: string
  lineage: string
  key: string
  changes: RevisionChangeDto[]
}
type Hold = { lotId: string; generation: bigint; cause: string }

/** One batch under test: runs its events and checks the invariants after each. */
function underTest(batch: Batch, reader: MatchReader, trace: string[]) {
  const { fixture, batchId } = batch
  const { pool } = fixture.db
  const session = tools(batch)
  const read = <T>(what: Parameters<typeof transaction<T>>[1]) => transaction(pool, what)

  let lotIds: string[] = []
  const named: string[] = []
  /** Lots whose work may leave a session for a cause other than an identity change. */
  const excused = new Map<string, bigint>()
  const flags = new Set<string>()
  const known = new Set<string>()
  const checkedKept = new Set<string>()
  const holds = new Map<string, Hold[]>()
  /** Outputs that stopped being current for another cause than an identity change. */
  const otherwiseStale = new Set<string>()
  const wasCurrent = new Set<string>()
  /** The session that published each output. */
  const publishedBy = new Map<string, string>()
  /** Each lot's outputs in the order this test saw them stored. */
  const publishedFor = new Map<string, Set<string>>()
  const ended = new Set<string>()
  /** Each lot's identity revision after the step before. */
  const revisionAt = new Map<string, bigint>()
  let asks = 0
  let publishes = 0
  let keeps = 0
  let parts = 0

  const lotNow = async (index: number) => {
    const snapshot = await snapshotOf(fixture, batchId)
    return snapshot.lots.find((item) => item.id === lotIds[index])!
  }

  const reliance = async (index: number) => {
    const now = await lotNow(index)
    return now.evidence_observation_ids.length && now.observation_set_version !== null
      ? ledLot(batch, now.label)
      : undefined
  }

  const inbox = async (): Promise<Item[]> => {
    const rows = await pool.query<{
      id: string
      lineage: string
      key: string
      payload: { changes?: RevisionChangeDto[] }
    }>(
      `SELECT id, session_lineage_id AS lineage, idempotency_key AS key, payload
       FROM agent_session_inbox WHERE kind='revision' ORDER BY created_at, seq`,
    )
    return rows.rows.map(({ payload, ...item }) => ({ ...item, changes: payload.changes ?? [] }))
  }

  /** The groups that still hold lots, each with its members and the lineage its holds go to. */
  const groups = () =>
    read(async (client) => {
      const rows = await client.query<{ attempt_id: string; lineage_id: string; state: string }>(
        `SELECT g.attempt_id, g.lineage_id, a.state FROM processing_lot_group g
         JOIN processing_attempt a ON a.id=g.attempt_id
         JOIN processing_job j ON j.batch_id=$1 AND j.id=a.job_id
         WHERE EXISTS (SELECT 1 FROM processing_attempt_lot l
           WHERE l.attempt_id=g.attempt_id AND l.state='active')
         ORDER BY g.attempt_id`,
        [batchId],
      )
      const held: { attemptId: string; lineage: string; state: string; members: MemberWork[] }[] =
        []
      for (const row of rows.rows) {
        held.push({
          attemptId: row.attempt_id,
          lineage: row.lineage_id,
          state: row.state,
          members: await memberWork(client, row.attempt_id),
        })
      }
      return held
    })

  const groupOf = async (of: 'research' | 'images') =>
    (await groups()).find((group) => group.members[0]?.manifest.stage === of)

  async function publishIdentity(step: Extract<Outside, { kind: 'identity' }>) {
    const led = await reliance(step.lot)
    if (!led) {
      return 'no observation'
    }
    const mpn = step.named === 'the same' ? (named[step.lot] ?? NAMED[0]) : step.named
    const lead = await running(fixture, batch.leadAttempt)
    const proposal = {
      schema_version: 'examine-identity/2',
      subject_id: led.lot.id,
      summary: 'What the lot is.',
      sources: [led.note],
      relies_on: { fields: ['identity'], sources: led.sources },
      markings: [{ observation_id: led.observation.id, text: [LABELS[step.lot]] }],
      candidates: [
        { mpn, manufacturer: 'Lite-On', confidence: step.confidence, sources: [led.reading] },
      ],
      ...(step.nsn
        ? { nsn: { value: '5961-01-234-5678', confidence: 'high', sources: [led.reading] } }
        : {}),
    }
    const published = await result(session.propose(lead, { proposal }))
    if (published.error === 'media_evidence_removed') {
      return 'its evidence is removed'
    }
    assert.ok(published.ok, `an identity was refused: ${JSON.stringify(published)}`)
    named[step.lot] = mpn
    // The very same again, while it is current: nothing is stored and no one is told.
    const before = await inbox()
    const generation = (await read((client) => readMatch(client, led.lot.id)))?.searchGeneration
    const again = await result(session.propose(lead, { proposal }))
    assert.strictEqual(again.id, published.id, 'an identical identity was stored')
    assert.lengthOf(await inbox(), before.length, 'an identical identity told someone')
    assert.strictEqual(
      (await read((client) => readMatch(client, led.lot.id)))?.searchGeneration,
      generation,
    )
    return `named ${mpn}`
  }

  async function correct(step: Extract<Outside, { kind: 'correct' }>) {
    const led = await reliance(step.lot)
    if (!led || led.observation.region.kind !== 'pixels') {
      return 'no observation'
    }
    const { observation } = led
    const { region } = led.observation
    const width = region.width > 2 ? region.width - 1 : 2
    const marking = observation.readings.markings[0] === 'one' ? 'other' : 'one'
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: step.what === 'region' ? { ...region, width } : region,
      ...(step.what === 'reading' ? { readings: { markings: [marking] } } : {}),
      ...(step.what === 'count' ? { visible_count: (observation.visible_count ?? 0) + 1 } : {}),
    })
    return `corrected a ${step.what}`
  }

  async function outcomeOf(lotId: string) {
    const found = await pool.query<{ revision: string | null }>(
      'SELECT outcome_revision::text AS revision FROM processing_match WHERE lot_id=$1',
      [lotId],
    )
    return BigInt(found.rows[0]?.revision ?? 0)
  }

  const asksAbout = async (lotId: string) =>
    (await matchOf(fixture, batchId)).questions.some(
      (question) => question.state === 'open' && question.lot_id === lotId,
    )

  /** Lets a lot leave its sessions until Match next decides it, which can be several searches on. */
  async function excuse(lotId: string) {
    excused.set(lotId, await outcomeOf(lotId))
  }

  async function settle(clear: boolean) {
    const merged = await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const found = clear ? await settleClear(fixture) : await settleMatch(fixture, reader)
    return `settled ${[...merged, ...(found ?? [])].join()}`
  }

  /** The operator answers a session's open question. */
  async function answerSession(step: Extract<Outside, { kind: 'answer' }>) {
    const rows = await pool.query<{ id: string; revision: string; attempt_id: string }>(
      `SELECT q.id, q.revision::text, q.attempt_id FROM processing_question q
       JOIN processing_job j ON j.id=q.job_id
       WHERE j.batch_id=$1 AND q.state='open'
         AND convert_from(q.spec_bytes,'UTF8')::jsonb #>> '{steps,0,id}'='state' ORDER BY q.id`,
      [batchId],
    )
    const question = rows.rows[step.pick % Math.max(rows.rows.length, 1)]
    if (!question) {
      return 'nothing to answer'
    }
    const { digest } = await inputOfQuestion(question.id)
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: question.revision,
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: question.attempt_id,
      input_sha256: digest,
      steps: [{ step_id: 'state', value: { kind: 'text', text: 'Yes, sealed.' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    return `answered ${question.id}`
  }

  /** The input a question was asked under, as Processing shows it to whoever answers. */
  async function inputOfQuestion(questionId: string) {
    const shown = (await fixture.http(`/batches/${batchId}/processing`)).value as {
      jobs: { questions: { id: string; input_sha256: string }[] }[]
    }
    const question = shown.jobs
      .flatMap((job) => job.questions)
      .find((item) => item.id === questionId)!
    return { digest: question.input_sha256 }
  }

  async function decide(step: Extract<Outside, { kind: 'decide' }>) {
    const open = (await matchOf(fixture, batchId)).questions.filter((item) => item.state === 'open')
    const question = open[step.pick % Math.max(open.length, 1)]
    if (!question) {
      return 'nothing to decide'
    }
    const options = question.steps.flatMap((each) =>
      each.answer.kind === 'choice' ? each.answer.options : [],
    )
    const option = options[step.pick % options.length]!.id
    const decided = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      answer(question, option),
    )
    // The decision may skip a stage, or bind the lot to a Part.
    await excuse(question.lot_id)
    return `decided ${option}: ${decided.status}`
  }

  async function relink(step: Extract<Outside, { kind: 'relink' }>) {
    const own = await lotNow(step.lot)
    const label = `Draft ${parts}`
    parts += 1
    const { parts: drafts } = await edit(fixture, batchId, { kind: 'add_part', label })
    await edit(fixture, batchId, {
      kind: 'lot',
      id: own.id,
      part_subject_id: drafts.find((part) => part.label === label)!.id,
    })
    await excuse(own.id)
    return 'relinked'
  }

  async function move(step: Extract<Outside, { kind: 'move' }>) {
    const [observation] = (await lotNow(step.from)).evidence_observation_ids
    if (!observation) {
      return 'nothing to move'
    }
    await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: observation,
      lot_id: lotIds[1 - step.from],
    })
    for (const lotId of lotIds) {
      await excuse(lotId)
    }
    return 'moved'
  }

  async function state(step: Extract<Outside, { kind: 'state' }>) {
    const own = await lotNow(step.lot)
    if (own.part_subject_id) {
      return 'the lot has a Part'
    }
    const refs = await catalogue(batch)
    const label = `Stated ${parts}`
    parts += 1
    await edit(fixture, batchId, {
      kind: 'start_part',
      label,
      lot_ids: [own.id],
      spec: {
        name: label,
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: step.mpn },
        supplier: null,
        tags: [],
      },
    })
    await excuse(own.id)
    return `stated ${step.mpn}`
  }

  /** The first photo leaves the batch or comes back, with every observation on it. */
  async function media(step: Extract<Outside, { kind: 'media' }>) {
    const rows = await pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN capture_evidence_observation o ON o.batch_id=b.batch_id
       JOIN media_version v ON v.id=o.evidence_version_id
       WHERE b.batch_id=$1 ORDER BY o.id LIMIT 1`,
      [batchId],
    )
    const { revision, evidence_id: evidenceId } = rows.rows[0]!
    return confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision,
      change: { kind: step.change, evidence_ids: [evidenceId] },
    }).then(
      () => `${step.change} done`,
      (error: unknown) => `refused: ${(error as { code?: string }).code}`,
    )
  }

  async function sameItem(step: Extract<Outside, { kind: 'same_item' }>) {
    const own = await lotNow(step.lot)
    const [first, second] = own.evidence_observation_ids
    if (!first) {
      return 'no observation'
    }
    if (!second) {
      const photo = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Another view')
      const size = { source_width: 768, source_height: 512 }
      await edit(fixture, batchId, {
        kind: 'observation',
        evidence_version_id: photo.version,
        page: 1,
        region: { kind: 'pixels', x: 10, y: 10, width: 100, height: 100, ...size },
        lot_id: own.id,
      })
      // `lotRegrouped`: a session that hasn't started gives up the lot.
      await excuse(own.id)
      return 'given another view'
    }
    const snapshot = await snapshotOf(fixture, batchId)
    const marked = snapshot.evidence_observations.find((item) => item.id === second)?.same_item_as
    await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: marked ? null : first,
    })
    return marked ? 'unmarked' : 'marked'
  }

  async function checkAgain(step: Extract<Outside, { kind: 'check' }>) {
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [lotIds[step.lot]],
    })
    return `${checked.status}`
  }

  /** Match settles while InvenTree can't be read. */
  async function unavailable() {
    const down: MatchReader = new Proxy(reader, {
      get: () => async () => ({ kind: 'unavailable' }),
    })
    return `settled ${(await settleMatch(fixture, down)).join()}`
  }

  function happens(step: Outside) {
    switch (step.kind) {
      case 'identity':
        return publishIdentity(step)
      case 'correct':
        return correct(step)
      case 'settle':
        return settle(step.clear)
      case 'found':
        return publishIdentity({
          ...step,
          kind: 'identity',
          named: NAMED[2],
          confidence: 'high',
          nsn: false,
        }).then(async (said) => `${said}, ${await settle(false)}`)
      case 'answer':
        return answerSession(step)
      case 'decide':
        return decide(step)
      case 'relink':
        return relink(step)
      case 'move':
        return move(step)
      case 'state':
        return state(step)
      case 'media':
        return media(step)
      case 'same_item':
        return sameItem(step)
      case 'check':
        return checkAgain(step)
      case 'unavailable':
        return unavailable()
    }
  }

  const isCurrent = async (id: string) =>
    !(await read((client) => proposalCurrentnessFacts(client, batchId, [id]))).get(id)?.stale

  async function heldByMatch(attemptId: string, { lotId, jobId, manifest }: MemberWork) {
    const match = 'match' in manifest ? manifest.match : undefined
    const work = { attemptId, lineageId: jobId }
    const gate = await read((client) => matchGate(client, lotId, 'research', match, work))
    if (!gate.allowed) {
      return gate.reason !== 'outcome_changed'
    }
    const { outcome } =
      (await read((client) => effectiveMatch(client, attemptId, match, lotId))) ?? {}
    const [row] = (
      await pool.query<{ revision: string }>(
        'SELECT outcome_revision::text AS revision FROM processing_match WHERE lot_id=$1',
        [lotId],
      )
    ).rows
    return outcome ? outcome.revision !== row?.revision : false
  }

  /** Keeps one of the lot's outputs, whole or patched, with its reliance moved or restated. */
  async function keep(
    step: Extract<InTurn, { kind: 'keep' }>,
    {
      token,
      member,
      pins,
      current,
      held,
    }: {
      token: string
      member: MemberWork
      /** The lot's identity as the session last read it. */
      pins: readonly string[] | undefined
      current: boolean
      /** Whether Match lets nothing be stored for the lot now, as `refuseHeldLot` asks it. */
      held: boolean
    },
  ) {
    if (member.manifest.stage !== 'research') {
      return 'Images keeps nothing here'
    }
    const outputs = [...(publishedFor.get(member.lotId) ?? [])]
    const earlier = outputs[step.pick % Math.max(outputs.length, 1)]
    if (!earlier) {
      return 'nothing to keep'
    }
    keeps += 1
    const { reliesOn } = citations({
      ...(member.manifest as ProcessingInputV7Dto),
      pinned_proposal_ids: [...(pins ?? member.manifest.pinned_proposal_ids)],
    })
    const kept = await result(
      session.keep_output(token, {
        proposal_id: earlier,
        ...(step.patches
          ? { patch: [{ op: 'set', path: ['summary'], value: `Kept ${keeps}.` }] }
          : {}),
        ...(step.restates ? { relies_on: reliesOn } : {}),
      }),
    )
    assert.isTrue(!kept.ok || current, 'an output was kept under another identity')
    assert.isTrue(!kept.ok || kept.unchanged || !held, 'an output was stored for a held lot')
    // Outputs here rely on the lot's note and identity alone, so nothing else refuses a plain keep.
    if (!step.restates) {
      assert.isTrue(kept.ok || !current || held, `kept: ${JSON.stringify(kept)}`)
    }
    if (!kept.ok) {
      assert.strictEqual(kept.error, 'stale', JSON.stringify(kept))
      return 'refused as stale'
    }
    assert.isTrue(await isCurrent(String(kept.id)), `kept ${kept.id}, which is not current`)
    const stored = !outputs.includes(String(kept.id))
    assert.strictEqual(stored, !kept.unchanged, JSON.stringify(kept))
    assert.isTrue(stored || !step.patches, 'a patched keep stored nothing')
    return stored ? `stored ${step.patches ? 'patched' : 'whole'}` : 'current already'
  }

  /** Every kept output is its source with the stored patch applied and its reliance replaced. */
  async function checkKept() {
    const rows = await pool.query<{
      id: string
      earlier: StageProposalDto
      now: StageProposalDto
      patch: OutputPatchDto
      same_job: boolean
    }>(
      `SELECT k.proposal_id AS id, convert_from(e.value_bytes,'UTF8')::jsonb AS earlier,
         convert_from(p.value_bytes,'UTF8')::jsonb AS now,
         convert_from(k.patch_bytes,'UTF8')::jsonb AS patch,
         processing_proposal_job(e.id)=processing_proposal_job(p.id) AS same_job
       FROM processing_proposal_kept k JOIN processing_proposal p ON p.id=k.proposal_id
       JOIN processing_proposal e ON e.id=k.kept_from
       JOIN processing_match m ON m.lot_id=k.lot_id WHERE m.batch_id=$1`,
      [batchId],
    )
    for (const row of rows.rows.filter((each) => !checkedKept.has(each.id))) {
      checkedKept.add(row.id)
      const applied = applyOutputPatch(row.earlier, row.patch)
      assert.isTrue(applied.ok && row.same_job, `kept output ${row.id} has no source`)
      assert.deepEqual<unknown>(
        row.now,
        { ...(applied.ok ? (applied.value as object) : {}), relies_on: row.now.relies_on },
        `kept output ${row.id} is not its source with the patch`,
      )
      assert.isTrue(conforms('ResearchV1', row.now), `kept output ${row.id} conforms`)
    }
  }

  /** One tool call of a group's session, whose stores use what it last read of each lot. */
  async function calls(
    step: InTurn,
    turn: {
      attemptId: string
      token: string
      view: Map<string, readonly string[]>
      steer: () => Promise<boolean>
    },
  ) {
    const { attemptId, token, view } = turn
    if (step.kind === 'read_inbox') {
      let page = await result(session.read_inbox(token, { after_seq: '0' }))
      for (let turns = 0; page.ok && page.read_token && turns < 9; turns += 1) {
        const next = await result(
          session.read_inbox(token, { after_seq: '0', read_token: page.read_token }),
        )
        page = next.items?.length ? next : { ...next, read_token: undefined }
      }
      return `read the inbox ${page.ok}`
    }
    if (step.kind === 'steer') {
      return (await turn.steer()) ? 'took an item' : 'no item to take'
    }
    const members = await read((client) => memberWork(client, attemptId))
    if (step.kind === 'close') {
      const rows = await pool.query<{ id: string; state: string; attempt_id: string }>(
        `SELECT q.id, q.state, q.attempt_id FROM processing_question q
         WHERE q.job_id=ANY($1::uuid[]) ORDER BY q.id`,
        [members.map((member) => member.jobId)],
      )
      const question = rows.rows[step.pick % Math.max(rows.rows.length, 1)]
      if (!question) {
        return 'nothing to close'
      }
      const closed = await result(
        session.close_question(token, { question_id: question.id, reason: 'redundant' }),
      )
      if (question.state === 'open' && question.attempt_id === attemptId) {
        assert.ok(closed.ok, `its own open question stayed open: ${JSON.stringify(closed)}`)
      }
      return `closed a question that was ${question.state}: ${closed.ok}`
    }
    const member = members.find((each) => each.lotId === lotIds[step.lot])
    if (!member) {
      return 'the lot has left'
    }
    const current = await read((client) =>
      identityPinCurrent(client, lotSessionWork(attemptId, member)),
    )
    switch (step.kind) {
      case 'read_lot':
        view.set(member.lotId, await read((client) => identitySources(client, member.lotId)))
        return 'read the lot'
      case 'publish': {
        if (member.manifest.stage !== 'research') {
          return 'Images publishes nothing here'
        }
        publishes += 1
        const published = await result(
          session.propose(token, {
            proposal: researchOutput(
              member.lotId,
              {
                ...(member.manifest as ProcessingInputV7Dto),
                pinned_proposal_ids: [
                  ...(view.get(member.lotId) ?? member.manifest.pinned_proposal_ids),
                ],
              },
              { summary: `Finding ${publishes}.` },
            ),
          }),
        )
        assert.isTrue(!published.ok || current, 'an output was stored under another identity')
        assert.isTrue(published.ok || published.error === 'stale', JSON.stringify(published))
        return `published: ${published.ok || published.error}`
      }
      case 'keep':
        return keep(step, {
          token,
          member,
          pins: view.get(member.lotId),
          current,
          held: await heldByMatch(attemptId, member),
        })
      case 'amend': {
        if (member.manifest.stage !== 'research') {
          return 'Images amends nothing'
        }
        const { note, reliesOn } = citations({
          ...(member.manifest as ProcessingInputV7Dto),
          pinned_proposal_ids: [...(view.get(member.lotId) ?? member.manifest.pinned_proposal_ids)],
        })
        const amended = await result(
          session.propose(token, {
            proposal: {
              schema_version: 'research-identity/1',
              subject_id: member.lotId,
              summary: 'Another name for it.',
              sources: [note],
              relies_on: reliesOn,
              resolution: 'resolved',
              mpn: named[step.lot] ?? NAMED[0],
              mpn_evidence: { confidence: 'medium', sources: [note] },
              aliases: [
                {
                  value: `ALIAS-${step.alias}`,
                  kind: 'house_number',
                  sources: [note],
                  confidence: 'medium',
                },
              ],
            },
          }),
        )
        assert.isTrue(!amended.ok || current, 'an amendment was stored under another identity')
        return `amended: ${amended.ok || amended.error}`
      }
      case 'ask': {
        asks += 1
        const asked = await result(
          session.ask(token, {
            schema_version: 'bench-intake-question/2',
            subject_id: member.lotId,
            reason: 'The reel looks opened.',
            fields: ['research'],
            conflict: `Reading ${asks} differs.`,
            title: 'Is it unused?',
            blocks_approval: step.blocks,
            steps: [
              {
                id: 'state',
                prompt: 'Is it unused?',
                assumption: 'Unused.',
                answer: { kind: 'text' },
              },
            ],
          }),
        )
        assert.strictEqual(asked.ok, current, `asked: ${JSON.stringify(asked)}`)
        return `asked: ${asked.ok || asked.error}`
      }
      case 'flag': {
        asks += 1
        const flagged = await result(session.flag(token, problem(member.lotId, `Problem ${asks}.`)))
        assert.strictEqual(flagged.ok, current, `flagged: ${JSON.stringify(flagged)}`)
        if (flagged.ok) {
          flags.add((flagged as { flag: { id: string } }).flag.id)
        }
        return `flagged: ${flagged.ok || flagged.error}`
      }
    }
  }

  /** A turn of the stage's group on the real runner, its driver making the calls given. */
  async function turn(step: Extract<Event, { kind: 'turn' }>) {
    if ((await groupOf(step.stage))?.state !== 'queued') {
      await wake()
    }
    const group = await groupOf(step.stage)
    if (!group || group.state !== 'queued') {
      return `the ${step.stage} group is ${group?.state ?? 'none'}`
    }
    const failures: unknown[] = []
    let ran = false
    const driver: SessionDriver = async (started) => {
      ran = true
      const view = new Map<string, readonly string[]>()
      const steer = async () => {
        const item = await Promise.race([
          started.nextDelivery(),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 200)),
        ])
        if (item) {
          started.onDelivered(item.seq)
        }
        return Boolean(item)
      }
      try {
        await started.onStarted({
          providerSessionId: `test-${group.attemptId}`,
          actualModel: 'test',
        })
        const reads: InTurn[] = [
          { kind: 'read_inbox' },
          { kind: 'read_lot', lot: 0 },
          { kind: 'read_lot', lot: 1 },
        ]
        for (const each of [...(step.reads ? reads : []), ...step.steps]) {
          const call = [
            'read_inbox',
            'read_lot',
            'publish',
            'keep',
            'amend',
            'ask',
            'flag',
            'close',
            'steer',
          ]
          const said = call.includes(each.kind)
            ? await calls(each as InTurn, {
                attemptId: group.attemptId,
                token: started.capability,
                view,
                steer,
              })
            : await happens(each as Outside)
          note(each, said)
          await checkAll(each.kind)
        }
      } catch (error) {
        failures.push(error)
      }
    }
    const outcome = await runSessionTurn(
      { ...batch.deps, drivers: { 'synthetic-session/1': driver } },
      group.attemptId,
      new AbortController().signal,
    )
    if (failures.length) {
      throw failures[0]
    }
    assert.notStrictEqual(String(outcome), 'failed', 'a turn failed')
    return `${ran ? 'ran' : 'waited'}: ${String(outcome)}`
  }

  async function wake() {
    const { enqueued, scheduler } = recordingScheduler()
    const before = await groups()
    const unread = new Map(
      (
        await pool.query<{ attempt_id: string; others: boolean }>(
          // What a wake may answer: anything unread but a hold, or a mode it hasn't worked in.
          `SELECT g.attempt_id,
             EXISTS (SELECT 1 FROM agent_session_inbox x
               LEFT JOIN agent_session_cursor k ON k.session_lineage_id=x.session_lineage_id
               WHERE x.seq > COALESCE(k.acked_seq,0) AND x.idempotency_key NOT LIKE 'identity_hold:%'
                 AND (x.session_lineage_id=g.lineage_id OR x.session_lineage_id IN (
                   SELECT job_id FROM processing_attempt_lot l
                   WHERE l.attempt_id=g.attempt_id AND l.state='active')))
             OR EXISTS (SELECT 1 FROM processing_attempt_mode m
               WHERE m.attempt_id=g.attempt_id AND m.applied AND NOT m.continued) AS others
           FROM processing_lot_group g`,
        )
      ).rows.map((row) => [row.attempt_id, row.others]),
    )
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    const queued = (await groups()).filter(
      (group) =>
        group.state === 'queued' &&
        before.some((was) => was.attemptId === group.attemptId && was.state !== 'queued'),
    )
    // No session is woken by a hold, or by what parks with the held lot.
    for (const group of queued) {
      const runnable = await read(async (client) => {
        for (const member of group.members) {
          if (await memberRunnable(client, group.attemptId, member)) {
            return true
          }
        }
        return false
      })
      assert.isTrue(unread.get(group.attemptId), `a hold alone woke ${group.attemptId}`)
      assert.isTrue(runnable, `a session with no lot to work on was woken: ${group.attemptId}`)
    }
    assert.strictEqual(new Set(enqueued).size, enqueued.length, 'a session was queued twice')
    return queued.length ? 'woke some' : 'woke none'
  }

  async function fresh(step: Extract<Event, { kind: 'fresh' }>) {
    const lotId = lotIds[step.lot]!
    const row = (await batch.successors(lotId)).find((each) => each.stage === step.stage)
    if (!row) {
      return 'no session'
    }
    await excuse(lotId)
    return replaceSession(fixture.api.pool, fixture.config, batchId, row.job_id, randomUUID(), {
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      expected_revision: await jobRevision(fixture, row.job_id),
      attempt_id: row.attempt_id,
    }).then(
      () => 'started fresh',
      (error: unknown) => `fresh refused: ${(error as { code?: string }).code}`,
    )
  }

  function note(step: Event | InTurn, said: string) {
    trace.push(`${JSON.stringify(step).slice(0, 200)} -> ${said}`)
    saw(`${step.kind}: ${said.replace(/[0-9a-f-]{36}/g, 'one')}`)
  }

  /** Holds and decisions: never two unanswered holds of one lot in one group (design D5). */
  async function checkHolds() {
    const items = await inbox()
    const decisions = items.flatMap((item) => {
      const [kind, lotId, generation] = item.key.split(':')
      return kind === 'match' || kind === 'identity_decision'
        ? [{ ...item, lotId: lotId!, generation: BigInt(generation!) }]
        : []
    })
    const answered = (held: Hold, jobId: string, by = decisions) =>
      by.some(
        (item) =>
          item.lineage === jobId &&
          item.lotId === held.lotId &&
          (held.cause === 'search'
            ? item.generation >= held.generation
            : item.generation > held.generation),
      )
    const live = await groups()
    for (const item of items.filter((each) => !known.has(each.id))) {
      known.add(item.id)
      const [kind, lotId, generation, cause] = item.key.split(':')
      if (kind === 'identity_decision') {
        // One behind the lot's revision can't go on until Match's item moves it there.
        const said = item.changes.find((change) => change.kind === 'identity')
        assert.strictEqual(said?.from, said?.to, `a session behind was told to go on: ${item.key}`)
        saw('a decision under the same revision')
      }
      if (kind !== 'identity_hold') {
        continue
      }
      saw(`${cause} hold`)
      await checkCause(lotId!, BigInt(generation!), cause!)
      const group = live.find((each) => each.lineage === item.lineage)
      const member = group?.members.find((each) => each.lotId === lotId)
      const earlier = (holds.get(item.lineage) ?? []).filter((held) => held.lotId === lotId)
      if (member) {
        for (const held of earlier) {
          assert.isTrue(answered(held, member.jobId), `a second hold for ${lotId}: ${item.key}`)
        }
      }
      holds.set(item.lineage, [
        ...(holds.get(item.lineage) ?? []),
        { lotId: lotId!, generation: BigInt(generation!), cause: cause! },
      ])
    }
    return { live, decisions, answered }
  }

  /** A new hold had its cause: an identity no longer current, or a search for another one. */
  async function checkCause(lotId: string, generation: bigint, cause: string) {
    const { row, stopped } = await read(async (client) => {
      const sources = await identitySources(client, lotId)
      const facts = await proposalCurrentnessFacts(client, batchId, sources)
      return {
        row: (await readMatch(client, lotId))!,
        stopped: sources.some((id) => facts.get(id)?.stale),
      }
    })
    // A later search in the same step may have replaced what stopped it.
    if (row.searchGeneration > generation) {
      return
    }
    assert.isTrue(
      stopped || (cause === 'search' && row.identityRevision > (revisionAt.get(lotId) ?? 0n)),
      `a ${cause} hold for ${lotId} with its identity current`,
    )
  }

  /** The slot scan takes a group exactly while one of its lots can run. */
  async function checkSlotScan(live: Awaited<ReturnType<typeof groups>>) {
    for (const group of live) {
      const [scan, runnable] = await read(async (client) => {
        const db = queryDatabase(client)
        const rows = await db
          .select({ takes: sql<boolean>`${attemptNotHeld(db, { slotOrder: true })}` })
          .from(processingAttempts)
          .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
          .where(eq(processingAttempts.id, group.attemptId))
        const can = []
        for (const member of group.members) {
          can.push(await memberRunnable(client, group.attemptId, member))
        }
        return [rows[0]!.takes, can.includes(true)]
      })
      assert.strictEqual(scan, runnable, `the slot scan and the claim disagree: ${group.attemptId}`)
    }
  }

  async function checkAll(kind: string) {
    const { live, decisions, answered } = await checkHolds()
    await checkKept()

    // No membership ended because of an identity change.
    const gone = await pool.query<{ id: string; lot: string; state: string }>(
      `SELECT l.attempt_id||':'||l.job_id AS id, j.subject_id AS lot, l.state
       FROM processing_attempt_lot l JOIN processing_job j ON j.id=l.job_id
       WHERE j.batch_id=$1 AND l.state<>'active'`,
      [batchId],
    )
    for (const row of gone.rows.filter((each) => !ended.has(each.id))) {
      ended.add(row.id)
      assert.isTrue(excused.has(row.lot), `a lot left its session (${row.state}) on ${kind}`)
    }

    // What each lot's sessions published, and whether it is current.
    const outputs = await pool.query<{ id: string; attempt: string; lot: string; pinned: boolean }>(
      `SELECT p.id, p.attempt_id AS attempt, pm.lot_id AS lot,
         pm.outcome_revision=m.outcome_revision AND pm.identity_revision=m.identity_revision AS pinned
       FROM processing_proposal_match pm JOIN processing_match m ON m.lot_id=pm.lot_id
       JOIN processing_proposal p ON p.id=pm.proposal_id
       WHERE m.batch_id=$1 AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='research/1'`,
      [batchId],
    )
    const facts = await read((client) =>
      proposalCurrentnessFacts(
        client,
        batchId,
        outputs.rows.map((row) => row.id),
      ),
    )
    for (const row of outputs.rows) {
      publishedBy.set(row.id, row.attempt)
      publishedFor.set(row.lot, (publishedFor.get(row.lot) ?? new Set()).add(row.id))
      const current = !facts.get(row.id)?.stale
      assert.isTrue(!current || row.pinned, `output ${row.id} is current under another identity`)
      if (current) {
        wasCurrent.add(row.id)
      } else if (
        wasCurrent.delete(row.id) &&
        ['correct', 'answer', 'move', 'relink', 'state', 'media', 'same_item'].includes(kind)
      ) {
        // A count or an answer can stale it with the identity as it was.
        const match = await read((client) => readMatch(client, row.lot))
        const sources = await read((client) => identitySources(client, row.lot))
        const stale = await read((client) => proposalCurrentnessFacts(client, batchId, sources))
        if (match && row.pinned && !sources.some((id) => stale.get(id)?.stale)) {
          otherwiseStale.add(row.id)
        }
      }
    }

    // An identity change closes no question, and no closed question blocks.
    const questions = await pool.query<{
      id: string
      lot: string
      state: string
      blocks: boolean
      excused: boolean
    }>(
      `SELECT q.id, j.subject_id AS lot, q.state, q.blocks_approval AS blocks,
         EXISTS (SELECT 1 FROM processing_question_closure c WHERE c.question_id=q.id)
         OR EXISTS (SELECT 1 FROM processing_question_replacement r WHERE r.question_id=q.id)
         OR j.current_attempt_id IS DISTINCT FROM q.attempt_id
         OR NOT EXISTS (SELECT 1 FROM processing_attempt_lot l
           WHERE l.attempt_id=q.attempt_id AND l.job_id=q.job_id AND l.state='active') AS excused
       FROM processing_question q JOIN processing_job j ON j.id=q.job_id
       WHERE j.batch_id=$1 AND j.stage<>'examine'`,
      [batchId],
    )
    for (const question of questions.rows) {
      assert.isTrue(
        question.state !== 'superseded' || question.excused,
        `question ${question.id} closed on ${kind}`,
      )
    }
    for (const lotId of lotIds) {
      const blocked = questions.rows.some(
        (question) => question.lot === lotId && question.state === 'open' && question.blocks,
      )
      assert.strictEqual(
        (await sessionIssues(batch, lotId)).includes('question_unanswered'),
        blocked,
        `whether ${lotId} is blocked by a question`,
      )
    }
    assert.includeMembers(
      (await shownFlags(batch)).map((flag) => flag.id),
      [...flags],
      'a flag was lost',
    )

    for (const lotId of lotIds) {
      const row = await read((client) => readMatch(client, lotId))
      revisionAt.set(lotId, row?.identityRevision ?? 0n)
    }
    await checkSlotScan(live)
    for (const group of live) {
      for (const member of group.members) {
        await checkMember(group, member, {
          decisions,
          answered,
          questions: questions.rows,
        })
      }
    }
  }

  async function checkMember(
    group: Awaited<ReturnType<typeof groups>>[number],
    member: MemberWork,
    {
      decisions,
      answered,
      questions,
    }: {
      decisions: Awaited<ReturnType<typeof checkHolds>>['decisions']
      answered: Awaited<ReturnType<typeof checkHolds>>['answered']
      questions: { id: string; lot: string; state: string }[]
    },
  ) {
    const work = lotSessionWork(group.attemptId, member)
    const now = await read(async (client) => {
      const db = queryDatabase(client)
      const scan = await db
        .select({
          runs: sql<boolean>`${lotMayRunSql(db, sql.raw(identityFailuresSql('processing_job.subject_id')))}`,
        })
        .from(processingJobs)
        .where(eq(processingJobs.id, member.jobId))
      const row = await readMatch(client, member.lotId)
      return {
        runs: await lotMayRun(client, work),
        scan: scan[0]!.runs,
        runnable: await memberRunnable(client, group.attemptId, member),
        settled:
          row !== undefined &&
          !searchPending(row) &&
          (await currentOutcome(client, row)) !== undefined,
        outputs: (await selectOutputsToDecide(client, member.jobId, member.lotId)).rows,
      }
    })
    assert.strictEqual(now.scan, now.runs, `the scan and the claim disagree about ${member.lotId}`)
    if (!now.settled || !now.runnable) {
      return
    }
    for (const held of (holds.get(group.lineage) ?? []).filter(
      (each) => each.lotId === member.lotId,
    )) {
      assert.isTrue(answered(held, member.jobId), `${member.lotId} runs with a hold unanswered`)
    }
    const latest = decisions
      .filter((item) => item.lineage === member.jobId && item.lotId === member.lotId)
      .at(-1)
    const listed = new Set(
      (latest?.changes ?? []).flatMap((change) =>
        change.kind === 'proposal'
          ? [change.proposal_id]
          : change.kind === 'open_question'
            ? [change.question_id]
            : [],
      ),
    )
    if (member.manifest.stage === 'research') {
      // The newest alone decides: an older one that is still current was replaced.
      const newest = [...(publishedFor.get(member.lotId) ?? [])].at(-1)
      assert.deepEqual(
        now.outputs.map(({ id }) => id),
        newest === undefined || (await isCurrent(newest)) ? [] : [newest],
        `the newest output of ${member.lotId}`,
      )
    }
    // A session begun since reads what an earlier one published in its own brief.
    for (const output of now.outputs.filter(
      (each) => publishedBy.get(each.id) === group.attemptId && !otherwiseStale.has(each.id),
    )) {
      assert.isTrue(listed.has(output.id), `output ${output.id} is in no decision`)
      saw('an output to decide on')
    }
    const asked = await pool.query<{ id: string }>(
      `SELECT q.id FROM processing_question q JOIN processing_match m ON m.lot_id=$2
       WHERE q.job_id=$1 AND q.attempt_id=$3 AND q.state='open' AND q.identity_revision<m.identity_revision`,
      [member.jobId, member.lotId, group.attemptId],
    )
    for (const { id } of asked.rows.filter((row) => questions.some((each) => each.id === row.id))) {
      assert.isTrue(listed.has(id), `question ${id} is in no decision`)
      saw('a question to decide on')
    }
  }

  return {
    async start() {
      await grantMedia(pool, fixture.api.name, 'api')
      const snapshot = await snapshotOf(fixture, batchId)
      lotIds = LABELS.map((label) => snapshot.lots.find((item) => item.label === label)!.id)
      for (const item of await inbox()) {
        known.add(item.id)
      }
      await checkAll('start')
    },
    async step(step: Event) {
      const did = async () => {
        switch (step.kind) {
          case 'turn':
            return turn(step)
          case 'wake':
            return wake()
          case 'fresh':
            return fresh(step)
          default:
            return happens(step)
        }
      }
      if (step.kind === 'turn') {
        trace.push(`${step.stage} turn:`)
      }
      note(step.kind === 'turn' ? { ...step, steps: [] } : step, await did())
      await checkAll(step.kind)
      if (step.kind === 'settle') {
        for (const [lotId, since] of excused) {
          // A question is not a decision: the lot can still leave once it is answered or searched again.
          if ((await outcomeOf(lotId)) > since && !(await asksAbout(lotId))) {
            excused.delete(lotId)
          }
        }
      }
    },
    /** Names each lot again, checks any InvenTree didn't answer for, and settles: every lot still in a session can go on. */
    async converge() {
      await media({ kind: 'media', change: 'restore' })
      for (const [index] of LABELS.entries()) {
        await publishIdentity({
          kind: 'identity',
          lot: index,
          named: 'the same',
          confidence: 'high',
          nsn: false,
        })
      }
      // The very same identity isn't searched again, so an unanswered search waits for the operator.
      for (const [index, id] of lotIds.entries()) {
        if ((await read((client) => readMatch(client, id)))?.state === 'unavailable') {
          await checkAgain({ kind: 'check', lot: index })
        }
      }
      await settle(true)
      await checkAll('settle')
      for (const group of await groups()) {
        for (const member of group.members) {
          const led = await reliance(lotIds.indexOf(member.lotId))
          const open = await asksAbout(member.lotId)
          if (led && !open) {
            assert.isTrue(
              await read((client) => lotMayRun(client, lotSessionWork(group.attemptId, member))),
              `${member.lotId} is still held`,
            )
          }
        }
      }
    },
  }
}

/** Runs the events on a batch of its own, dropped after, so a deep run holds one at a time. */
function run(t: TestHooks, events: Event[]) {
  return cleanupScope(async (step) => {
    const batch = await formedBatch(step, { lotsPerSession: { research: 2, images: 2 } })
    const { fake, reader } = await fakeMatchReader(step, batch.fixture)
    await fake.seedMatch({
      categories: [{ pk: 80, name: 'LEDs' }],
      parts: [{ pk: 144, name: 'A known LED', category: 80 }],
      manufacturerParts: [
        {
          pk: 501,
          part: 144,
          mpn: 'KNOWN-1',
          manufacturer: 61,
          manufacturer_name: 'Lite-On',
        },
      ],
    })
    const trace: string[] = []
    try {
      const sequence = underTest(batch, reader, trace)
      await sequence.start()
      for (const event of events) {
        await sequence.step(event)
      }
      await sequence.converge()
    } catch (error) {
      throw new Error(`${String(error)}\ntrace:\n${trace.join('\n')}`, { cause: error })
    }
  }, t)
}

function reached(...what: string[]) {
  for (const each of what) {
    assert.isAbove(seen.get(each) ?? 0, 0, `${each}: ${JSON.stringify([...seen])}`)
  }
}

describe('stale-lots-sequence', () => {
  beforeEach(() => seen.clear())

  test(
    'each kind of event in turn keeps each lot in its sessions',
    { timeout: 3 * RUN_MS },
    async (t) => {
      await run(t, [...OPENING, ...EACH_KIND])
      reached(
        'a decision under the same revision',
        'check: 202',
        'unavailable: settled unavailable',
        'wake: woke some',
        'amend: amended: true',
        'keep: refused as stale',
        'keep: stored whole',
        'keep: current already',
        'keep: stored patched',
        'same_item: marked',
        'media: remove done',
        'media: restore done',
        `state: stated ${NAMED[1]}`,
      )
    },
  )

  test(
    'random orders of identity changes, edits, settlements and turns keep each lot in its sessions',
    { timeout: runs('intake/stale-lots') * RUN_MS + 60_000 },
    async (t) => {
      await check(
        'intake/stale-lots',
        'groups-and-operator',
        [fc.array(event, { minLength: STEPS, maxLength: STEPS })],
        (events) => run(t, [...OPENING, ...events]),
      )
      reached('stale hold', 'search hold', 'an output to decide on', 'a question to decide on')
      console.log(`stale-lots-sequence: ${JSON.stringify(Object.fromEntries(seen))}`)
    },
  )
})
