import { useSystemClock } from '#test/support/clocks.ts'
import { clock, systemClock } from '#/time/clock.ts'
import { createHash, randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type {
  BatchMatchDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  ManualWorkspaceDto,
  MatchQuestionDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { validationSearch } from '#/processing/match/validation.service.ts'
import { journalledReader } from '#/review/match/match-gate.service.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { approveContribution } from '#test/support/contribution-approval.ts'
import {
  type Fixture,
  MPN,
  MAKER,
  RES_0144,
  processing,
  matchFixture,
  observe,
  draftLots,
  requestFor,
} from '#test/support/match-validation-lots.ts'

useSystemClock()

describe('pass 3 in preparation and approval', () => {
  const OTHER_MPN = '1N4148W-7-F'

  /** Settles every committed Match search as the API's sweep would. */
  async function settle(fixture: Fixture) {
    const outcomes: string[] = []
    const looked = driftMemory(systemClock)
    for (;;) {
      const scan = await requestDriftedSearches(fixture.api.pool, processing(fixture), looked)
      const settled = await settlePendingSearches(
        fixture.api.pool,
        processing(fixture),
        matchSearch(fixture.api.pool, processing(fixture), fixture.matchReader),
      )
      if (!settled.length && !scan.pageFilled) {
        return outcomes
      }
      outcomes.push(...settled)
    }
  }

  async function snapshot(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  async function matchOf(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }

  function openQuestion(match: BatchMatchDto, lotId: string): MatchQuestionDto | undefined {
    return match.questions.find(
      (question) => question.lot_id === lotId && question.state === 'open',
    )
  }

  async function answer(fixture: Fixture, batchId: string, lotId: string, option: string) {
    const question = openQuestion(await matchOf(fixture, batchId), lotId)!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }

  async function review(fixture: Fixture, batchId: string, lotIds: string[]) {
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lotIds,
    }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
  }

  async function prepare(fixture: Fixture, batchId: string, lotIds: string[]) {
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: lotIds,
    }
    const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
    return prepared.value as
      | { status: 'prepared'; preparation: ManualPreviewDto }
      | { status: 'blocked'; issues: ManualIssueDto[] }
  }

  async function prepared(fixture: Fixture, batchId: string, lotIds: string[]) {
    const result = await prepare(fixture, batchId, lotIds)
    assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
    return (result as { preparation: ManualPreviewDto }).preparation
  }

  async function blocked(fixture: Fixture, batchId: string, lotIds: string[]) {
    const result = await prepare(fixture, batchId, lotIds)
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    return (result as { issues: ManualIssueDto[] }).issues
  }

  function approval(preview: ManualPreviewDto) {
    return {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    }
  }

  async function approve(fixture: Fixture, preview: ManualPreviewDto) {
    return fixture.http(`/preparations/${preview.id}/approvals`, approval(preview))
  }

  function codes(issues: readonly ManualIssueDto[], lotId?: string) {
    return issues
      .filter((value) => lotId === undefined || value.lot_id === lotId)
      .map((value) => value.code)
      .sort()
  }

  /** Every validation read journalled for a lot, with its retained result. */
  async function listReads(fixture: Fixture, lotId?: string) {
    const rows = await fixture.db.pool.query<{
      lot_id: string
      sequence: number
      intent_bytes: Buffer
      outcome: string | null
      receipt_bytes: Buffer | null
    }>(
      `SELECT i.lot_id,i.sequence,i.intent_bytes,r.outcome,r.receipt_bytes
     FROM manual_list_read_intent i LEFT JOIN manual_list_read_result r ON r.intent_id=i.id
     WHERE $1::uuid IS NULL OR i.lot_id=$1 ORDER BY i.created_at,i.sequence`,
      [lotId ?? null],
    )
    return rows.rows.map((row) => ({
      lot_id: row.lot_id,
      intent: strictJson(row.intent_bytes.toString('utf8')) as {
        read: string
        filters: Record<string, unknown>
        page: { limit: number; offset: number } | null
      },
      outcome: row.outcome,
      receipt: row.receipt_bytes ? strictJson(row.receipt_bytes.toString('utf8')) : null,
    }))
  }

  async function validations(fixture: Fixture, lotId: string) {
    const rows = await fixture.db.pool.query<{
      kind: string
      result: string
      search_generation: string
      identity_revision: string
      outcome_revision: string
      local_bytes: Buffer
    }>(
      `SELECT kind,result,search_generation::text,identity_revision::text,outcome_revision::text,local_bytes
     FROM manual_match_validation WHERE lot_id=$1 ORDER BY created_at`,
      [lotId],
    )
    return rows.rows.map((row) => ({
      ...row,
      local: strictJson(row.local_bytes.toString('utf8')),
    }))
  }

  /** What Match holds for a lot, and the stage work queued for it: pass 3 changes neither. */
  async function matchState(fixture: Fixture, batchId: string, lotId: string) {
    const lot = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
    const jobs = await fixture.db.pool.query(
      `SELECT j.id,j.stage,j.state,j.current_attempt_id FROM processing_job j
     WHERE j.subject_id=$1 ORDER BY j.stage`,
      [lotId],
    )
    const stale = await fixture.db.pool.query(
      'SELECT count(*)::int AS count FROM processing_proposal_stale',
    )
    return {
      state: lot.state,
      generation: lot.generation,
      settled: lot.settled_generation,
      identity_revision: lot.identity_revision,
      outcome: lot.outcome,
      waits: lot.waits,
      question_id: lot.question_id,
      jobs: jobs.rows,
      stale: stale.rows[0].count,
    }
  }

  for (const damage of [
    'missing result',
    'changed result',
    'missing intent and result',
    'changed intent',
    'missing validation',
    'older unsealed preparation',
  ]) {
    test(`a preparation with ${damage} cannot reserve stock`, async (t) => {
      const fixture = await matchFixture(t, {})
      const capture = await draftLots(fixture, { a: MPN, b: MPN })
      const lot = capture.a.id
      await settle(fixture)
      await review(fixture, capture.batch.id, [lot])
      const preview = await prepared(fixture, capture.batch.id, [lot])
      const client = await fixture.db.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL session_replication_role = replica')
        const found = await client.query(
          'SELECT id FROM manual_list_read_intent WHERE lot_id=$1 ORDER BY sequence DESC LIMIT 1',
          [lot],
        )
        const id = found.rows[0].id
        switch (damage) {
          case 'missing result':
            await client.query('DELETE FROM manual_list_read_result WHERE intent_id=$1', [id])
            break
          case 'missing intent and result':
            await client.query('DELETE FROM manual_list_read_result WHERE intent_id=$1', [id])
            await client.query('DELETE FROM manual_list_read_intent WHERE id=$1', [id])
            break
          case 'changed result':
            await client.query(
              'UPDATE manual_list_read_result SET receipt_bytes=$2,receipt_digest=sha256($2::bytea) WHERE intent_id=$1',
              [id, Buffer.from('{"outcome":"empty","count":0,"pks":[], "changed":true}')],
            )
            break
          case 'changed intent':
            await client.query('UPDATE manual_list_read_intent SET intent_bytes=$2 WHERE id=$1', [
              id,
              Buffer.from('{}'),
            ])
            break
          case 'missing validation':
            await client.query('DELETE FROM manual_match_validation WHERE lot_id=$1', [lot])
            break
          case 'older unsealed preparation':
            await client.query(
              'UPDATE manual_preparation SET match_validation_digest=NULL WHERE id=$1',
              [preview.id],
            )
            break
        }
        await client.query('COMMIT')
      } finally {
        client.release()
      }
      const legacy = damage === 'older unsealed preparation'
      const tree = await fixture.http(`/preparations/${preview.id}/tree`)
      assert.strictEqual(tree.status, legacy ? 200 : 409, JSON.stringify(tree.value))
      const rejected = await approve(fixture, preview)
      assert.strictEqual(rejected.status, 409, JSON.stringify(rejected.value))
      assert.strictEqual(
        rejected.value.code,
        legacy ? 'match_validation_required' : 'retained_preparation_corrupt',
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_approval')).rows[0].n,
        0,
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
        0,
      )
    })
  }

  test('a clear lot passes pass 3 with every read journalled, a full page and empty results included, and approval accepts it', async (t) => {
    // Many manufacturer Parts whose MPN merely contains the lot's: InvenTree's search returns
    // them in one full response, and none is the lot's Part.
    const near: MatchFakeRecords = {
      parts: Array.from({ length: 100 }, (_, index) => ({
        pk: 1000 + index,
        name: `Variant ${index}`,
      })),
      manufacturerParts: Array.from({ length: 100 }, (_, index) => ({
        pk: 5000 + index,
        part: 1000 + index,
        mpn: `${MPN}-V${index}`,
        manufacturer: 61,
        manufacturer_name: 'Company 61',
      })),
    }
    const fixture = await matchFixture(t, near)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    assert.deepEqual(await settle(fixture), ['discarded', 'discarded', 'clear', 'clear'])
    await review(fixture, batchId, [capture.a.id])
    const before = await matchState(fixture, batchId, capture.a.id)
    const preview = await prepared(fixture, batchId, [capture.a.id])

    // Only the selected lot is searched.
    const reads = await listReads(fixture)
    assert.ok(reads.length > 0)
    assert.deepEqual([...new Set(reads.map((read) => read.lot_id))], [capture.a.id])
    // Every intent has its result.
    assert.strictEqual(reads.filter((read) => read.outcome === null).length, 0)
    const exact = reads.filter(
      (read) => read.intent.read === 'list_manufacturer_parts' && read.intent.filters.mpn === MPN,
    )
    assert.deepEqual(
      exact.map((read) => [read.intent.page, read.outcome]),
      [[{ limit: 100, offset: 0 }, 'empty']],
    )
    const searched = reads.filter(
      (read) =>
        read.intent.read === 'list_manufacturer_parts' && read.intent.filters.search === MPN,
    )
    assert.deepEqual(
      searched.map((read) => [
        read.intent.page,
        read.outcome,
        (read.receipt as { count: number }).count,
      ]),
      [[{ limit: 100, offset: 0 }, 'found', 100]],
    )
    assert.deepEqual(
      reads
        .filter((read) => read.intent.read === 'search_parts')
        .map((read) => [read.intent.filters, read.outcome]),
      [[{ search: MPN }, 'empty']],
    )
    // The import reference check is recorded beside the reads, as a local result.
    const recorded = await validations(fixture, capture.a.id)
    assert.strictEqual(recorded.length, 1)
    assert.strictEqual(recorded[0].kind, 'search')
    assert.strictEqual(recorded[0].result, 'passed')
    assert.strictEqual(recorded[0].search_generation, before.generation)
    assert.strictEqual(recorded[0].outcome_revision, before.outcome?.revision)
    assert.deepEqual(recorded[0].local, { kind: 'contribution_history', approvals: [] })
    assert.strictEqual(
      reads.some((read) => read.intent.read.includes('contribution')),
      false,
    )
    assert.deepEqual(await matchState(fixture, batchId, capture.a.id), before)

    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  test('a Part appearing after a clear verdict blocks pass 3, and the blocked preparation leaves Match as it was', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    assert.deepEqual(await settle(fixture), ['discarded', 'discarded', 'clear', 'clear'])
    await review(fixture, batchId, [capture.a.id])
    const before = await matchState(fixture, batchId, capture.a.id)
    // RES-0144 is added to InvenTree under the lot's MPN before preparation.
    await fixture.fake.seedMatch(RES_0144)
    const issues = await blocked(fixture, batchId, [capture.a.id])
    assert.deepEqual(codes(issues, capture.a.id), ['match_part_not_covered'])
    assert.match(issues[0].message, /RES-0144/)
    // The Part's own read behind the finding is journalled; what it lacks is read only for a
    // target, which a clear verdict has none of.
    const reads = await listReads(fixture, capture.a.id)
    assert.deepEqual(
      reads
        .filter((read) => ['get_part', 'get_category'].includes(read.intent.read))
        .map((read) => [read.intent.read, read.intent.filters, read.outcome]),
      [['get_part', { pk: '144' }, 'found']],
    )
    assert.strictEqual((await validations(fixture, capture.a.id))[0].result, 'blocked')
    // Pass 3 is no Match state: the outcome, its stages and proposals are as they were.
    assert.deepEqual(await matchState(fixture, batchId, capture.a.id), before)
  })

  test('an existing Part newly matching after a clear verdict blocks pass 3', async (t) => {
    const fixture = await matchFixture(t, { ...RES_0144, manufacturerParts: [] })
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    assert.deepEqual(await settle(fixture), ['discarded', 'discarded', 'clear', 'clear'])
    await review(fixture, batchId, [capture.a.id])
    await fixture.fake.seedMatch({ manufacturerParts: RES_0144.manufacturerParts })
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.a.id])), [
      'match_part_not_covered',
    ])
  })

  test('a lot with an open question or a pending search is blocked without validating, and its question stays open', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: OTHER_MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    const question = openQuestion(await matchOf(fixture, batchId), capture.a.id)!
    assert.strictEqual(question.kind, 'candidates')
    await review(fixture, batchId, [capture.a.id, capture.b.id])
    const issues = await blocked(fixture, batchId, [capture.a.id, capture.b.id])
    assert.deepEqual(codes(issues), ['match_question_open'])
    assert.strictEqual(issues[0].lot_id, capture.a.id)
    assert.deepEqual(await listReads(fixture), [])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), capture.a.id)?.id, question.id)

    // A partial selection leaves the open question out: B alone is validated and prepared.
    await prepared(fixture, batchId, [capture.b.id])
    assert.deepEqual(
      [...new Set((await listReads(fixture)).map((read) => read.lot_id))],
      [capture.b.id],
    )

    // Check again on B: its preparation waits for the search.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [capture.b.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    const reads = (await listReads(fixture)).length
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.b.id])), [
      'match_search_pending',
    ])
    assert.strictEqual((await listReads(fixture)).length, reads)
  })

  test('a decision covers what its question showed, and the operator moving a lot to an existing Part decides it afresh', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    // A is a new Part even though RES-0144 matched; B is more of RES-0144.
    await answer(fixture, batchId, capture.a.id, 'new_part')
    await answer(fixture, batchId, capture.b.id, 'add_stock_1')
    await review(fixture, batchId, [capture.a.id])
    await review(fixture, batchId, [capture.b.id])
    await prepared(fixture, batchId, [capture.a.id])
    // B passes pass 3 for RES-0144, which has an image; with no media here it can't have the stock
    // photo it needs.
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.b.id])), [
      'stock_image_required',
    ])
    assert.strictEqual((await validations(fixture, capture.b.id))[0].result, 'passed')

    // A moved by the operator to a subject selecting another existing Part is their choice: Match
    // records add stock to that Part in place of New Part, so the target no longer disagrees.
    const current = await snapshot(fixture, batchId)
    const edit = async (change: Record<string, unknown>) => {
      const latest = await snapshot(fixture, batchId)
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change,
      })
      assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    }
    await edit({ kind: 'add_part', label: 'Existing 29' })
    const existing = (await snapshot(fixture, batchId)).parts.find(
      (part) => part.label === 'Existing 29',
    )!
    await edit({
      kind: 'part',
      id: existing.id,
      choice: { mode: 'set', value: await observe(fixture, batchId, 'part', '29') },
    })
    await edit({ kind: 'lot', id: capture.a.id, part_subject_id: existing.id })
    assert.notStrictEqual(current.revision, (await snapshot(fixture, batchId)).revision)
    const moved = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === capture.a.id)!
    assert.deepEqual(moved.outcome?.basis, { kind: 'decision', decision: 'add_stock' })
    assert.strictEqual(moved.target?.part_pk, '29')
    assert.deepEqual(moved.candidates, [])
    await review(fixture, batchId, [capture.a.id])
    assert.strictEqual(
      codes(await blocked(fixture, batchId, [capture.a.id])).includes('match_target_disagrees'),
      false,
    )
  })

  test('an operator lot moved by Review to another existing Part than its decision is blocked as disagreeing, without pass 3', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: OTHER_MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await answer(fixture, batchId, capture.a.id, 'add_stock_1')
    const decided = (await matchOf(fixture, batchId)).lots.find(
      (lot) => lot.lot_id === capture.a.id,
    )!
    assert.strictEqual(decided.target?.part_pk, '144')

    // A Review move, which asks Match nothing, puts A on a subject selecting Part 29 instead.
    const edit = async (change: Record<string, unknown>) => {
      const latest = await snapshot(fixture, batchId)
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change,
      })
      assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    }
    await edit({ kind: 'add_part', label: 'Existing 29' })
    const existing = (await snapshot(fixture, batchId)).parts.find(
      (part) => part.label === 'Existing 29',
    )!
    await edit({
      kind: 'part',
      id: existing.id,
      choice: { mode: 'set', value: await observe(fixture, batchId, 'part', '29') },
    })
    const moved = await fixture.http(`/batches/${batchId}/restructures`, {
      expected_revision: (await snapshot(fixture, batchId)).revision,
      preview: false,
      change: {
        kind: 'move_lots',
        lot_ids: [capture.a.id],
        destination: { kind: 'existing', part_subject_id: existing.id },
      },
    })
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    const outcome = await fixture.db.pool.query<{ outcome_revision: string }>(
      'SELECT outcome_revision::text FROM processing_match WHERE lot_id=$1',
      [capture.a.id],
    )
    assert.strictEqual(outcome.rows[0].outcome_revision, decided.outcome?.revision)

    await review(fixture, batchId, [capture.a.id])
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.a.id])), [
      'match_target_disagrees',
    ])
    // Refused at the first locked step: nothing read for pass 3, no validation and no plan.
    assert.deepEqual(await listReads(fixture, capture.a.id), [])
    assert.deepEqual(await validations(fixture, capture.a.id), [])
    const plans = await fixture.db.pool.query(
      'SELECT 1 FROM manual_preparation p JOIN capture_lot l ON l.batch_id=p.batch_id WHERE l.id=$1',
      [capture.a.id],
    )
    assert.strictEqual(plans.rowCount, 0)
  })

  test('an unrelated Capture edit leaves a pending Check again of a decided lot pending, and preparation waits for it', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await answer(fixture, batchId, capture.a.id, 'add_stock_1')
    const decided = (await matchOf(fixture, batchId)).lots.find(
      (lot) => lot.lot_id === capture.a.id,
    )!
    assert.strictEqual(decided.target?.part_pk, '144')
    // Check again is requested and its search not settled yet.
    const check = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [capture.a.id],
    })
    assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    const pending = await fixture.db.pool.query<{
      generation: string
      settled: string
      outcome: string
    }>(
      `SELECT search_generation::text AS generation, settled_generation::text AS settled,
       outcome_revision::text AS outcome FROM processing_match WHERE lot_id=$1`,
      [capture.a.id],
    )
    // The operator renames the other lot: A's Part is untouched.
    const latest = await snapshot(fixture, batchId)
    const renamed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: latest.revision,
      change: { kind: 'lot', id: capture.b.id, label: 'Packet B, renamed' },
    })
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.value))
    const after = await fixture.db.pool.query<{
      generation: string
      settled: string
      outcome: string
    }>(
      `SELECT search_generation::text AS generation, settled_generation::text AS settled,
       outcome_revision::text AS outcome FROM processing_match WHERE lot_id=$1`,
      [capture.a.id],
    )
    assert.deepEqual(after.rows, pending.rows)
    assert.strictEqual(BigInt(after.rows[0].generation) > BigInt(after.rows[0].settled), true)
    await review(fixture, batchId, [capture.a.id])
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.a.id])), [
      'match_search_pending',
    ])
  })

  test('a lot decided as already imported is never prepared', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await answer(fixture, batchId, capture.a.id, 'already_imported')
    await review(fixture, batchId, [capture.a.id])
    assert.deepEqual(codes(await blocked(fixture, batchId, [capture.a.id])), [
      'match_already_imported',
    ])
    assert.deepEqual(await listReads(fixture), [])
  })

  test('an unavailable validation read blocks preparation with its intent and result retained', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    await fixture.fake.fault('read_unavailable')
    const issues = await blocked(fixture, batchId, [capture.a.id])
    assert.ok(codes(issues).includes('match_validation_unavailable'), JSON.stringify(issues))
    const reads = await listReads(fixture, capture.a.id)
    assert.strictEqual(reads.length, 1)
    assert.strictEqual(reads[0].outcome, 'unavailable')
    assert.strictEqual((await validations(fixture, capture.a.id))[0].result, 'unavailable')
  })

  test('approval refuses a preparation once a newer search is requested, settled or not, and accepts a fresh one', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    const preview = await prepared(fixture, batchId, [capture.a.id])
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [capture.a.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    const pending = await approve(fixture, preview)
    assert.strictEqual(pending.status, 409)
    assert.strictEqual(pending.value.code, 'match_search_newer')
    // The equivalent search settles and keeps the outcome: still a newer search than pass 3's.
    assert.deepEqual(await settle(fixture), ['keep'])
    const settledNewer = await approve(fixture, preview)
    assert.strictEqual(settledNewer.value.code, 'match_search_newer')
    const fresh = await prepared(fixture, batchId, [capture.a.id])
    const approved = await approve(fixture, fresh)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    // An approval that committed replays unchanged, whatever Match does next.
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [capture.a.id] })
    const replay = await fixture.http(
      `/preparations/${fresh.id}/approvals`,
      approval(fresh),
      // The original command's key is unknown to the helper; a fresh key replays by preparation.
    )
    assert.strictEqual(replay.status, 200, JSON.stringify(replay.value))
    assert.strictEqual(replay.value.run_id, approved.value.run_id)
  })

  test('an evidence-free batch prepared before its configuration sealed /7 is refused at approval, and accepted after Match', async (t) => {
    const fixture = await matchFixture(t)
    fixture.config.syntheticRoute = 'bridge'
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await review(fixture, batchId, [capture.a.id])
    const early = await prepared(fixture, batchId, [capture.a.id])
    assert.deepEqual(await listReads(fixture), [])
    // The configuration now seals `/7`.
    fixture.config.syntheticRoute = 'local'
    const refused = await approve(fixture, early)
    assert.strictEqual(refused.status, 409)
    assert.strictEqual(refused.value.code, 'match_validation_required')
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [capture.a.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await settle(fixture)
    const fresh = await prepared(fixture, batchId, [capture.a.id])
    const approved = await approve(fixture, fresh)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  /**
   * A representative Examine lead for the batch, sealed with the input version given: only the
   * rows the pipeline-version rule reads, written with constraint triggers off. A second call
   * upgrades it, pointing the lead at a new attempt.
   */
  async function sealLead(fixture: Fixture, batchId: string, version: string) {
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const input = randomUUID()
      const attempt = randomUUID()
      const bytes = Buffer.from(JSON.stringify({ schema_version: version }))
      await client.query(
        `INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest)
       VALUES ($1,$2,1,$3,sha256($3))`,
        [input, batchId, bytes],
      )
      const lead = await client.query<{ id: string }>(
        "SELECT id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
        [batchId],
      )
      const job = lead.rows[0]?.id ?? randomUUID()
      await client.query(
        `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES ($1,$2,$3,(SELECT count(*)+1 FROM processing_attempt WHERE job_id=$3),$4,
         'synthetic-session/1',$5,sha256('x'),'ready')`,
        [attempt, batchId, job, input, randomUUID()],
      )
      if (lead.rows[0]) {
        await client.query('UPDATE processing_job SET current_attempt_id=$2 WHERE id=$1', [
          job,
          attempt,
        ])
      } else {
        await client.query(
          `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
         VALUES ($1,$2,NULL,'examine',$3,'ready')`,
          [job, batchId, attempt],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  test('a retained earlier-profile batch is left ungated, and its preparation is refused once its lead is upgraded', async (t) => {
    const fixture = await matchFixture(t, RES_0144)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    // The batch's lead was sealed `/6`, so it keeps the earlier pipeline whatever the configuration.
    await sealLead(fixture, batchId, 'bench-intake-input/6')
    await review(fixture, batchId, [capture.a.id])
    const early = await prepared(fixture, batchId, [capture.a.id])
    assert.deepEqual(await listReads(fixture), [])
    // Simulated upgrade of the lead to `/7` (the upgrade action itself is PR-G2's).
    await sealLead(fixture, batchId, 'bench-intake-input/7')
    const refused = await approve(fixture, early)
    assert.strictEqual(refused.status, 409)
    assert.strictEqual(refused.value.code, 'match_validation_required')
  })

  test('a lot decided as new Part with no strong key gets a no-searchable-key validation, replaced by a search once it has one', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: null, b: null })
    const batchId = capture.batch.id
    await settle(fixture)
    assert.strictEqual(
      openQuestion(await matchOf(fixture, batchId), capture.a.id)?.kind,
      'unresolved',
    )
    await answer(fixture, batchId, capture.a.id, 'new_part')
    await review(fixture, batchId, [capture.a.id])
    const preview = await prepared(fixture, batchId, [capture.a.id])
    const first = await validations(fixture, capture.a.id)
    assert.deepEqual(
      first.map((row) => [row.kind, row.result]),
      [['no_searchable_key', 'passed']],
    )
    // Only the import reference was checked: no InvenTree read was made for it.
    assert.deepEqual(await listReads(fixture, capture.a.id), [])

    // The operator confirms an MPN and maker: a strong key, a new identity and a normal search.
    const lot = (await snapshot(fixture, batchId)).lots.find((item) => item.id === capture.a.id)!
    const part = (await snapshot(fixture, batchId)).parts.find(
      (item) => item.id === lot.part_subject_id,
    )!
    assert.strictEqual(part.choice.mode, 'create')
    if (part.choice.mode === 'create') {
      const company = await observe(fixture, batchId, 'company', MAKER)
      const latest = await snapshot(fixture, batchId)
      const edited = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: latest.revision,
        change: {
          kind: 'part',
          id: part.id,
          choice: {
            mode: 'create',
            spec: { ...part.choice.spec, manufacturer: { company, mpn: OTHER_MPN } },
          },
        },
      })
      assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
    }
    const refused = await approve(fixture, preview)
    assert.strictEqual(refused.status, 409)
    assert.match(refused.value.code, /^match_(search_newer|identity_changed)$/)
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    const searched = await prepared(fixture, batchId, [capture.a.id])
    assert.deepEqual(
      (await validations(fixture, capture.a.id)).map((row) => [row.kind, row.result]),
      [
        ['no_searchable_key', 'passed'],
        ['search', 'passed'],
      ],
    )
    const approved = await approve(fixture, searched)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
  })

  test('an approval made while preparation reads blocks pass 3, naming the run only to the actor who may read it', async (t) => {
    let between: (() => Promise<void>) | undefined
    // Acts once, at pass 3's first InvenTree read: after preparation's first locked step.
    const fixture = await matchFixture(t, {}, (reader) => ({
      ...reader,
      list: async (operation, timeoutMs) => {
        const act = between
        between = undefined
        await act?.()
        return reader.list(operation, timeoutMs)
      },
    }))
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await capture.edit({
      kind: 'add_lot',
      label: 'Packet C',
      note: '5 counted pieces.',
      part_subject_id: capture.partId,
    })
    const c = capture.batch.lots.find((lot) => lot.label === 'Packet C')!
    await capture.edit({ kind: 'lot', id: c.id, quantity: { mode: 'set', value: '5' } })
    await settle(fixture)
    const lots = [capture.a.id, capture.b.id, c.id]
    await review(fixture, batchId, lots)
    const runs: Record<string, string> = {}
    between = async () => {
      // A's stock was never created by this operator's run; B was approved by another operator;
      // C by this operator under a target context since rotated.
      runs.a = await approveContribution(fixture.db.pool, fixture.config.targetId, capture.a.id, {
        actorId: fixture.config.actorId,
        contextId: fixture.config.targetContextId,
      })
      runs.b = await approveContribution(fixture.db.pool, fixture.config.targetId, capture.b.id, {
        actorId: randomUUID(),
        contextId: fixture.config.targetContextId,
      })
      runs.c = await approveContribution(fixture.db.pool, fixture.config.targetId, c.id, {
        actorId: fixture.config.actorId,
        contextId: randomUUID(),
      })
    }
    const result = await prepare(fixture, batchId, lots)
    assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
    const issues = (result as { issues: ManualIssueDto[] }).issues
    const ofLot = (lotId: string) => issues.filter((value) => value.lot_id === lotId)
    assert.deepEqual(codes(ofLot(capture.a.id)), [
      'match_contribution_approved',
      'original_contribution_already_approved',
    ])
    for (const value of ofLot(capture.a.id)) {
      assert.strictEqual(value.run_id, runs.a)
    }
    assert.match(
      ofLot(capture.a.id).find((value) => value.code === 'match_contribution_approved')!.message,
      /not created/,
    )
    for (const lotId of [capture.b.id, c.id]) {
      assert.deepEqual(codes(ofLot(lotId)), [
        'match_contribution_approved',
        'original_contribution_already_approved',
      ])
      for (const value of ofLot(lotId)) {
        assert.strictEqual(value.run_id, null)
        assert.notMatch(value.message, /created|deleted|uncertain|unavailable/)
      }
    }
    const text = JSON.stringify(result)
    assert.strictEqual(text.includes(runs.b), false)
    assert.strictEqual(text.includes(runs.c), false)
    // Changes' projection of the batch redacts them the same way, and still blocks every lot.
    const workspace = (await fixture.http(`/batches/${batchId}/manual`)).value as ManualWorkspaceDto
    const projected = JSON.stringify(workspace)
    assert.strictEqual(projected.includes(runs.b), false)
    assert.strictEqual(projected.includes(runs.c), false)
    for (const lotId of lots) {
      const lot = workspace.lots.find((item) => item.lot_id === lotId)!
      assert.ok(lot.issues.some((value) => value.code === 'original_contribution_already_approved'))
    }
    assert.strictEqual(
      workspace.lots.find((item) => item.lot_id === capture.a.id)!.issues[0].run_id,
      runs.a,
    )
  })

  test('a readable approval’s stock status is read by PK and journalled as a preparation read', async (t) => {
    let between: (() => Promise<void>) | undefined
    const fixture = await matchFixture(t, {}, (reader) => ({
      ...reader,
      list: async (operation, timeoutMs) => {
        const act = between
        between = undefined
        await act?.()
        return reader.list(operation, timeoutMs)
      },
    }))
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    between = async () => {
      await approveContribution(fixture.db.pool, fixture.config.targetId, capture.a.id, {
        actorId: fixture.config.actorId,
        contextId: fixture.config.targetContextId,
        stockPk: '7999',
      })
    }
    const issues = await blocked(fixture, batchId, [capture.a.id])
    assert.match(
      issues.find((value) => value.code === 'match_contribution_approved')!.message,
      /deleted/,
    )
    const stock = (await listReads(fixture, capture.a.id)).filter(
      (read) => read.intent.read === 'get_stock',
    )
    assert.deepEqual(
      stock.map((read) => [read.intent.filters, read.outcome]),
      [[{ pk: '7999' }, 'empty']],
    )
  })

  test('the preparation read budget running out makes pass 3 unavailable, with the cut read retained', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    await prepared(fixture, batchId, [capture.a.id])
    const command = (
      await fixture.db.pool.query<{ id: string }>(
        'SELECT id FROM manual_prepare_command WHERE batch_id=$1',
        [batchId],
      )
    ).rows[0].id
    // A target that answers more slowly than the budget left.
    const slow: MatchReader = {
      ...fixture.matchReader,
      list: async (operation, timeoutMs) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return fixture.matchReader.list(operation, timeoutMs)
      },
    }
    const deadline = clock.now() + 50
    const journal = journalledReader(
      fixture.api.pool,
      slow,
      { batchId, commandId: command, subjectKind: 'lot', subjectId: capture.b.id },
      deadline,
    )
    const found = await validationSearch(
      fixture.api.pool,
      processing(fixture),
      journal.reader,
      {
        lotId: capture.b.id,
        targetPartPk: null,
        request: requestFor(batchId, capture.b.id, [
          { kind: 'mpn', mpn: MPN, manufacturer: 'Company 61' },
        ]),
      },
      deadline,
    )
    await journal.settled()
    assert.strictEqual(found.candidates, 'unavailable')
    const reads = await listReads(fixture, capture.b.id)
    assert.strictEqual(reads.length, 1)
    assert.strictEqual(reads[0].outcome, 'unavailable')
    assert.deepEqual(reads[0].receipt, { outcome: 'unavailable', reason: 'budget' })
  })

  test('a lot with more findings than a blocked response holds gets one issue per kind, and its replay is the same', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    assert.deepEqual(await settle(fixture), ['discarded', 'discarded', 'clear', 'clear'])
    await review(fixture, batchId, [capture.a.id])
    // 100 Parts, as many as one response holds, appear under the lot's MPN after its clear verdict.
    const parts = Array.from({ length: 100 }, (_, index) => ({
      pk: 1000 + index,
      name: `Resistor ${1000 + index} ${'電'.repeat(224)}`,
    }))
    await fixture.fake.seedMatch({
      parts,
      manufacturerParts: parts.map((part) => ({
        pk: part.pk + 1000,
        part: part.pk,
        mpn: MPN,
        manufacturer: 61,
        manufacturer_name: 'Company 61',
      })),
    })
    const scope = {
      expected_batch_revision: (await snapshot(fixture, batchId)).revision,
      selected_lot_ids: [capture.a.id],
    }
    const key = randomUUID()
    const first = await fixture.http(`/batches/${batchId}/preparations`, scope, key)
    assert.strictEqual(first.status, 200, JSON.stringify(first.value))
    const issues = (first.value as { status: string; issues: ManualIssueDto[] }).issues
    assert.deepEqual(codes(issues), ['match_part_not_covered'])
    assert.match(issues[0].message, /Resistor 1000/)
    assert.match(issues[0].message, /99 more/)
    // Every Part stays in the recorded findings.
    const recorded = await fixture.db.pool.query<{ findings_bytes: Buffer }>(
      'SELECT findings_bytes FROM manual_match_validation WHERE lot_id=$1',
      [capture.a.id],
    )
    const manifest = JSON.parse(recorded.rows[0].findings_bytes.toString('utf8'))
    const pages = await fixture.db.pool.query<{ findings_bytes: Buffer; findings_digest: Buffer }>(
      'SELECT findings_bytes, findings_digest FROM manual_match_finding_page WHERE lot_id=$1 ORDER BY page',
      [capture.a.id],
    )
    assert.ok(pages.rows.length > 1)
    assert.strictEqual(pages.rows.length, manifest.finding_pages)
    for (const page of pages.rows) {
      assert.deepEqual(
        createHash('sha256').update(page.findings_bytes).digest(),
        page.findings_digest,
      )
    }
    const all = Buffer.concat(pages.rows.map((page) => page.findings_bytes))
    assert.strictEqual(createHash('sha256').update(all).digest('hex'), manifest.findings_digest)
    const findings = JSON.parse(all.toString('utf8')) as {
      kind: string
      part_pk: string
      name: string
    }[]
    assert.strictEqual(manifest.finding_count, parts.length)
    assert.deepEqual(
      new Map(findings.map((item) => [item.part_pk, item.name])),
      new Map(parts.map((part) => [String(part.pk), part.name])),
    )
    // The same command replays its retained response.
    const replay = await fixture.http(`/batches/${batchId}/preparations`, scope, key)
    assert.strictEqual(replay.status, 200, JSON.stringify(replay.value))
    assert.deepEqual(replay.value, first.value)
  })

  test('a read after the preparation budget is spent is retained as a budget refusal and never sent', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await draftLots(fixture, { a: MPN, b: MPN })
    const batchId = capture.batch.id
    await settle(fixture)
    await review(fixture, batchId, [capture.a.id])
    await prepared(fixture, batchId, [capture.a.id])
    const command = (
      await fixture.db.pool.query<{ id: string }>(
        'SELECT id FROM manual_prepare_command WHERE batch_id=$1',
        [batchId],
      )
    ).rows[0].id
    let dispatched = 0
    const counting: MatchReader = {
      ...fixture.matchReader,
      list: ((operation, timeoutMs) => {
        dispatched += 1
        return fixture.matchReader.list(operation, timeoutMs)
      }) as MatchReader['list'],
    }
    const sentBefore = (await fixture.fake.records()).length
    // The budget ran out before this lot's read.
    const journal = journalledReader(
      fixture.api.pool,
      counting,
      { batchId, commandId: command, subjectKind: 'lot', subjectId: capture.b.id },
      clock.now() - 1,
    )
    const read = await journal.reader.list({
      kind: 'search_parts',
      search: MPN,
      limit: 100,
      offset: 0,
    })
    await journal.settled()
    assert.strictEqual(read.kind, 'unavailable')
    assert.strictEqual(dispatched, 0)
    assert.strictEqual((await fixture.fake.records()).length, sentBefore)
    const reads = await listReads(fixture, capture.b.id)
    assert.strictEqual(reads.length, 1)
    assert.strictEqual(reads[0].outcome, 'unavailable')
    assert.deepEqual(reads[0].receipt, { outcome: 'unavailable', reason: 'budget' })
  })
})
