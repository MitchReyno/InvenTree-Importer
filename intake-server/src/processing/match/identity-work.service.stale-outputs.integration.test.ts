import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { cleanupScope, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type {
  BatchMatchDto,
  BriefEntryDto,
  CaptureSnapshotDto,
  EvidenceReadingsDto,
  SessionRevisionV2Dto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { toldStale, wakingSessionInbox } from '#/agents/tools/inbox.service.ts'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { fieldsSuperseded } from '#/processing/currentness.service.ts'
import { selectProposalsOnPastSets } from '#/processing/inputs.repository.ts'
import { matchGate } from './gate.service.ts'
import { requestDriftedSearches } from './match.service.ts'
import { matchSearch } from './search.service.ts'
import { settlePendingSearches } from './settle.service.ts'
import { setSessionState } from '#/agents/session/session-transition.service.ts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { matchIdentityCurrent } from './validation.service.ts'
import { decodeIdentity, readMatch } from './state.service.ts'
import { finishedIn } from '#/processing/lot-work.service.ts'
import { currentLotFacts } from '#/processing/stable-identity.service.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { applyIdentifyResults, formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { replace } from '#test/support/continuation.ts'
import { wake } from '#test/support/identify-lots.ts'
import { catalogue, observeMaker } from '#test/support/field-figures.ts'
import { reliedNow } from '#test/support/relied-values.ts'
import { running, inputOf, lotInputOf } from '#test/support/stage-sessions.ts'
import { citations, result, revisions, tools } from '#test/support/stage-outputs.ts'
import { edit, matchCommand, observedOf, snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'

/** A deep run of a sequence takes minutes. */
const SEQUENCE_TIME = { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 }

const QUANTITY = ['identity', 'quantity']

/** The key Research's match note adds, and an InvenTree Part only that key finds. */
const NOTED_KEY = '1N914'

const FOUND_BY_NOTE = {
  parts: [{ pk: 914, name: 'Small signal diode', ipn: 'DIO-0914' }],
  manufacturerParts: [
    {
      pk: 9141,
      part: 914,
      mpn: NOTED_KEY,
      manufacturer: 7,
      manufacturer_name: 'Diodes Incorporated',
    },
  ],
}

/** An amendment that leaves what the lot is open. */
const UNRESOLVED = { resolution: 'unresolved', mpn: undefined, mpn_evidence: undefined }

/** An InvenTree Part the lot's own identity finds. */
const FOUND_BY_OWN_KEY = {
  parts: [{ pk: 415, name: 'Switching diode', ipn: 'DIO-0415' }],
  manufacturerParts: [
    { ...FOUND_BY_NOTE.manufacturerParts[0], pk: 4151, part: 415, mpn: '1N4148W-7-F' },
  ],
}

/** What a Research output relies on beside its note and pinned identity. */
interface Reliance {
  fields?: string[]
  proposals?: string[]
  /** The lot's observation, as Capture has it now. */
  observation?: boolean
  /** The lot's set of observations, at its version now. */
  set?: boolean
}

/** A lot Research is identifying, with an empty InvenTree unless `seed` fills it. */
async function identifying(t: TestHooks) {
  const batch = await formedBatch(t, { identify: true, note: REEL })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  const { fake, reader } = await fakeMatchReader(t, fixture)
  const session = tools(batch)
  const lotId = (await snapshotOf(fixture, batchId)).lots.find(
    (item: CaptureSnapshotDto['lots'][number]) => item.origin === 'agent',
  )!.id
  const job = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
  const { manifest, digest } = await inputOf(fixture, job.attempt_id)
  const { note } = citations(manifest)
  const researcher = await running(fixture, job.attempt_id)
  /** The Research session the outputs come from, and what it was given. */
  let working = { attempt: job.attempt_id, researcher, pins: manifest.pinned_proposal_ids }
  /** Goes on in the session Research has now, which a decision or a search may have replaced. */
  const followResearch = async () => {
    const { rows } = await pool.query<{ attempt: string }>(
      'SELECT current_attempt_id AS attempt FROM processing_job WHERE id=$1',
      [job.job_id],
    )
    const [{ attempt }] = rows
    if (attempt !== working.attempt) {
      const pins = (await lotInputOf(fixture, attempt)).manifest.pinned_proposal_ids
      working = { attempt, researcher: await running(fixture, attempt), pins }
    }
  }

  const lotNow = () => observedOf(fixture, batchId, lotId)
  const publish = async (kind: string, rests: Reliance, said: object) => {
    const { lot, cited } = await lotNow()
    const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
    // A research/1 that relies on the quantity names the value it used.
    const counted = kind === 'research/1' && rests.fields?.includes('quantity')
    const values = counted ? [await reliedNow(batch, lotId, 'quantity')] : undefined
    return result(
      session.propose(working.researcher, {
        proposal: {
          schema_version: kind,
          subject_id: lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: {
            fields: rests.fields ?? ['identity'],
            ...(values ? { values } : {}),
            sources: [
              note,
              ...working.pins.map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.proposals ?? []).map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.observation ? [cited] : []),
              ...(rests.set ? [set] : []),
            ],
          },
          ...said,
        },
      }),
    )
  }
  const evidence = { confidence: 'high', sources: [note] }
  const amend = (rests: Reliance = {}, said: object = {}) =>
    publish(
      'research-identity/1',
      { fields: ['identity', 'research'], ...rests },
      {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        mpn_evidence: evidence,
        manufacturer: 'Diodes',
        manufacturer_evidence: evidence,
        ...said,
      },
    )
  const research = (rests: Reliance = {}) => publish('research/1', rests, {})
  const noted = (rests: Reliance = {}, names: readonly string[] = [NOTED_KEY]) =>
    publish('research/1', rests, {
      match_notes: names.map((value) => ({
        kind: 'alias',
        text: 'Cross-reference',
        key: { kind: 'mpn', value },
      })),
    })
  const applied = () => applyIdentifyResults(fixture)
  const settle = () => settleMatch(fixture, reader)
  /** Merges the output's identity work and settles its search as `step`. */
  const merge = async (stored: { ok: boolean; id?: unknown }, step: string) => {
    assert.strictEqual(stored.ok, true, JSON.stringify(stored))
    assert.deepEqual(await applied(), ['merged'])
    assert.deepEqual(await settle(), [step])
    return String(stored.id)
  }
  const acknowledge = async () => {
    const page = await result(session.read_inbox(working.researcher, { after_seq: '0' }))
    assert.ok(page.ok && page.read_token, JSON.stringify(page))
    await result(
      session.read_inbox(working.researcher, { after_seq: '0', read_token: page.read_token }),
    )
  }
  const row = async () => (await transaction(pool, (client) => readMatch(client, lotId)))!
  const gate = async (stage: 'research' | 'images') => {
    const now = await transaction(pool, (client) => matchGate(client, lotId, stage))
    return now.allowed ? 'allowed' : now.reason
  }
  const staleReason = async (id: string) =>
    (
      await pool.query<{ reason: string }>(
        'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
        [id],
      )
    ).rows[0]?.reason ?? null
  const match = async () => {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }
  return {
    ...{ batch, fixture, batchId, lotId, job, digest, session, researcher, fake },
    ...{
      amend,
      research,
      noted,
      merge,
      settle,
      acknowledge,
      followResearch,
      gate,
      staleReason,
      match,
      row,
    },
    /** Whether Match, its read and preparation take the identity's parts as current. */
    identityCurrent: async () => {
      const now = await row()
      return transaction(pool, (client) => matchIdentityCurrent(client, now))
    },
    notes: async () => decodeIdentity(await row()).notes ?? [],
    applied,
    searches: async () => (await row()).searchGeneration,
    searchedKeys: async () => {
      const lot = (await match()).lots.find((item) => item.lot_id === lotId)!
      return lot.keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : []))
    },
    setQuantity: (value: string) =>
      edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } }),
    /** The operator's correction of the lot's observation. */
    correct: async (values: { visible_count?: number; readings?: EvidenceReadingsDto }) => {
      const { observation } = await lotNow()
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        ...values,
      })
    },
    /** The lead counts the lot from its observation as it is now. */
    publishFacts: async (value: string) => {
      const { lot, cited } = await lotNow()
      const { note: read } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const lead = await running(fixture, batch.leadAttempt)
      // A count is refused until the lead has read what changed.
      await result(session.read_batch(lead, {}))
      const published = await result(
        session.propose(lead, {
          proposal: {
            schema_version: 'examine-facts/1',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [read],
            relies_on: { fields: ['quantity'], sources: [read, set, cited] },
            quantity: {
              value,
              basis: 'Counted.',
              confidence: 'high',
              sources: [
                {
                  kind: 'evidence_observation',
                  evidence_observation_id: cited.evidence_observation_id,
                },
              ],
            },
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return String(published.id)
    },
    /** The lead names the lot again, from its observation as it is now. */
    publishIdentity: async (mpn?: string) => {
      const { lot, observation, cited } = await lotNow()
      const { note: read } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const published = await result(
        session.propose(await running(fixture, batch.leadAttempt), {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [read],
            relies_on: { fields: ['identity'], sources: [read, set, cited] },
            markings: [{ observation_id: observation.id, text: ['TK-1N4148'] }],
            candidates: mpn
              ? [
                  {
                    mpn,
                    manufacturer: 'Diodes',
                    confidence: 'high',
                    sources: [{ kind: 'note', note_id: read.note_id }],
                  },
                ]
              : [],
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    },
    /** The lots a sweep of Match requests a search for. */
    sweep: async () => (await requestDriftedSearches(fixture.api.pool, fixture.config)).searched,
    /** Settles the requested searches, with `during` happening while each runs. */
    settleRequested: (during: () => Promise<unknown>) => {
      const search = matchSearch(fixture.api.pool, fixture.config, reader)
      return settlePendingSearches(fixture.api.pool, fixture.config, async (request) => {
        const found = await search(request)
        await during()
        return found
      })
    },
    /** Searches as `settle` does while InvenTree can't be reached. */
    settleOffline: async () => {
      const { api, config } = fixture
      await requestDriftedSearches(api.pool, config)
      const search = matchSearch(api.pool, config, reader)
      return settlePendingSearches(api.pool, config, async (request) => ({
        ...(await search(request)),
        searched: 'unavailable',
        candidates: [],
        verdict: 'none',
      }))
    },
    /** The fields and reason of every revision a session was sent. */
    told: async (jobId: string) =>
      (await revisions(fixture, jobId)).map(({ fields, reason }) => ({ fields, reason })),
    /** Every change Research's session was sent about these proposals. */
    toldOf: async (id: string) =>
      (
        await pool.query<{ change: { state: string } }>(
          `SELECT c.change FROM agent_session_inbox x
           CROSS JOIN LATERAL jsonb_array_elements(x.payload->'changes') AS c(change)
           WHERE x.session_lineage_id=$1 AND x.kind='revision' AND c.change->>'proposal_id'=$2
           ORDER BY x.seq`,
          [job.job_id, id],
        )
      ).rows.map((item) => item.change.state),
  }
}

/** That lot once Match cleared it on Research's amendment, with Research working in full. */
async function researched(t: TestHooks) {
  const lot = await identifying(t)
  const amendment = await lot.merge(await lot.amend(), 'clear')
  await lot.acknowledge()
  return { ...lot, amendment }
}

type Lot = Awaited<ReturnType<typeof researched>>

/**
 * That lot with a second amendment saying the same, which no answer about Research's work stales,
 * and Research started again from both, unless it goes on in the session that gave them. With
 * `corrected` both amend what the operator said the lot is.
 */
async function researchedTwice(t: TestHooks, { restarted = true, corrected = false } = {}) {
  const lot = await researched(t)
  const { fixture, batchId, job } = lot
  const { pool } = fixture.db

  /** The Research job, its current attempt and what that is pinned to. */
  const now = async () => {
    const found = await pool.query<{ state: string; attempt: string | null }>(
      'SELECT state,current_attempt_id AS attempt FROM processing_job WHERE id=$1',
      [job.job_id],
    )
    const { state, attempt } = found.rows[0]
    const pins = attempt ? (await lotInputOf(fixture, attempt)).manifest.pinned_proposal_ids : []
    return { state, attempt, pins }
  }
  /** Ends a turn of the current attempt as the runner does (`setSessionState`). */
  const end = async (state: 'finished' | 'failed') => {
    const attempt = (await now()).attempt!
    for (const next of ['running', state] as const) {
      const settled = await transaction(fixture.runner.pool, (client) =>
        setSessionState(client, attempt, job.job_id, next),
      )
      assert.strictEqual(settled, next)
    }
  }
  /** The current attempt reads its whole inbox; gives its capability. */
  const readInbox = async () => {
    const token = await running(fixture, (await now()).attempt!)
    const page = await result(lot.session.read_inbox(token, { after_seq: '0' }))
    if (page.read_token) {
      const { read_token } = page
      await result(lot.session.read_inbox(token, { after_seq: '0', read_token }))
    }
    return token
  }
  /** The current attempt reads its inbox and publishes. */
  const publish = async (kind: string, fields: string[], said: object) => {
    const { manifest } = await lotInputOf(fixture, (await now()).attempt!)
    const { note } = citations(manifest)
    const token = await readInbox()
    return result(
      lot.session.propose(token, {
        proposal: {
          schema_version: kind,
          subject_id: lot.lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: { fields, sources: [note] },
          ...said,
        },
      }),
    )
  }
  /** Research amends the identity with what it already says. */
  const amendAgain = async (fields = ['identity', 'research']) => {
    const { attempt } = await now()
    const { note } = citations((await lotInputOf(fixture, attempt!)).manifest)
    const evidence = { confidence: 'high', sources: [note] }
    return publish('research-identity/1', fields, {
      resolution: 'resolved',
      mpn: '1N4148W-7-F',
      mpn_evidence: evidence,
      manufacturer: corrected ? 'Lite-On' : 'Diodes',
      manufacturer_evidence: evidence,
    })
  }
  /** The worker settles failed groups and claims what waits. */
  const recover = async () => {
    await lot.batch.successors(lot.lotId)
    return now()
  }
  let { amendment } = lot
  if (corrected) {
    const refs = await catalogue(lot.batch)
    const manufacturer = { company: refs.company, mpn: '1N4148W-7-F' }
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Diode',
      lot_ids: [lot.lotId],
      spec: {
        name: 'Diode',
        category: refs.category,
        parameters: [],
        manufacturer,
        supplier: null,
        tags: [],
      },
    })
    await lot.settle()
    await recover()
    amendment = await lot.merge(await amendAgain(), 'clear')
    assert.strictEqual(decodeIdentity(await lot.row()).kind, 'operator')
  }
  const steady = await lot.merge(await amendAgain(['identity']), 'keep')
  if (restarted) {
    const { attempt } = await now()
    assert.strictEqual(await replace(fixture, batchId, job.job_id, attempt!), 'accepted')
    await recover()
  }
  return {
    ...lot,
    amendment,
    steady,
    now,
    readInbox,
    amendAgain,
    recover,
    /** Research publishes its output and its turn ends. */
    finish: async () => {
      const stored = await publish('research/1', ['identity'], {})
      await end('finished')
      return stored
    },
    endTurn: () => end('finished'),
    fail: () => end('failed'),
  }
}

/** That lot with a merged amendment that no answer about Research's work stales. */
async function steadied(t: TestHooks) {
  const lot = await identifying(t)
  const amendment = await lot.merge(await lot.amend({ fields: ['identity'] }), 'clear')
  await lot.acknowledge()
  return { ...lot, amendment }
}

/** That lot, asked about a second amendment that names a different Part and that such an answer stales. */
async function conflicting(t: TestHooks) {
  const lot = await steadied(t)
  const stored = await lot.amend({}, { mpn: 'BC547B' })
  assert.strictEqual(stored.ok, true, JSON.stringify(stored))
  assert.deepEqual(await lot.applied(), ['question'])
  return { ...lot, conflict: String(stored.id) }
}

/** The draft of another lot the operator added, which confirms no identifiers. */
async function otherDraft({ batch, fixture, batchId }: Pick<Lot, 'batch' | 'fixture' | 'batchId'>) {
  const { category } = await catalogue(batch)
  const label = 'Diodes'
  await edit(fixture, batchId, { kind: 'add_lot', label, note: '', part_subject_id: null })
  const added = async () =>
    (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.label === label)!
  const none = { parameters: [], manufacturer: null, supplier: null, tags: [] }
  const spec = { name: label, category, ...none }
  await edit(fixture, batchId, { kind: 'start_part', label, lot_ids: [(await added()).id], spec })
  return (await added()).part_subject_id!
}

/** The lot goes on with its note's key, and Research's next output is stored and current. */
async function goesOn(lot: Lot, noted: string) {
  assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
  assert.strictEqual(await lot.identityCurrent(), true)
  assert.deepEqual(await lot.notes(), [noted])
  // Checking again still searches with the note's key, and keeps the outcome.
  await checkAgain(lot, 'keep')
  assert.include(await lot.searchedKeys(), NOTED_KEY)
  const again = await lot.research()
  assert.strictEqual(again.ok, true, JSON.stringify(again))
  assert.strictEqual(await lot.staleReason(String(again.id)), null)
}

const COUNT_TO_LEAD = {
  fields: ['quantity'],
  reason:
    'The operator corrected an observation’s count (or same-item mark), which doesn’t change what its lot is; publish the lot’s facts again.',
}

const COUNT_TO_RESEARCH = {
  fields: ['quantity'],
  reason:
    'The operator corrected an observation’s count (or same-item mark) that this lot’s work relied on; revise what relied on it.',
}

/**
 * An answer to Research's question about its own work (`answerSessionQuestion`): stales what relies
 * on `research`, as `amend` does and Examine's identity doesn't.
 */
async function staleAmendments(lot: Pick<Lot, 'fixture' | 'batchId' | 'lotId' | 'job'>) {
  await transaction(lot.fixture.db.pool, (client) =>
    fieldsSuperseded(client, {
      batchId: lot.batchId,
      subjectId: lot.lotId,
      fields: ['research'],
      reason: 'answer_received',
      message: 'A question was answered: Which variant is it?',
      key: `answer:${randomUUID()}`,
      except: lot.job.job_id,
      changes: [],
      context: { origin: { by: 'operator' }, briefRevision: '1' },
    }),
  )
}

/** The dropped amendments a session's lineage was told of, by its items' keys. */
async function toldDropped(lot: Pick<Lot, 'fixture'>, lineage: string) {
  const items = await lot.fixture.db.pool.query<{ key: string; payload: SessionRevisionV2Dto }>(
    `SELECT idempotency_key AS key, payload FROM agent_session_inbox
     WHERE session_lineage_id=$1 AND idempotency_key LIKE '%dropped_amendment:%' ORDER BY seq`,
    [lineage],
  )
  return items.rows
}

/** The dropped amendments the lead's or Research's brief lists when it reads it now. */
async function droppedInBrief(lot: Lot, by: 'lead' | 'research') {
  const page = await result(
    by === 'lead'
      ? lot.session.read_batch(await running(lot.fixture, lot.batch.leadAttempt), {})
      : lot.session.read_lot(lot.researcher, { lot_id: lot.lotId }),
  )
  assert.ok(page.brief, JSON.stringify(page))
  assert.isNotOk(page.brief.next_page_token)
  return page.brief.entries.filter((entry) => entry.kind === 'dropped_amendment')
}

type Asked = Pick<Lot, 'match' | 'fixture' | 'batchId' | 'lotId'>

const openQuestions = async (lot: Asked) =>
  (await lot.match()).questions.filter((item) => item.lot_id === lot.lotId && item.state === 'open')

/** Answers the lot's open match question. */
async function answer(lot: Asked, option: string) {
  const [asked] = await openQuestions(lot)
  return lot.fixture.http(`/batches/${lot.batchId}/match/questions/${asked.id}/answers`, {
    expected_question_revision: asked.revision,
    steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
  })
}

const answerNewPart = (lot: Asked) => answer(lot, 'new_part')

async function checkAgain(lot: Lot, step: string) {
  const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
    lot_ids: [lot.lotId],
  })
  assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
  assert.deepEqual(await lot.settle(), [step])
}

/** Decides the lot's question again, from the latest settled search. */
async function decideAgain(lot: Lot, option: string) {
  const reopened = await lot.fixture.http(
    `/batches/${lot.batchId}/match/lots/${lot.lotId}/question`,
    {},
  )
  assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
  const answered = await answer(lot, option)
  assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
}

/** Every stage the decision runs is claimed by the worker and starts its turn. */
async function runs(lot: Lot, stages: Record<string, string>) {
  assert.deepEqual(await openQuestions(lot), [])
  const work = await lot.batch.successors(lot.lotId)
  for (const [stage, mode] of Object.entries(stages)) {
    assert.strictEqual(await lot.gate(stage as 'research' | 'images'), 'allowed', stage)
    const row = work.find((item) => item.stage === stage)!
    assert.strictEqual(row.attempt_state, 'queued', stage)
    const { manifest } = await lotInputOf(lot.fixture, row.attempt_id)
    assert.strictEqual(manifest.match?.mode.mode, mode)
    const turn = await runSessionTurn(lot.batch.deps, row.attempt_id, new AbortController().signal)
    assert.notInclude(['cancelled', 'queued'], turn, stage)
  }
}

// Which of a lot's Match identity parts must be current for its stages, its match question and its
// preparation: Examine's identity and Research's amendments, not a research/1 whose match note
// gave search keys.
describe('identity work beside stale outputs', () => {
  test('a quantity edit stales a noted research/1 and tells its session, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    assert.deepEqual(await lot.toldOf(noted), ['stale'])
    await goesOn(lot, noted)
  })

  test('an answered quantity question stales a noted research/1, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    const question = await result(lot.session.ask(lot.researcher, syntheticQuestion(lot.lotId)))
    assert.strictEqual(question.ok, true, JSON.stringify(question))
    const { fixture, batchId } = lot
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: lot.job.attempt_id,
      input_sha256: lot.digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await lot.staleReason(noted), 'answer_received')
    await goesOn(lot, noted)
  })

  test('a match question found by a note is still answered once the noted output is stale', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'question')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    // The question still holds the lot's stages, as any open one does.
    assert.strictEqual(await lot.gate('images'), 'held')
    const answered = await answerNewPart(lot)
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await lot.gate('images'), 'allowed')
  })

  test('a match question waits while an amendment that didn’t open it is stale, and is answered while it is current', async (t) => {
    for (const stale of [false, true]) {
      const lot = await researched(t)
      await lot.fake.seedMatch(FOUND_BY_NOTE)
      // The note's key opened the question; the amendment was merged before it.
      await lot.merge(await lot.noted(), 'question')
      if (stale) {
        await staleAmendments(lot)
      }
      const answered = await answerNewPart(lot)
      assert.strictEqual(answered.status, stale ? 409 : 200, JSON.stringify(answered.value))
      if (stale) {
        assert.strictEqual((answered.value as { code: string }).code, 'match_waiting')
      }
    }
  })

  test('an amendment can’t rely on the quantity, so a quantity edit leaves it current', async (t) => {
    const lot = await identifying(t)
    const refused = await lot.amend({ fields: QUANTITY })
    assert.strictEqual(refused.ok, false)
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
    assert.include(String(refused.message), 'Remove quantity from relies_on.fields.')
    // Corrected as it says, it merges.
    const amendment = await lot.merge(await lot.amend(), 'clear')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(amendment), null)
    assert.strictEqual(await lot.gate('images'), 'allowed')
  })

  const DECISIONS = [
    ['add_stock_1', { images: 'stock' }],
    ['fill_gaps_1', { research: 'gaps', images: 'stock' }],
  ] as const

  test('an identity saying the same after a note’s Part was accepted keeps the note and the decision, and another drops both', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const noted = await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    const revision = async () =>
      (await lot.match()).lots.find((item) => item.lot_id === lot.lotId)!.identity_revision
    const before = await revision()

    // What Research amended the lot's identity to say.
    await lot.publishIdentity('1N4148W-7-F')
    assert.deepEqual(await lot.settle(), ['keep'])
    assert.strictEqual(await revision(), before)
    assert.deepEqual(await lot.notes(), [noted])
    assert.include(await lot.searchedKeys(), NOTED_KEY)
    assert.deepEqual(await openQuestions(lot), [])

    await lot.publishIdentity('1N4148WS')
    await lot.settle()
    assert.strictEqual(await revision(), String(BigInt(before!) + 1n))
    assert.deepEqual(await lot.notes(), [])
    assert.notInclude(await lot.searchedKeys(), NOTED_KEY)
  })

  for (const [option, stages] of DECISIONS) {
    test(`${option} on the Part a match note found runs the lot’s stages, and checking again keeps it`, async (t) => {
      const lot = await researched(t)
      await lot.fake.seedMatch(FOUND_BY_NOTE)
      const noted = await lot.merge(await lot.noted(), 'question')
      const answered = await answer(lot, option)
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      await runs(lot, stages)
      await checkAgain(lot, 'keep')
      assert.deepEqual(await lot.notes(), [noted])
      assert.include(await lot.searchedKeys(), NOTED_KEY)
      assert.strictEqual(await lot.gate('images'), 'allowed')
      assert.deepEqual(await openQuestions(lot), [])
    })

    test(`${option} on the lot’s own match runs its stages though an earlier note found nothing`, async (t) => {
      const lot = await researched(t)
      const noted = await lot.merge(await lot.noted(), 'keep')
      await lot.fake.seedMatch(FOUND_BY_OWN_KEY)
      await checkAgain(lot, 'question')
      const answered = await answer(lot, option)
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      await runs(lot, stages)
      await checkAgain(lot, 'keep')
      assert.deepEqual(await lot.notes(), [noted])
      assert.strictEqual(await lot.gate('images'), 'allowed')
    })
  }

  test('deciding again from an accepted Part to New Part, and back, runs the stages each time', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    await decideAgain(lot, 'new_part')
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
    await decideAgain(lot, 'fill_gaps_1')
    await runs(lot, { research: 'gaps', images: 'stock' })
  })

  test('after the operator unlinks an accepted Part the lot waits, and its next search leaves the note out', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    await edit(lot.fixture, lot.batchId, { kind: 'lot', id: lot.lotId, part_subject_id: null })
    assert.strictEqual(await lot.gate('images'), 'held')
    await lot.publishIdentity()
    await lot.settle()
    assert.deepEqual(await lot.notes(), [])
    assert.notInclude(await lot.searchedKeys(), NOTED_KEY)
  })

  test('a note still waiting to be merged when the operator accepts a Part is superseded, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const waiting = await lot.noted()
    assert.strictEqual(waiting.ok, true, JSON.stringify(waiting))
    await lot.fake.seedMatch(FOUND_BY_OWN_KEY)
    await checkAgain(lot, 'question')
    assert.strictEqual((await answer(lot, 'fill_gaps_1')).status, 200)
    assert.deepEqual(await applyIdentifyResults(lot.fixture), ['superseded'])
    assert.deepEqual(await lot.notes(), [])
    await runs(lot, { research: 'gaps', images: 'stock' })
  })

  test('a republish keeps a name it leaves out, searches the new one, and asks nothing already declined', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const first = await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answerNewPart(lot)).status, 200)
    await lot.acknowledge()
    const second = await lot.merge(await lot.noted({}, ['1N4448']), 'keep')
    assert.deepEqual(await lot.notes(), [first, second])
    assert.includeMembers(await lot.searchedKeys(), [NOTED_KEY, '1N4448'])
    assert.deepEqual(await openQuestions(lot), [])
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
  })

  test('a republish with names the lot already has searches nothing, and the next publish is accepted', async (t) => {
    const lot = await researched(t)
    const first = await lot.merge(await lot.noted({}, [NOTED_KEY, '1N4448']), 'keep')
    const searches = await lot.searches()
    // Spelled another way, a name is still the same key; the lot's own part number is one it has.
    for (const names of [[NOTED_KEY, '1N4448'], ['1n4448'], ['1N4148W-7-F']]) {
      const again = await lot.noted({}, names)
      assert.strictEqual(again.ok, true, JSON.stringify(again))
      assert.deepEqual(await lot.applied(), [])
      assert.strictEqual(await lot.staleReason(String(again.id)), null)
      assert.strictEqual(await lot.gate('research'), 'allowed')
    }
    assert.strictEqual(await lot.searches(), searches)
    assert.deepEqual(await lot.notes(), [first])
  })

  test('a republished new name that finds another Part asks about it', async (t) => {
    const lot = await researched(t)
    await lot.merge(await lot.noted({}, ['1N4448']), 'keep')
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.lengthOf(await openQuestions(lot), 1)
  })

  const STALED_BEFORE_MERGE = [
    ['a quantity edit', { fields: ['identity', 'quantity'] }, (lot) => lot.setQuantity('480')],
    ['a count correction', { observation: true }, (lot) => lot.correct({ visible_count: 2 })],
  ] satisfies [string, Reliance, (lot: Lot) => Promise<unknown>][]

  for (const [what, rests, stale] of STALED_BEFORE_MERGE) {
    test(`a note waiting to be merged when ${what} stales its output still gives its key`, async (t) => {
      const lot = await researched(t)
      const waiting = await lot.noted(rests)
      await stale(lot)
      const noted = String(waiting.id)
      assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
      await lot.merge(waiting, 'keep')
      await goesOn(lot, noted)
    })
  }

  // A noted output can cite the observation itself, or rest on one of Research's that does.
  for (const through of ['its own source', 'an earlier output'] as const) {
    test(`a count correction stales a noted research/1 citing the observation through ${through}, and the lot goes on`, async (t) => {
      const lot = await researched(t)
      let rests: Reliance = { observation: true }
      if (through === 'an earlier output') {
        const earlier = await lot.research(rests)
        assert.strictEqual(earlier.ok, true, JSON.stringify(earlier))
        rests = { proposals: [String(earlier.id)] }
      }
      const noted = await lot.merge(await lot.noted(rests), 'keep')
      const before = (await lot.told(lot.job.job_id)).length
      await lot.correct({ visible_count: 12 })
      assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
      assert.deepEqual(await lot.toldOf(noted), ['stale'])
      assert.deepEqual((await lot.told(lot.job.job_id)).slice(before), [COUNT_TO_RESEARCH])
      assert.strictEqual(await lot.staleReason(lot.amendment), null)
      await goesOn(lot, noted)
    })
  }

  test('a count correction leaves a noted research/1 that only names the quantity, and so do facts that repeat it', async (t) => {
    const lot = await researched(t)
    await lot.publishFacts('12')
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    await lot.correct({ visible_count: 12 })
    await lot.publishFacts('12')
    assert.strictEqual(await lot.staleReason(noted), null)
    assert.deepEqual(await lot.toldOf(noted), [])
    await goesOn(lot, noted)
  })

  test('a count correction leaves an amendment citing the observation, before and after its merge, and a reading doesn’t', async (t) => {
    const lot = await identifying(t)
    const stored = await lot.amend({ observation: true })
    // Before the writer merges it: the count supersedes nothing.
    await lot.correct({ visible_count: 11 })
    const amendment = await lot.merge(stored, 'clear')
    await lot.acknowledge()
    const before = await lot.told(lot.job.job_id)
    const toLead = (await lot.told(lot.batch.leadJob)).length
    await lot.correct({ visible_count: 12 })
    assert.strictEqual(await lot.staleReason(amendment), null)
    assert.strictEqual(await lot.identityCurrent(), true)
    assert.strictEqual(await lot.gate('images'), 'allowed')
    // Only the lead is told: nothing of Research's went stale.
    assert.deepEqual(await lot.told(lot.job.job_id), before)
    assert.deepEqual((await lot.told(lot.batch.leadJob)).slice(toLead), [COUNT_TO_LEAD])

    await lot.correct({ readings: { markings: ['TK-9999'] } })
    assert.strictEqual(await lot.staleReason(amendment), 'operator_correction')
    assert.strictEqual(await lot.gate('images'), 'held')
  })

  test('nothing a lot’s quantity can stale is a source of its amendment', async (t) => {
    const lot = await researched(t)
    await lot.publishFacts('500')
    const facts = await transaction(lot.fixture.db.pool, (client) =>
      currentLotFacts(client, lot.batchId, lot.lotId),
    )
    const onFacts = await lot.amend({ proposals: [facts!] })
    assert.strictEqual(onFacts.error, 'validation_failed', JSON.stringify(onFacts))
    assert.deepEqual(
      onFacts.issues?.map(({ rule }) => rule),
      ['facts_cited'],
    )
    const own = await lot.research({ fields: QUANTITY })
    assert.strictEqual(own.ok, true, JSON.stringify(own))
    const onResearch = await lot.amend({ proposals: [String(own.id)] })
    assert.strictEqual(onResearch.error, 'validation_failed', JSON.stringify(onResearch))
  })

  test('Examine’s identity published again as it was changes nothing, and Match still drops a stale amendment', async (t) => {
    const lot = await researched(t)
    const again = async () => {
      const [identity] = (await lot.batch.identities(lot.lotId)).slice(-1)
      const stored = await lot.fixture.db.pool.query<{ value: object }>(
        "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
        [identity.id],
      )
      const lead = await running(lot.fixture, lot.batch.leadAttempt)
      const published = await result(lot.session.propose(lead, { proposal: stored.rows[0].value }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return { unchanged: published.unchanged, same: published.id === identity.id }
    }
    assert.deepEqual(await again(), { unchanged: true, same: true })
    assert.strictEqual(await lot.gate('images'), 'allowed')

    await staleAmendments(lot)
    assert.strictEqual(await lot.gate('images'), 'held')
    assert.deepEqual(await again(), { unchanged: true, same: true })
    await lot.settle()
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')
    for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
      assert.lengthOf(await toldDropped(lot, lineage), 1)
    }
  })

  test('Check again releases a lot whose amendment left it while another’s question was open and InvenTree was away', async (t) => {
    const lot = await researched(t)
    const other = await lot.amend({ fields: ['identity'] }, { mpn: 'BC547B' })
    assert.strictEqual(other.ok, true, JSON.stringify(other))
    assert.deepEqual(await lot.applied(), ['question'])
    const checks = () =>
      lot.fixture.http(`/batches/${lot.batchId}/match/checks`, { lot_ids: [lot.lotId] })
    assert.strictEqual((await checks()).status, 409)

    await staleAmendments(lot)
    assert.deepEqual(await lot.settleOffline(), ['unavailable'])
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')
    assert.lengthOf(await openQuestions(lot), 1)

    const checked = await checks()
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await lot.settle()
    assert.deepEqual(await openQuestions(lot), [])
    assert.strictEqual(await lot.gate('research'), 'allowed')
  })

  test('a question whose own amendment went stale is replaced by the next sweep, once', async (t) => {
    const lot = await conflicting(t)
    const { conflict, ...asked } = lot
    const searches = await lot.searches()
    await staleAmendments(lot)
    const refused = await answerNewPart(asked)
    assert.deepEqual([refused.status, refused.value.code], [409, 'match_waiting'])

    assert.deepEqual(await lot.settle(), ['clear'])
    assert.strictEqual(await lot.searches(), searches + 1n)
    assert.deepEqual(await openQuestions(asked), [])
    assert.deepEqual(await lot.settle(), [])
    assert.strictEqual(await lot.gate('research'), 'allowed')
    // Its finding left with the question, so Research hears of it and can give it again.
    const told = await toldDropped(lot, lot.job.job_id)
    assert.deepEqual(
      told.map(({ key }) => key.split(':').at(-1)),
      [conflict],
    )
    const brief = await droppedInBrief(asked, 'research')
    assert.deepEqual(
      brief.map((entry) => [entry.proposal_id, entry.proposal?.mpn]),
      [[conflict, 'BC547B']],
    )
  })

  test('a question whose own amendment went stale while InvenTree is away is searched once, then by Check again', async (t) => {
    const lot = await conflicting(t)
    await staleAmendments(lot)
    assert.deepEqual(await lot.settleOffline(), ['unavailable'])
    const searches = await lot.searches()
    assert.deepEqual(await lot.settleOffline(), [])
    assert.strictEqual(await lot.searches(), searches)
    await checkAgain(lot, 'clear')
    assert.deepEqual(await openQuestions(lot), [])
  })

  for (const when of ['before', 'after'] as const) {
    test(`a conflict asked again by Decide again goes with its amendment, stale ${when} it is asked`, async (t) => {
      const lot = await conflicting(t)
      const first = await answerNewPart(lot)
      assert.strictEqual(first.status, 200, JSON.stringify(first.value))
      if (when === 'before') {
        await staleAmendments(lot)
      }
      const reopened = await lot.fixture.http(
        `/batches/${lot.batchId}/match/lots/${lot.lotId}/question`,
        {},
      )
      assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
      if (when === 'after') {
        await staleAmendments(lot)
      }
      const refused = await answerNewPart(lot)
      assert.deepEqual([refused.status, refused.value.code], [409, 'match_waiting'])
      if (when === 'before') {
        await checkAgain(lot, 'clear')
      } else {
        assert.deepEqual(await lot.settle(), ['clear'])
      }
      assert.deepEqual(await openQuestions(lot), [])
      for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
        const told = (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1))
        assert.deepEqual(told, [lot.conflict])
      }
    })
  }

  test('a stale amendment whose MPN the lot’s draft confirmed leaves that MPN the operator’s, and is told', async (t) => {
    const lot = await researched(t)
    const { batch, batchId, fixture, lotId } = lot
    const maker = randomUUID()
    await observeMaker(batch, maker, '7', 'Diodes')
    const { category, company } = await catalogue(batch)
    const spec = {
      ...{ name: 'Diode', category, parameters: [], supplier: null, tags: [] },
      manufacturer: { company: { ...company, observation_id: maker, pk: '7' }, mpn: '1N4148W-7-F' },
    }
    await edit(fixture, batchId, { kind: 'start_part', label: 'Diode', lot_ids: [lotId], spec })
    await lot.settle()
    const before = decodeIdentity(await lot.row())
    assert.deepInclude(before, { kind: 'examine', amendments: [lot.amendment] })

    await staleAmendments(lot)
    assert.deepEqual(await lot.sweep(), [lotId])
    await lot.settle()
    assert.deepEqual(decodeIdentity(await lot.row()), { kind: 'operator', revision: '1' })
    assert.deepEqual(await lot.searchedKeys(), ['1N4148W-7-F'])
    for (const lineage of [lot.job.job_id, batch.leadJob]) {
      const told = (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1))
      assert.deepEqual(told, [lot.amendment])
    }
    // Check again and the sweep leave it so.
    assert.deepEqual(await lot.sweep(), [])
    await checkAgain(lot, 'keep')
    assert.deepEqual(decodeIdentity(await lot.row()), { kind: 'operator', revision: '1' })
  })

  test('an amendment that goes stale while its question’s lot is searched is told once the question goes', async (t) => {
    const lot = await researched(t)
    const other = await lot.amend({}, { mpn: 'BC547B' })
    assert.strictEqual(other.ok, true, JSON.stringify(other))
    assert.deepEqual(await lot.applied(), ['question'])
    // The first goes stale alone, and the search that leaves it out is running when both are.
    await lot.fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'answer_received')",
      [lot.amendment],
    )
    assert.deepEqual(await lot.sweep(), [lot.lotId])
    await lot.settleRequested(() => staleAmendments(lot))
    assert.deepEqual(await openQuestions(lot), [])
    for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
      const told = (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1))
      assert.sameMembers(told, [lot.amendment, other.id])
    }
  })

  test('a question whose identity was replaced while InvenTree was away goes with nobody told of a drop', async (t) => {
    const lot = await conflicting(t)
    await staleAmendments(lot)
    await lot.publishIdentity()
    assert.deepEqual(await lot.settleOffline(), ['unavailable'])
    await checkAgain(lot, 'identify')
    assert.deepEqual(await openQuestions(lot), [])
    assert.deepEqual(await toldDropped(lot, lot.job.job_id), [])
  })

  test('Check again searches while a merged amendment is stale beside another’s question', async (t) => {
    const lot = await researched(t)
    const other = await lot.amend({ fields: ['identity'] }, { mpn: 'BC547B' })
    assert.strictEqual(other.ok, true, JSON.stringify(other))
    assert.deepEqual(await lot.applied(), ['question'])
    await staleAmendments(lot)
    const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
      lot_ids: [lot.lotId],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')
    await lot.settle()
    assert.deepEqual(await openQuestions(lot), [])
  })

  test('a stale amendment that had added nothing leaves at the same revision, by a new search', async (t) => {
    const lot = await researched(t)
    const second = await lot.merge(await lot.amend({ fields: ['identity'] }), 'keep')
    await lot.acknowledge()
    const noted = await lot.merge(await lot.noted(), 'keep')
    const before = await lot.row()
    assert.deepEqual(decodeIdentity(before).amendments, [lot.amendment, second])
    await staleAmendments(lot)
    assert.strictEqual(await lot.gate('images'), 'held')
    await lot.settle()

    const after = await lot.row()
    assert.deepInclude(decodeIdentity(after), { amendments: [second], notes: [noted] })
    assert.strictEqual(after.identityRevision, before.identityRevision)
    assert.strictEqual(after.searchGeneration, before.searchGeneration + 1n)
    assert.strictEqual(await lot.gate('images'), 'allowed')
    for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
      const told = await toldDropped(lot, lineage)
      assert.deepEqual(
        told.map(({ key }) => key.split(':').at(-1)),
        [lot.amendment],
      )
    }
  })

  test('Research that finished stays finished when an amendment it began with leaves at the same revision', async (t) => {
    const lot = await researchedTwice(t)
    const finished = await lot.now()
    assert.includeMembers(finished.pins, [lot.amendment, lot.steady])
    const output = await lot.finish()
    await checkAgain(lot, 'keep')

    const before = await lot.row()
    await staleAmendments(lot)
    await lot.settle()

    assert.strictEqual((await lot.row()).identityRevision, before.identityRevision)
    assert.strictEqual((await lot.now()).attempt, finished.attempt)
    assert.isNull(await lot.staleReason(String(output.id)))
    // The session that began with it can still take a turn, and publish.
    assert.strictEqual((await lot.finish()).ok, true)
  })

  describe('finished Research whose group then failed', () => {
    test('stays finished while the amendments it began with are current', async (t) => {
      const lot = await researchedTwice(t)
      const { attempt } = await lot.now()
      await lot.finish()
      await lot.fail()
      assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })
    })

    for (const first of ['the drop', 'the recovery'] as const) {
      test(`stays finished when an amendment it began with leaves and ${first} comes first`, async (t) => {
        const lot = await researchedTwice(t)
        const { attempt } = await lot.now()
        await lot.finish()
        await lot.fail()
        if (first === 'the recovery') {
          assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })
        }
        await staleAmendments(lot)
        await lot.settle()

        assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })
        await checkAgain(lot, 'keep')
        assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })
      })
    }

    for (const next of ['its Part is chosen', 'Examine names it again'] as const) {
      test(`is given a later drop, with what it said, in its first prompt when it next starts, once ${next}`, async (t) => {
        // The session that gave both amendments, so its finished work isn't pinned to either.
        const lot = await researchedTwice(t, { restarted: false })
        const { fixture } = lot
        const { job_id: researchJob } = lot.job
        const { attempt } = await lot.now()
        await lot.finish()
        await lot.fail()
        assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })

        await staleAmendments(lot)
        await lot.settle()
        // No session has the lot now, so nothing starts to read the notice.
        assert.lengthOf(await toldDropped(lot, researchJob), 1)
        await wake(fixture)
        assert.deepInclude(await lot.recover(), { attempt, state: 'ready' })

        if (next === 'its Part is chosen') {
          await lot.fake.seedMatch(FOUND_BY_OWN_KEY)
          await checkAgain(lot, 'question')
          assert.strictEqual((await answer(lot, 'fill_gaps_1')).status, 200)
        } else {
          await lot.publishIdentity('1N4148WS')
          assert.deepEqual(await lot.settle(), ['clear'])
        }
        const started = (await lot.recover()).attempt!
        assert.notStrictEqual(started, attempt)

        // The first prompt comes before any tool call, so before it can publish.
        const prompts: string[] = []
        const delivered: string[] = []
        const { profile_id: profile } = (await lotInputOf(fixture, started)).manifest
        const driver: SessionDriver = async (turn) => {
          prompts.push(turn.text)
          for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
            delivered.push(item.text)
          }
        }
        const deps = { ...lot.batch.deps, drivers: { [profile]: driver } }
        await runSessionTurn(deps, started, new AbortController().signal)
        const opening = JSON.parse(prompts[0]) as {
          pending_inbox: number
          brief: { lots: { entries: BriefEntryDto[] }[] }
        }
        assert.isAbove(opening.pending_inbox, 0)
        assert.include(delivered.join(), "Research's amendment to this lot's identity")
        const dropped = opening.brief.lots[0].entries.filter(
          (entry) => entry.kind === 'dropped_amendment',
        )
        assert.deepEqual(
          dropped.map(({ proposal_id, proposal }) => [proposal_id, proposal?.mpn]),
          [[lot.amendment, '1N4148W-7-F']],
        )

        assert.lengthOf(await droppedInBrief(lot, 'lead'), 1)

        // So is a session that starts after this one read the notice.
        await lot.readInbox()
        assert.strictEqual(await replace(fixture, lot.batchId, researchJob, started), 'accepted')
        const later = (await lot.recover()).attempt!
        assert.notStrictEqual(later, started)
        const { manifest } = await lotInputOf(fixture, later)
        const listed = manifest.brief.pages.flatMap((page) => page.entries ?? [])
        assert.deepEqual(
          listed.flatMap((entry) =>
            entry.kind === 'dropped_amendment' ? [entry.proposal_id] : [],
          ),
          [lot.amendment],
        )
      })
    }
  })

  for (const [restarted, dropping] of [
    [true, false],
    [true, true],
    [false, false],
  ]) {
    const session = restarted ? 'began with it' : 'gave it'
    const when = dropping
      ? 'the search dropping an amendment runs'
      : 'an amendment waits to be dropped'
    test(`Examine naming a lot the operator corrected while ${when} keeps the output of the session that ${session}, and tells both sessions, which go on`, async (t) => {
      const lot = await researchedTwice(t, { restarted, corrected: true })
      const output = await lot.finish()
      assert.strictEqual(output.ok, true, JSON.stringify(output))
      const { attempt } = await lot.now()

      await staleAmendments(lot)
      if (dropping) {
        await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, { lot_ids: [lot.lotId] })
        assert.deepEqual(decodeIdentity(await lot.row()).amendments, [lot.steady])
      }
      await lot.publishIdentity('LM358')
      await lot.settle()
      const next = await lot.recover()

      const identity = decodeIdentity(await lot.row())
      assert.deepEqual([identity.kind, identity.amendments], ['operator', [lot.steady]])
      assert.isNull(await lot.staleReason(String(output.id)))
      assert.isNull(await lot.staleReason(lot.steady))
      for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
        assert.deepEqual(
          (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1)),
          [lot.amendment],
        )
      }
      assert.strictEqual(next.attempt, attempt)
    })
  }

  test('a replacement waiting to be merged still is when the amendment dropped before it had added nothing', async (t) => {
    const lot = await researched(t)
    const second = await lot.merge(await lot.amend({ fields: ['identity'] }), 'keep')
    await lot.acknowledge()
    const waiting = await lot.amend({ fields: ['identity'] })
    assert.strictEqual(waiting.ok, true, JSON.stringify(waiting))
    await staleAmendments(lot)
    await lot.settle()

    await lot.merge(waiting, 'keep')
    assert.sameMembers(decodeIdentity(await lot.row()).amendments ?? [], [
      second,
      String(waiting.id),
    ])
  })

  for (const restarted of [true, false]) {
    const session = restarted ? 'a session that began with both' : 'the session that gave both'
    test(`an amendment superseded before the drop is told to ${session} and had finished, and is applied once published again`, async (t) => {
      const lot = await researchedTwice(t, { restarted })
      const { leadJob } = lot.batch
      const { job_id: researchJob } = lot.job
      // What it finished counts, with a third amendment from a later turn waiting.
      const output = await lot.finish()
      assert.strictEqual(output.ok, true, JSON.stringify(output))
      const waiting = await lot.amendAgain(['identity'])
      assert.strictEqual(waiting.ok, true, JSON.stringify(waiting))
      await lot.endTurn()
      const { attempt } = await lot.now()
      const finished = await transaction(lot.fixture.db.pool, (client) =>
        finishedIn(client, attempt!, lot.lotId),
      )
      assert.strictEqual(finished, true)

      await staleAmendments(lot)
      assert.deepEqual(await lot.applied(), ['superseded'])
      await lot.settle()

      // The first is dropped all the same, and both sessions are told.
      assert.deepEqual(decodeIdentity(await lot.row()).amendments, [lot.steady])
      for (const lineage of [researchJob, leadJob]) {
        assert.deepEqual(
          (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1)),
          [lot.amendment],
        )
      }

      // Research gets a turn, whose inbox says the third wasn't applied.
      const next = await lot.recover()
      assert.strictEqual(next.attempt, attempt)
      await wake(lot.fixture)
      const inbox = () =>
        transaction(lot.fixture.db.pool, (client) =>
          wakingSessionInbox(client, researchJob, next.attempt!),
        )
      assert.isAbove(await inbox(), 0)
      const said = (await lot.told(researchJob)).map(({ reason }) => reason)
      assert.lengthOf(
        said.filter((reason) => reason.includes("could be applied, so it wasn't")),
        1,
      )
      const turn = await runSessionTurn(lot.batch.deps, next.attempt!, new AbortController().signal)
      assert.notInclude(['cancelled', 'queued'], turn)
      assert.strictEqual(await inbox(), 0)

      const again = await lot.amendAgain(['identity'])
      await lot.merge(again, 'keep')
      assert.sameMembers(decodeIdentity(await lot.row()).amendments ?? [], [
        lot.steady,
        String(again.id),
      ])
    })
  }

  test('a stale amendment leaves the identity, its sessions are told once, and Research can give another', async (t) => {
    const lot = await researched(t)
    const { leadJob, leadAttempt } = lot.batch
    const wakingLead = () =>
      transaction(lot.fixture.db.pool, (client) => wakingSessionInbox(client, leadJob, leadAttempt))
    const before = decodeIdentity(await lot.row())
    const waking = await wakingLead()
    const packing = syntheticQuestion(lot.lotId)
    const question = await result(
      lot.session.ask(lot.researcher, {
        ...packing,
        fields: ['research'],
        steps: packing.steps.filter((step) => step.id === 'packing'),
      }),
    )
    assert.strictEqual(question.ok, true, JSON.stringify(question))
    const { fixture, batchId } = lot
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: lot.job.attempt_id,
      input_sha256: lot.digest,
      steps: [{ step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await lot.staleReason(lot.amendment), 'answer_received')
    // Held until Match has searched again without it.
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['held', 'held'])
    await lot.settle()

    const now = await lot.row()
    const { amendments: _dropped, ...base } = before
    assert.deepEqual(decodeIdentity(now), base)
    assert.strictEqual(await lot.identityCurrent(), true)
    // Research identifies the lot again, as before the amendment.
    assert.strictEqual(await lot.gate('research'), 'allowed')

    for (const lineage of [lot.job.job_id, leadJob]) {
      const [told, ...more] = await toldDropped(lot, lineage)
      assert.deepEqual(more, [])
      assert.include(told.payload.reason, 'the operator answered a question')
      assert.deepEqual(told.payload.changes, [
        {
          kind: 'identity',
          lot_id: lot.lotId,
          from: (now.identityRevision - 1n).toString(),
          to: now.identityRevision.toString(),
          fields: ['mpn', 'manufacturer'],
        },
        {
          kind: 'proposal',
          proposal_id: lot.amendment,
          proposal_kind: 'research-identity/1',
          state: 'stale',
          reason: 'answer_received',
        },
      ])
    }
    // The lead hears of it in its next turn, which this doesn't start.
    assert.strictEqual(await wakingLead(), waking)

    // The lead was told of it too, but it is only about this lot.
    const toldOf = (lotId: string) =>
      transaction(fixture.db.pool, (client) =>
        toldStale(client, batchId, [lotId], ['dropped_amendment', 'context:dropped_amendment']),
      )
    assert.deepEqual([...(await toldOf(lot.lotId))], [[lot.amendment, 'answer_received']])
    assert.deepEqual([...(await toldOf(randomUUID()))], [])

    // What it said is in both briefs, and nothing may rest on it.
    for (const by of ['research', 'lead'] as const) {
      const [entry, ...others] = await droppedInBrief(lot, by)
      assert.deepEqual(others, [])
      assert.deepInclude(entry, {
        use: 'context_only',
        lot_id: lot.lotId,
        proposal_id: lot.amendment,
        stale_reason: 'answer_received',
        fields: ['mpn', 'manufacturer'],
      })
      assert.strictEqual(entry.proposal?.mpn, '1N4148W-7-F')
    }
    await lot.acknowledge()
    const citing = await lot.amend({ proposals: [lot.amendment] })
    assert.strictEqual(citing.error, 'stale', JSON.stringify(citing))

    const next = await lot.merge(await lot.amend(), 'clear')
    assert.deepEqual(decodeIdentity(await lot.row()).amendments, [next])
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
    await checkAgain(lot, 'keep')
    assert.lengthOf(await toldDropped(lot, leadJob), 1)
  })

  test('Check again drops a stale amendment itself', async (t) => {
    const lot = await researched(t)
    await staleAmendments(lot)
    const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
      lot_ids: [lot.lotId],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')
    assert.lengthOf(await toldDropped(lot, lot.job.job_id), 1)
  })

  test('with Examine’s identity stale too, the sessions are told and nothing is searched until it is published again', async (t) => {
    const lot = await researched(t)
    const searches = await lot.searches()
    await grantMedia(lot.fixture.db.pool, lot.fixture.api.name, 'api')
    const media = await lot.fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN capture_evidence_observation o ON o.batch_id=b.batch_id
       JOIN capture_lot_evidence_observation m ON m.evidence_observation_id=o.id
       JOIN media_version v ON v.id=o.evidence_version_id
       WHERE b.batch_id=$1 AND m.lot_id=$2 LIMIT 1`,
      [lot.batchId, lot.lotId],
    )
    await confirmedEdit(lot.fixture.api.pool, lot.fixture.config, lot.batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    await lot.settle()
    assert.strictEqual(await lot.searches(), searches)
    assert.strictEqual(await lot.gate('images'), 'held')
    const [told, ...more] = await toldDropped(lot, lot.batch.leadJob)
    assert.deepEqual(more, [])
    assert.include(told.payload.reason, 'evidence it relied on was deleted')
    // Neither the item nor the brief gives what came from the deleted photo.
    assert.notInclude(JSON.stringify(told.payload), '1N4148')
    const [entry] = await droppedInBrief(lot, 'lead')
    assert.deepInclude(entry, {
      proposal_id: lot.amendment,
      stale_reason: 'evidence_removed',
      fields: ['mpn', 'manufacturer'],
      proposal: null,
      withheld: 'evidence_deleted',
    })
  })

  test('an amendment resting on a replaced note is dropped though nothing marked it stale', async (t) => {
    const lot = await researched(t)
    const searches = await lot.searches()
    // As `media/edit.service.ts` keeps an edited photo note: a later revision beside the first.
    await lot.fixture.db.pool.query(
      `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
       SELECT $2,batch_id,evidence_id,revision+1,'Reel of 1N4148 diodes, reread.',actor_id
       FROM media_evidence_note WHERE batch_id=$1`,
      [lot.batchId, randomUUID()],
    )
    await lot.settle()
    assert.strictEqual(await lot.staleReason(lot.amendment), null)
    const [told, ...more] = await toldDropped(lot, lot.batch.leadJob)
    assert.deepEqual(more, [])
    assert.include(told.payload.reason, 'something it relied on was replaced')
    const [entry] = await droppedInBrief(lot, 'lead')
    assert.strictEqual(entry.stale_reason, 'source_superseded')
    // Examine's identity cites the note too, so the lot waits for its next one, with no search.
    assert.strictEqual(await lot.searches(), searches)
    assert.strictEqual(await lot.gate('images'), 'held')
  })

  test('an amendment stale for evidence that is there is given, and not told as deleted', async (t) => {
    const lot = await researched(t)
    // As when a document only the amendment cites is deleted and then restored.
    await lot.fixture.db.pool.query(
      `INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'evidence_removed')`,
      [lot.amendment],
    )
    await lot.settle()
    const [told] = await toldDropped(lot, lot.job.job_id)
    assert.include(told.payload.reason, 'or an observation it relied on left the lot')
    const [entry] = await droppedInBrief(lot, 'research')
    assert.strictEqual(entry.stale_reason, 'evidence_removed')
    assert.strictEqual(entry.proposal?.mpn, '1N4148W-7-F')
  })

  test('an amendment on a set of observations is on a past one once the set changes', async (t) => {
    const lot = await identifying(t)
    const amendment = await lot.merge(await lot.amend({ set: true }), 'clear')
    const past = async () => {
      const found = await transaction(lot.fixture.db.pool, (client) =>
        selectProposalsOnPastSets(client, [amendment]),
      )
      return found.rows.map((row) => row.id)
    }
    assert.deepEqual(await past(), [])
    await lot.fixture.db.pool.query(
      'UPDATE capture_lot SET observation_set_version=observation_set_version+1 WHERE id=$1',
      [lot.lotId],
    )
    assert.deepEqual(await past(), [amendment])
  })

  test('evidence deleted after the drop takes what the amendment said out of the brief', async (t) => {
    const lot = await researched(t)
    await staleAmendments(lot)
    await lot.settle()
    assert.isNotNull((await droppedInBrief(lot, 'lead'))[0].proposal)
    await grantMedia(lot.fixture.db.pool, lot.fixture.api.name, 'api')
    const media = await lot.fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.kind='original'`,
      [lot.batchId],
    )
    await confirmedEdit(lot.fixture.api.pool, lot.fixture.config, lot.batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: media.rows.map((row) => row.evidence_id) },
    })
    const [entry] = await droppedInBrief(lot, 'lead')
    assert.deepInclude(entry, {
      stale_reason: 'answer_received',
      proposal: null,
      withheld: 'evidence_deleted',
    })
    assert.notInclude(JSON.stringify(entry), '1N4148')
  })

  test('an amendment that goes stale during a search leaves after it settles, and a replacement waiting to be merged is superseded', async (t) => {
    const lot = await researched(t)
    await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, { lot_ids: [lot.lotId] })
    await staleAmendments(lot)
    await lot.settle()
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')

    await lot.acknowledge()
    await lot.merge(await lot.amend(), 'clear')
    await lot.acknowledge()
    const waiting = await lot.amend({ fields: ['identity'] })
    assert.strictEqual(waiting.ok, true, JSON.stringify(waiting))
    await staleAmendments(lot)
    await lot.settle()
    assert.deepEqual(await lot.applied(), ['superseded'])
    assert.notProperty(decodeIdentity(await lot.row()), 'amendments')
    assert.lengthOf(await toldDropped(lot, lot.job.job_id), 2)
    // Told so, Research publishes it again.
    await lot.settle()
    await lot.acknowledge()
    await lot.merge(await lot.amend(), 'clear')
    assert.strictEqual(await lot.gate('images'), 'allowed')
  })

  // Random orders of what changes an identity, with events landing while a search or an amendment
  // is waiting. Once all has settled no stale amendment is left, no current one was lost, and each
  // one dropped was told to both sessions once.
  test(
    'in any order of events, only stale amendments leave an identity, each told once',
    SEQUENCE_TIME,
    async (t) => {
      const event = fc.oneof(
        { arbitrary: fc.constant('amend' as const), weight: 2 },
        { arbitrary: fc.constant('steady' as const), weight: 1 },
        { arbitrary: fc.constant('stale' as const), weight: 3 },
        { arbitrary: fc.constant('apply' as const), weight: 2 },
        { arbitrary: fc.constant('settle' as const), weight: 2 },
        { arbitrary: fc.constant('check' as const), weight: 1 },
        { arbitrary: fc.constant('note' as const), weight: 1 },
      )
      await check(
        'intake/stale-amendments',
        'one lot',
        [fc.array(event, { minLength: 6, maxLength: 14 })],
        (events) =>
          cleanupScope(async (step) => {
            // Drops its database before the next case, so a deep run holds one at a time.
            const lot = await researched(step)
            const { pool } = lot.fixture.db
            const read = async () => {
              const identity = decodeIdentity(await lot.row())
              return { base: identity.kind === 'examine' ? identity.proposal_id : '', identity }
            }
            const merged = async () =>
              (
                await pool.query<{ id: string; stale: boolean }>(
                  `SELECT w.proposal_id AS id, EXISTS (SELECT 1 FROM processing_proposal_stale s
                   WHERE s.proposal_id=w.proposal_id) AS stale
                 FROM processing_identity_work w
                 JOIN processing_identity_work_settlement s ON s.proposal_id=w.proposal_id
                 WHERE w.kind='amendment' AND s.outcome='merged' ORDER BY w.proposal_id`,
                )
              ).rows
            /** Those staled while they were in the identity, which its sessions must be told of. */
            const due = new Set<string>()
            const settled = async () => {
              for (let pass = 0; pass < 3; pass += 1) {
                await lot.applied()
                await lot.settle()
              }
              const { identity } = await read()
              const held = identity.amendments ?? []
              const all = await merged()
              for (const { id, stale } of all) {
                assert.isFalse(stale && held.includes(id), `stale ${id} is still in the identity`)
              }
              for (const id of due) {
                for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
                  const told = (await toldDropped(lot, lineage)).filter(({ key }) =>
                    key.endsWith(id),
                  )
                  assert.lengthOf(told, 1, `${id} told ${told.length} times`)
                }
              }
              const lead = await toldDropped(lot, lot.batch.leadJob)
              assert.deepEqual(
                lead.map(({ key }) => key.split(':').at(-1)).sort(),
                [...due].sort(),
                'told of an amendment that did not go stale',
              )
              assert.strictEqual(await lot.identityCurrent(), true)
              assert.strictEqual(await lot.gate('research'), 'allowed')
            }
            const steps = {
              // Refused while another is waiting, or before Research reads what changed.
              amend: async () => {
                await lot.acknowledge()
                await lot.amend()
              },
              // One no answer about Research's work can stale.
              steady: async () => {
                await lot.acknowledge()
                await lot.amend({ fields: ['identity'] })
              },
              note: async () => {
                await lot.acknowledge()
                await lot.noted()
              },
              stale: async () => {
                const held = (await read()).identity.amendments ?? []
                const current = async () =>
                  (await merged()).filter((row) => !row.stale && held.includes(row.id))
                const before = await current()
                await staleAmendments(lot)
                const after = new Set((await current()).map((row) => row.id))
                for (const { id } of before.filter((row) => !after.has(row.id))) {
                  due.add(id)
                }
              },
              apply: () => lot.applied(),
              settle: () => lot.settle(),
              check: () =>
                lot.fixture.http(`/batches/${lot.batchId}/match/checks`, { lot_ids: [lot.lotId] }),
            }
            for (const name of events) {
              const before = await read()
              const kept = (await merged()).filter(
                (row) => !row.stale && before.identity.amendments?.includes(row.id),
              )
              await steps[name]()
              const after = await read()
              if (after.base === before.base && name !== 'stale') {
                for (const { id } of kept) {
                  assert.include(
                    after.identity.amendments ?? [],
                    id,
                    `${name} lost a current amendment`,
                  )
                }
              }
            }
            await settled()
            // Examine's next identity starts without amendments, and nobody is told of them again.
            await lot.publishIdentity()
            await settled()
            assert.notProperty((await read()).identity, 'amendments')
          }, t),
      )
    },
  )

  // Random orders of amendments that agree or conflict, going stale before, during and after
  // searches, with InvenTree away at times. Whenever Match is asked, an answer is taken only while
  // nothing behind the question is stale. Once it has drained, the lot has an answerable question,
  // needs Check again because InvenTree was away, or waits for nothing.
  test(
    'in any order of events, a lot is never left with a question it can’t answer',
    SEQUENCE_TIME,
    async (t) => {
      const event = fc.oneof(
        // A question on its own is one half of the rule, so most orders reach one.
        { arbitrary: fc.constantFrom('ask' as const, 'stale' as const), weight: 7 },
        {
          arbitrary: fc.constantFrom('away' as const, 'answer' as const, 'check' as const),
          weight: 4,
        },
        {
          arbitrary: fc.constantFrom(
            ...(['amend', 'conflict', 'steadyConflict', 'note', 'apply'] as const),
            ...(['sweep', 'settle', 'staleDuring', 'decide', 'vague'] as const),
          ),
          weight: 5,
        },
      )
      await check(
        'intake/answerable-questions',
        'one lot',
        // Orders chance seldom gives, then rounds of any: each round ends with Match left to finish
        // what it can by itself.
        [
          fc.constantFrom(
            ['ask', 'stale'] as const,
            ['ask', 'stale', 'away'] as const,
            ['ask', 'answer', 'decide', 'stale'] as const,
            ['amend', 'apply', 'settle', 'steadyConflict', 'apply', 'stale', 'check'] as const,
          ),
          fc.array(fc.array(event, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 3 }),
          fc.constantFrom('' as const, 'named' as const, 'moved' as const),
        ],
        (first, rounds, ending) =>
          cleanupScope(async (step) => {
            // The first stale mark leaves this amendment, so a question can be all that is stale.
            const lot = await steadied(step)
            const { pool } = lot.fixture.db
            const draft = await otherDraft(lot)
            /** Research reads what changed, in whichever session it has now. */
            const caughtUp = async () => {
              await lot.followResearch()
              await lot.acknowledge()
            }
            /** What Research said in each amendment, as its question shows the operator. */
            const said = new Map<string, string>()
            const amend = async (rests: Reliance = {}, values: object = {}) => {
              const summary = `What Research found, reading ${said.size + 1}.`
              await caughtUp()
              const stored = await lot.amend(rests, { summary, ...values })
              if (stored.ok) {
                said.set(String(stored.id), summary)
              }
            }
            /** The amendments the open question tells the operator about. */
            const asking = async () => {
              const [question] = await openQuestions(lot)
              const shown = question?.notes.map(({ text }) => text) ?? []
              return [...said].flatMap(([id, summary]) => (shown.includes(summary) ? [id] : []))
            }
            /** The stale amendments merged into the lot's identity or behind its open question. */
            const staleNow = async () => {
              const merged = decodeIdentity(await lot.row()).amendments ?? []
              const { rows } = await pool.query<{ id: string }>(
                `SELECT proposal_id AS id FROM processing_proposal_stale
                 WHERE proposal_id=ANY($1::uuid[])`,
                [[...merged, ...(await asking())]],
              )
              return rows.map(({ id }) => id)
            }
            /** Those staled while they had a question open, which the lot's sessions must hear of. */
            const due = new Set<string>()
            const staled = async () => {
              const behind = await asking()
              await staleAmendments(lot)
              const now = await staleNow()
              for (const id of behind.filter((item) => now.includes(item))) {
                due.add(id)
              }
            }
            const pending = async () => {
              const { searchGeneration, settledGeneration } = await lot.row()
              return searchGeneration !== settledGeneration
            }
            /** Answers the open question, and checks it was taken exactly when it should be. */
            const answered = async () => {
              const [asked] = await openQuestions(lot)
              if (!asked) {
                return
              }
              const waits =
                (await staleNow()).length > 0 ||
                (await pending()) ||
                !(await lot.identityCurrent()) ||
                (await lot.row()).state !== 'question'
              const { status, value } = await answerNewPart(lot)
              assert.strictEqual(status, waits ? 409 : 200, JSON.stringify(value))
              return status
            }
            const checked = () =>
              matchCommand(lot.fixture, lot.batchId, 'checks', { lot_ids: [lot.lotId] })
            const conflict = async () => {
              await amend({}, { mpn: 'BC547B' })
            }
            const steps = {
              // Refused while another is waiting, or before Research reads what changed.
              amend: async () => {
                await amend()
              },
              conflict,
              ask: async () => {
                await conflict()
                await lot.applied()
              },
              // One no answer about Research's work can stale.
              steadyConflict: async () => {
                await amend({ fields: ['identity'] }, { mpn: 'BC547B' })
              },
              note: async () => {
                await caughtUp()
                await lot.noted()
              },
              // Read more, but still nothing to search with that it is sure of.
              vague: async () => {
                await amend({}, UNRESOLVED)
                await lot.applied()
              },
              stale: staled,
              apply: () => lot.applied(),
              settle: () => lot.settle(),
              sweep: () => lot.sweep(),
              staleDuring: async () => {
                // A note is searched for while a question is open, where Check again may be refused.
                await caughtUp()
                await lot.noted()
                await lot.applied()
                await checked()
                await lot.settleRequested(staled)
              },
              // The first settles a search already requested, and the second one of its own.
              away: async () => {
                await lot.settleOffline()
                await lot.settleOffline()
                assert.deepEqual(await lot.sweep(), [], 'searched again while InvenTree is away')
              },
              check: async () => {
                const stale = (await staleNow()).length > 0
                const { status, value } = await checked()
                if (stale) {
                  assert.strictEqual(status, 202, JSON.stringify(value))
                }
                if ((value as { code?: string }).code === 'match_waiting') {
                  assert.strictEqual(await answered(), 200, 'neither checked again nor answered')
                }
              },
              answer: answered,
              decide: () =>
                matchCommand(lot.fixture, lot.batchId, `lots/${lot.lotId}/question`, {}),
            }
            let moved = false
            const drained = async () => {
              for (let pass = 0; pass < 3; pass += 1) {
                await lot.applied()
                await lot.settle()
              }
              assert.deepEqual(await lot.applied(), [], 'identity work is still waiting')
              assert.deepEqual(await lot.sweep(), [], 'a settled lot was searched again')
              assert.isFalse(await pending())
              const { state } = await lot.row()
              if (state !== 'unavailable' && !moved) {
                assert.deepEqual(await staleNow(), [], 'waits on something stale')
              }
            }
            for (const events of [first, ...rounds]) {
              for (const name of events) {
                await steps[name]()
                // Refused, so asking changes nothing.
                if ((await staleNow()).length) {
                  await answered()
                }
              }
              await drained()
            }
            if (ending === 'moved') {
              // What Examine said no longer fits its lot, so Match waits for it to name the lot
              // again, and meanwhile the lot's sessions still hear of what went stale.
              await steps.ask()
              await staled()
              const to = { id: lot.lotId, part_subject_id: draft }
              await edit(lot.fixture, lot.batchId, { kind: 'lot', ...to })
              moved = true
              await answered()
              await drained()
            }
            // Research can't amend what Examine names next, so it comes last.
            if (ending) {
              // A question still open is about what Examine now replaces, so nobody is told.
              for (const id of await asking()) {
                due.delete(id)
              }
              await lot.publishIdentity()
              moved = false
            }
            await drained()
            if ((await lot.row()).state === 'unavailable') {
              const { status, value } = await checked()
              assert.strictEqual(status, 202, JSON.stringify(value))
              await drained()
            }
            assert.deepEqual(await staleNow(), [])
            await answered()
            await drained()
            assert.deepEqual(await openQuestions(lot), [])
            assert.strictEqual(await lot.gate('research'), 'allowed')
            for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
              const told = (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1))
              assert.strictEqual(new Set(told).size, told.length, 'told of one drop twice')
              assert.includeMembers(told, [...due], 'a question’s amendment left untold')
            }
          }, t),
      )
    },
  )

  // Random orders of an amendment dropped at a kept revision with Research finishing, failing and
  // being recovered. What it finished always counts, since the lot stays what it was, and it starts
  // again at most once for each failure.
  test(
    'in any order of drops, failures and reruns, Research keeps what it finished and can go on',
    SEQUENCE_TIME,
    async (t) => {
      // Rounds of most events once each, so that work often finishes before a drop and then fails.
      const round = fc.shuffledSubarray(
        ['finish', 'stale', 'settle', 'fail', 'recover', 'amend', 'check', 'examine'] as const,
        { minLength: 5 },
      )
      await check(
        'intake/dropped-finished-work',
        'one lot',
        [fc.array(round, { minLength: 2, maxLength: 2 }), fc.boolean()],
        (rounds, corrected) =>
          cleanupScope(async (step) => {
            const lot = await researchedTwice(step, { corrected })
            const { pool } = lot.fixture.db
            const revision = (await lot.row()).identityRevision
            const attempts = async () =>
              (
                await pool.query<{ count: number }>(
                  'SELECT count(*)::int AS count FROM processing_attempt_lot WHERE job_id=$1',
                  [lot.job.job_id],
                )
              ).rows[0].count
            const started = await attempts()
            let failures = 0
            let examined = 0
            let output: string | undefined
            /** Whether the lot's session can take a turn: it hasn't failed or let the lot go. */
            const live = async () => {
              const held = await pool.query(
                `SELECT 1 FROM processing_job j
               JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
               WHERE j.id=$1 AND j.state<>'failed' AND m.state='active'`,
                [lot.job.job_id],
              )
              return held.rowCount === 1
            }
            const steps = {
              stale: () => staleAmendments(lot),
              settle: () => lot.settle(),
              fail: async () => {
                if (await live()) {
                  failures += 1
                  await lot.fail()
                }
              },
              recover: () => lot.recover(),
              // Refused while Match holds the lot, as a session's own publish is.
              finish: async () => {
                if ((await live()) && (await lot.gate('research')) === 'allowed') {
                  const stored = await lot.finish()
                  assert.strictEqual(stored.ok, true, JSON.stringify(stored))
                  output = String(stored.id)
                }
              },
              amend: async () => {
                if ((await live()) && (await lot.gate('research')) === 'allowed') {
                  await lot.amendAgain()
                  await lot.applied()
                }
              },
              check: () =>
                lot.fixture.http(`/batches/${lot.batchId}/match/checks`, { lot_ids: [lot.lotId] }),
              // Only the operator's word stands over another identity from Examine.
              examine: async () => {
                if (corrected) {
                  examined += 1
                  await lot.publishIdentity(`LM${examined}`)
                }
              },
            }
            const drain = async () => {
              for (let pass = 0; pass < 3; pass += 1) {
                await lot.applied()
                await lot.settle()
                await lot.recover()
              }
              return lot.now()
            }
            for (const name of rounds.flat()) {
              const before = await lot.now()
              await steps[name]()
              const after = await lot.now()
              if (before.state === 'ready') {
                assert.strictEqual(after.attempt, before.attempt, `${name} repeated finished work`)
              }
              assert.strictEqual((await lot.row()).identityRevision, revision)
            }
            const last = await drain()
            if (last.state !== 'failed') {
              assert.strictEqual(await lot.gate('research'), 'allowed', last.state)
            }
            assert.isAtMost((await attempts()) - started, failures)
            // Nothing here changes what these rest on.
            for (const id of [lot.steady, ...(output ? [output] : [])]) {
              assert.isNull(await lot.staleReason(id), 'current work was lost')
            }
            const dropped = (await lot.staleReason(lot.amendment)) === null ? [] : [lot.amendment]
            for (const lineage of [lot.job.job_id, lot.batch.leadJob]) {
              const told = (await toldDropped(lot, lineage)).map(({ key }) => key.split(':').at(-1))
              assert.includeMembers(told, dropped, 'a drop was told to nobody')
            }
            await steps.check()
            assert.deepEqual(await drain(), last, 'started again for nothing')
          }, t),
      )
    },
  )
})
