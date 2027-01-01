import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import type { CaptureSnapshotDto, MatchQuestionDto } from '@invimport/contracts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { matchSearch } from './search.service.ts'
import {
  settleInTransaction,
  settlePendingSearches,
  MatchDeferFailed,
  type MatchOutcome,
  type MatchSearch,
} from './settle.service.ts'
import { matchSweepRuns } from './sweep.service.ts'
import { systemClock } from '#/time/clock.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { decodeRequest } from './state.service.ts'
import { transaction } from '#/db/database.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { settleMatch } from '#test/support/lot-pipeline.ts'
import {
  RES_0144,
  matchFixture,
  operatorLots,
  stageJobs,
  answer,
  existingPart,
  faultyPool,
  events,
  sweepLog,
  dueNow,
} from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { givenModes } from '#test/support/stage-outputs.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('settling a search', () => {
  test('an operator lot with a confirmed MPN and manufacturer is searched, and a clear search queues both stages', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, '1N4148W-7-F')
    const before = await matchOf(fixture, capture.batch.id)
    const lot = before.lots.find((item) => item.lot_id === a.id)!
    assert.strictEqual(lot.state, 'searching')
    assert.deepEqual(lot.identity, { kind: 'operator', revision: '1' })
    assert.strictEqual(lot.searchable, true)
    // Nothing starts while the search is pending.
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    const after = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(after.state, 'clear')
    assert.strictEqual(after.verdict, 'none')
    assert.strictEqual(after.outcome?.basis.kind, 'clear')
    const jobs = await stageJobs(fixture, a.id)
    assert.deepEqual(
      jobs.map((job) => [job.stage, job.match?.mode.mode, job.match?.outcome?.revision]),
      [
        ['images', 'full', after.outcome!.revision],
        ['research', 'full', after.outcome!.revision],
      ],
    )
  })

  test('an operator lot with a name but no manufacturer is asked about, not searched or researched', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, null)
    await settleMatch(fixture, reader)
    const match = await matchOf(fixture, capture.batch.id)
    const question = openQuestion(match, a.id)!
    assert.strictEqual(question.kind, 'unresolved')
    const step = question.steps[0]
    assert.strictEqual(step.answer.kind, 'choice')
    assert.deepEqual(
      step.answer.kind === 'choice' ? step.answer.options.map((option) => option.id) : [],
      ['new_part', 'already_imported'],
    )
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    // A weak key never reaches InvenTree.
    assert.strictEqual(
      (await fake.records()).filter((record) => record.path.startsWith('/api/company/part/'))
        .length,
      0,
    )
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(
      (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
      [
        ['images', 'full'],
        ['research', 'full'],
      ],
    )
  })

  test('a result settles only as the latest search, and an answer waits for a newer search', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    // Two searches on the same identity: generation 2 is read, then generation 3 settles first.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    const second = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 AND generation=2',
      [a.id],
    )
    const request = decodeRequest(second.rows[0].request_bytes)
    const early = await matchSearch(fixture.api.pool, fixture.config, reader)(request)
    // While a newer search is pending, the open question can't be answered.
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(refused.status, 409)
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    const settled = await settleMatch(fixture, reader)
    assert.ok(settled.includes('discarded'))
    assert.ok(settled.includes('keep_question'))
    // The older result arriving after the newer one is discarded.
    assert.strictEqual(
      await transaction(fixture.api.pool, (client) =>
        settleInTransaction(client, fixture.config, request, early),
      ),
      'discarded',
    )
    // The question is the same one, answerable again now its pin holds.
    const accepted = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
  })

  test('a question found again after its lot moves to another Part is kept, and answered', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, part } = await operatorLots(fixture, MPN)
    const batchId = capture.batch.id
    await settleMatch(fixture, reader)
    const asked = openQuestion(await matchOf(fixture, batchId), a.id)!
    const { choice } = capture.batch.parts.find((item) => item.id === part.id)!
    await capture.edit({ kind: 'add_part', label: 'Other' })
    const other = capture.batch.parts.find((item) => item.label === 'Other')!
    await capture.edit({ kind: 'part', id: other.id, choice })
    await capture.edit({ kind: 'lot', id: a.id, part_subject_id: other.id })
    const take = () =>
      fixture.http(
        `/batches/${batchId}/match/questions/${asked.id}/answers`,
        answer(asked, 'new_part'),
      )

    assert.strictEqual((await take()).status, 409)
    await settleMatch(fixture, reader)
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), a.id)?.id, asked.id)
    const taken = await take()
    assert.strictEqual(taken.status, 200, JSON.stringify(taken.value))
  })

  test('another batch of the same actor with the same key is a competing lot, and add stock is not offered', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    const second = await operatorLots(fixture, '1N4148W-7-F')
    await settleMatch(fixture, reader)
    // Lots of one batch never compete; the first batch settled clear before the second existed.
    assert.strictEqual(
      (await matchOf(fixture, first.capture.batch.id)).lots.find(
        (lot) => lot.lot_id === first.a.id,
      )!.state,
      'clear',
    )
    const match = await matchOf(fixture, second.capture.batch.id)
    const question = openQuestion(match, second.a.id)!
    assert.strictEqual(question.kind, 'candidates')
    assert.deepEqual(
      question.candidates.map((candidate) => candidate.kind),
      ['lot', 'lot'],
    )
    assert.deepEqual(
      question.steps[0].answer.kind === 'choice'
        ? question.steps[0].answer.options.map((option) => option.id)
        : [],
      ['new_part', 'already_imported'],
    )
  })

  test('a clear search after add stock asks again, every time, until the operator decides', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const match = await matchOf(fixture, capture.batch.id)
    const questions = [openQuestion(match, a.id)!, openQuestion(match, b.id)!]
    await fixture.http(`/batches/${capture.batch.id}/match/answers`, {
      answers: questions.map((question) => ({
        question_id: question.id,
        expected_question_revision: question.revision,
        option_id: 'add_stock_1',
      })),
    })
    // RES-0144 loses the MPN: A's search now finds nothing, twice over.
    await fixture.db.pool.query('DELETE FROM fake_match_manufacturer_part WHERE pk=501')
    for (const round of [1, 2]) {
      await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
      await settleMatch(fixture, reader)
      const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
        (item) => item.lot_id === a.id,
      )!
      assert.strictEqual(lot.state, 'question', `round ${round}`)
      assert.strictEqual(
        openQuestion(await matchOf(fixture, capture.batch.id), a.id)!.kind,
        'target_lost',
      )
      assert.deepEqual(
        (await stageJobs(fixture, a.id)).map((job) => [job.stage, job.match?.mode.mode]),
        [['images', 'stock']],
      )
    }
    const lost = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${lost.id}/answers`,
      answer(lost, 'new_part'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const partOf = (lotId: string) =>
      snapshot.parts.find(
        (part) => part.id === snapshot.lots.find((lot) => lot.id === lotId)!.part_subject_id,
      )!
    assert.strictEqual(partOf(a.id).choice.mode, 'unset')
    const peer = partOf(b.id).choice
    assert.strictEqual(peer.mode === 'set' ? peer.value.pk : null, '144')
  })

  test('a changed gap asks again, and an equivalent repeat search keeps the open question', async (t) => {
    const imageless: MatchFakeRecords = {
      ...RES_0144,
      parts: [{ pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 81 }],
      categoryParameters: [],
      attachments: [{ pk: 4001, model_type: 'part', model_id: 144, comment: 'Datasheet' }],
    }
    const { fixture, reader } = await matchFixture(t, imageless)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const before = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    const options = (question: MatchQuestionDto) =>
      question.steps[0].answer.kind === 'choice'
        ? question.steps[0].answer.options.map((option) => option.id)
        : []
    assert.deepEqual(options(before), [
      'add_stock_1',
      'fill_gaps_1',
      'new_part',
      'already_imported',
    ])
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(openQuestion(await matchOf(fixture, capture.batch.id), a.id)!.id, before.id)
    // The Part gains its image: nothing is left to fill, so the question is asked afresh.
    await fixture.db.pool.query(
      "UPDATE fake_match_part SET image='/media/part_images/r.png' WHERE pk=144",
    )
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const after = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    assert.notStrictEqual(after.id, before.id)
    assert.deepEqual(options(after), ['add_stock_1', 'new_part', 'already_imported'])
    const stale = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${before.id}/answers`,
      answer(before, 'fill_gaps_1'),
    )
    assert.strictEqual((stale.value as { code: string }).code, 'stale_question')
  })

  test('a search spanning multiple responses stays unavailable even if a later row would match', async (t) => {
    const crowd = Array.from({ length: 120 }, (_, index) => ({
      pk: 400 + index,
      name: `Aaa crowd ${String(index).padStart(3, '0')}`,
      description: 'Cross-reference for ZX-1',
    }))
    const { fixture, reader } = await matchFixture(t, {
      parts: [...crowd, { pk: 900, name: 'ZX-1' }],
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-1')
    await settleMatch(fixture, reader)
    const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.state, 'unavailable')
    assert.strictEqual(lot.verdict, undefined)
    assert.deepEqual(lot.candidates, [])
  })

  test('a generation settles once: a duplicate sweep’s result never replaces it', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { a } = await operatorLots(fixture, MPN)
    const pending = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      'SELECT request_bytes FROM processing_match_search WHERE lot_id=$1 AND settlement IS NULL',
      [a.id],
    )
    const request = decodeRequest(pending.rows[0].request_bytes)
    const search = matchSearch(fixture.api.pool, fixture.config, reader)
    const found = await search(request)
    await fake.fault('read_unavailable')
    const unavailable = await search(request)
    assert.strictEqual(unavailable.searched, 'unavailable')
    const settle = (result: typeof found) =>
      transaction(fixture.api.pool, (client) =>
        settleInTransaction(client, fixture.config, request, result),
      )
    assert.strictEqual(await settle(found), 'question')
    assert.strictEqual(await settle(unavailable), 'discarded')
    const row = await fixture.db.pool.query<{ settlement: string; result_bytes: Buffer }>(
      'SELECT settlement,result_bytes FROM processing_match_search WHERE lot_id=$1 AND generation=$2',
      [a.id, request.generation],
    )
    assert.strictEqual(row.rows[0].settlement, 'settled')
    assert.strictEqual(JSON.parse(row.rows[0].result_bytes.toString()).searched, 'remote')
  })

  test('a repeat search that can’t read InvenTree leaves the open question unanswerable until one can', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    // The part number as the operator typed it, with a space: Match asks InvenTree for its spellings.
    const { capture, a } = await operatorLots(fixture, 'RC0603FR -0710KL')
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, capture.batch.id), a.id)!
    assert.strictEqual(question.kind, 'candidates')
    await fake.fault('read_unavailable')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const refused = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual((refused.value as { code: string }).code, 'match_waiting')
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    await fake.fault('none')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    const accepted = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
  })

  test('a part number that lengthens when upper-cased is still searched, and the sweep moves on', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, 'ß'.repeat(51))
    assert.deepEqual(await settleMatch(fixture, reader), ['clear', 'clear'])
    assert.strictEqual(
      (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'clear',
    )
  })

  test('archiving a batch mid-search neither blocks its settlement nor the requests behind it', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    assert.strictEqual((await stageJobs(fixture, first.a.id)).length, 2)
    // RES-0144 appears, so the next search opens a question; the batch is archived before it settles.
    await fake.seedMatch(RES_0144)
    await fixture.http(`/batches/${first.capture.batch.id}/match/checks`, { lot_ids: [first.a.id] })
    await first.capture.edit({ kind: 'batch', archived: true })
    const second = await operatorLots(fixture, '1N4148W-7-F')
    const settled = await settleMatch(fixture, reader)
    assert.ok(settled.includes('question'), JSON.stringify(settled))
    assert.strictEqual(
      (await matchOf(fixture, second.capture.batch.id)).lots.find(
        (lot) => lot.lot_id === second.a.id,
      )!.state,
      'clear',
    )
  })

  test('a short page or a search past its budget settles as couldn’t search', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    const state = async () =>
      (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state
    // InvenTree counts a match its page leaves out.
    const short: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: (async (operation, timeoutMs) => {
        const page = await reader.list(operation, timeoutMs)
        return page.kind === 'found' ? { ...page, rows: [], count: page.count + 1 } : page
      }) as MatchReader['list'],
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, short),
    )
    assert.strictEqual(await state(), 'unavailable')
    // Reads slower than the whole search's budget.
    const slow: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: (async (operation, timeoutMs) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return reader.list(operation, timeoutMs)
      }) as MatchReader['list'],
    }
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, slow, 100),
    )
    assert.strictEqual(await state(), 'unavailable')
    // Once InvenTree reads in full, the lot is asked about.
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(await state(), 'question')
  })

  test('a request that keeps failing waits out a backoff, so the requests behind it settle', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const first = await operatorLots(fixture, MPN)
    const second = await operatorLots(fixture, '1N4148W-7-F')
    const failing: MatchSearch = async (request) => {
      if (request.batch_id === first.capture.batch.id) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    // The sweep takes one request at a time; the first batch's two fail and wait.
    for (let sweep = 0; sweep < 4; sweep += 1) {
      await settlePendingSearches(fixture.api.pool, fixture.config, failing, 1).catch(() => [])
    }
    const lots = (await matchOf(fixture, second.capture.batch.id)).lots
    assert.deepEqual(
      lots.map((lot) => lot.state),
      ['clear', 'clear'],
    )
    const deferred = await fixture.db.pool.query<{ attempts: number }>(
      'SELECT attempts FROM processing_match_search WHERE batch_id=$1 AND settlement IS NULL',
      [first.capture.batch.id],
    )
    assert.deepEqual(
      deferred.rows.map((row) => row.attempts),
      [1, 1],
    )
  })

  test('a chosen Part losing its photo gives queued Images work its new mode and preserves a peer cancellation', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a, b } = await operatorLots(fixture, null)
    const batchId = capture.batch.id
    const { part, edit } = await existingPart(fixture, batchId, '144')
    for (const lot of [a, b]) {
      await edit({ kind: 'lot', id: lot.id, part_subject_id: part.id })
    }
    await settleMatch(fixture, reader)
    const [first] = await stageJobs(fixture, a.id)
    assert.deepEqual(first.match?.mode, { stage: 'images', mode: 'stock', part_image: false })
    const peer = await fixture.db.pool.query<{
      job_id: string
      revision: string
      attempt_id: string
    }>(
      "SELECT job_id,revision::text,attempt_id FROM processing_lot_work WHERE lot_id=$1 AND stage='images'",
      [b.id],
    )
    const { job_id, revision, attempt_id } = peer.rows[0]
    await cancelProcessing(fixture.api.pool, fixture.config, batchId, job_id, randomUUID(), {
      expected_revision: revision,
      attempt_id,
    })

    await fixture.db.pool.query('UPDATE fake_match_part SET image=NULL WHERE pk=144')
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a.id, b.id] })
    assert.strictEqual(check.status, 202)
    await settleMatch(fixture, reader)
    const [still] = await stageJobs(fixture, a.id)
    assert.strictEqual(still.attemptId, first.attemptId)
    assert.deepEqual(await givenModes(fixture, first.jobId), [
      { stage: 'images', mode: 'stock', part_image: true },
    ])
    const cancelled = await fixture.db.pool.query('SELECT state FROM processing_job WHERE id=$1', [
      job_id,
    ])
    assert.strictEqual(cancelled.rows[0].state, 'cancelled')
  })

  test('a Part the detail read finds gone is never offered to add stock to', async (t) => {
    const { fixture, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, MPN)
    const gone: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: reader.list.bind(reader) as MatchReader['list'],
      part: async (pk) => (pk === '144' ? { kind: 'not_found' } : reader.part(pk)),
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, gone),
    )
    const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(lot.candidates, [])
    assert.strictEqual(openQuestion(await matchOf(fixture, capture.batch.id), a.id), undefined)
  })

  test('Parts gone since they were listed make room for the next, so a live match still asks', async (t) => {
    const pks = [401, 402, 403, 404, 405, 406]
    const { fixture, reader } = await matchFixture(t, {
      parts: pks.map((pk) => ({ pk, name: `ZX-7 batch ${pk}` })),
      manufacturerParts: pks.map((pk) => ({
        pk: 600 + pk,
        part: pk,
        mpn: 'ZX-7',
        manufacturer: 61,
        manufacturer_name: 'Yageo Corporation',
      })),
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-7')
    const gone: MatchReader = {
      ...reader,
      targetContextId: reader.targetContextId,
      list: reader.list.bind(reader) as MatchReader['list'],
      part: async (pk) => (pk === '406' ? reader.part(pk) : { kind: 'not_found' }),
    }
    await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, gone),
    )
    const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.deepEqual(
      lot.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['406'],
    )
    assert.strictEqual(
      openQuestion(await matchOf(fixture, capture.batch.id), a.id)?.kind,
      'candidates',
    )
  })

  test('an MPN stored in another case is still found, as InvenTree search ignores case', async (t) => {
    const { fixture, reader } = await matchFixture(t, {
      parts: [{ pk: 700, name: 'Voltage regulator' }],
      manufacturerParts: [
        {
          pk: 701,
          part: 700,
          mpn: 'zx-7',
          manufacturer: 61,
          manufacturer_name: 'Yageo Corporation',
        },
      ],
    })
    const { capture, a } = await operatorLots(fixture, 'ZX-7')
    await settleMatch(fixture, reader)
    const lot = (await matchOf(fixture, capture.batch.id)).lots.find(
      (item) => item.lot_id === a.id,
    )!
    assert.strictEqual(lot.verdict, 'exact')
    assert.deepEqual(
      lot.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['700'],
    )
  })

  test('settlement reports each request as it happens, and a failed backoff keeps the original as its cause', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const failing = await operatorLots(fixture, MPN)
    await operatorLots(fixture, '1N4148W-7-F')
    const search: MatchSearch = async (request) => {
      if (request.batch_id === failing.capture.batch.id) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const outcomes: MatchOutcome[] = []
    await expect(
      settlePendingSearches(fixture.api.pool, fixture.config, search, undefined, (outcome) =>
        outcomes.push(outcome),
      ),
    ).rejects.toThrow(/search_failed/)
    assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), [
      'failed',
      'failed',
      'settled',
      'settled',
    ])
    for (const outcome of outcomes) {
      assert.match(outcome.lotId, /^[0-9a-f-]{36}$/)
      assert.match(outcome.generation, /^\d+$/)
    }

    // A pass that settles everything still returns its array.
    await dueNow(fixture)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      matchSearch(fixture.api.pool, fixture.config, reader),
    )
    assert.ok(Array.isArray(settled))

    // A failing backoff save: the original failure stays in the cause, and the sweep keeps the key.
    await fixture.http(`/batches/${failing.capture.batch.id}/match/checks`, {
      lot_ids: [failing.a.id],
    })
    let deferFails = true
    let searchFails = true
    const deferDown = faultyPool(
      fixture.api.pool,
      (sql) => deferFails && sql.includes('attempts=attempts+1'),
    )
    const flaky: MatchSearch = async (request) => {
      if (searchFails) {
        throw new Error('search_failed')
      }
      return matchSearch(fixture.api.pool, fixture.config, reader)(request)
    }
    const error = await settlePendingSearches(deferDown, fixture.config, flaky).then(
      () => assert.fail('expected a failure'),
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof MatchDeferFailed)
    const cause = error.cause as AggregateError
    assert.deepEqual(
      cause.errors.map((inner: Error) => inner.message),
      ['search_failed', 'database unreachable'],
    )

    const log = sweepLog(t)
    const { pass } = matchSweepRuns(deferDown, fixture.config, flaky, {
      clock: systemClock,
    })
    await pass()
    // The settle failure keeps its key; the failed save is a database failure, in the scan run.
    assert.deepEqual(events(log), ['match_settle_failed', 'match_scan_failed'])
    assert.strictEqual((log.records[1]!.error as { type?: string }).type, 'MatchDeferFailed')
    deferFails = false
    searchFails = false
    await pass()
    assert.deepEqual(events(log), [
      'match_settle_failed',
      'match_scan_failed',
      'match_scan_recovered',
      'match_settle_recovered',
    ])
  })
})
