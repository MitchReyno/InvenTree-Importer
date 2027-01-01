import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { applyIdentifyResults, formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { citations, researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { cleanupScope, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { matchGate } from './gate.service.ts'
import { requestDriftedSearches } from './match.service.ts'
import { matchSearch } from './search.service.ts'
import { settlePendingSearches } from './settle.service.ts'
import { transaction } from '#/db/database.ts'
import {
  RES_0144,
  matchFixture,
  operatorLots,
  stageJobs,
  answer,
} from '#test/support/match-lots.ts'
import {
  edit,
  matchCommand,
  matchOf,
  openQuestion,
  snapshotOf,
} from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

type Manifest = Awaited<ReturnType<typeof inputOf>>['manifest']

/** A lot Research works on in full, with an empty InvenTree. */
async function researching(t: TestContext) {
  const batch = await formedBatch(t)
  const { fixture } = batch
  const { reader } = await fakeMatchReader(t, fixture)
  const lot = await batch.lot('led 0603 red')
  const job = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
  const { manifest } = await inputOf(fixture, job.attempt_id)
  const session = tools(batch)
  const token = await running(fixture, job.attempt_id)
  return {
    publish: (values: readonly string[], kind: 'ipn' | 'house_number' | 'sku' = 'ipn') =>
      result(
        session.propose(token, {
          proposal: researchOutput(lot.id, manifest, {
            match_notes: values.map((value) => ({
              kind: 'alias',
              text: 'Another number',
              key: { kind, value },
            })),
          }),
        }),
      ),
    skus: async () =>
      (await searchKeys(fixture, lot.id)).filter((key: { kind: string }) => key.kind === 'sku'),
    apply: async () => {
      const applied = await applyIdentifyResults(fixture)
      if (applied.length) {
        assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
      }
      return applied
    },
  }
}

/** The keys of the lot's latest search request. */
async function searchKeys(
  fixture: Awaited<ReturnType<typeof formedBatch>>['fixture'],
  lotId: string,
) {
  const rows = await fixture.db.pool.query(
    `SELECT convert_from(request_bytes,'UTF8')::jsonb->'keys' AS keys
     FROM processing_match_search WHERE lot_id=$1 ORDER BY generation DESC LIMIT 1`,
    [lotId],
  )
  return rows.rows[0].keys
}

const numbers = (from: number) => Array.from({ length: 16 }, (_, at) => `P-${from + at}`)

describe('identity-work.service', () => {
  test('a note adding a key past what Match searches with is refused, and one adding none is accepted', async (t) => {
    const lot = await researching(t)
    for (const from of [0, 16]) {
      const published = await lot.publish(numbers(from))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      assert.deepEqual(await lot.apply(), ['merged'])
    }
    const refused = await lot.publish(numbers(32))
    assert.strictEqual(refused.error, 'capacity_reached', JSON.stringify(refused))
    assert.match(String(refused.message), /more than Match searches with \(40\)/)
    // Names the lot already has take no room, so its session can always publish.
    const again = await lot.publish(numbers(0))
    assert.strictEqual(again.ok, true, JSON.stringify(again))
    assert.deepEqual(await lot.apply(), [])
  })
  test('a note naming a searched house number as a SKU is searched as one', async (t) => {
    const lot = await researching(t)
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), ['merged'])
    assert.deepEqual(await lot.skus(), [{ kind: 'sku', sku: 'TK-1N4148', house_number: true }])
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), [])

    assert.isTrue((await lot.publish(['TK-1N4148'], 'sku')).ok)
    assert.deepEqual(await lot.apply(), ['merged'])
    assert.deepEqual(await lot.skus(), [{ kind: 'sku', sku: 'TK-1N4148' }])
    // The weaker name again takes nothing back.
    assert.isTrue((await lot.publish(['TK-1N4148'], 'house_number')).ok)
    assert.deepEqual(await lot.apply(), [])
  })

  describe('Research on an operator lot', () => {
    /** An operator lot whose question its own key opened, or that key's clear search. */
    async function withResearch(t: TestHooks, mpn: string | null, step: string, option?: string) {
      const { fixture, reader, fake } = await matchFixture(t, RES_0144)
      const { capture, part, a } = await operatorLots(fixture, mpn)
      const batchId = capture.batch.id
      const settle = () => settleMatch(fixture, reader)
      assert.deepEqual(await settle(), [step, step])
      const decide = async (chosen: string) => {
        const question = openQuestion(await matchOf(fixture, batchId), a.id)!
        const answered = await fixture.http(
          `/batches/${batchId}/match/questions/${question.id}/answers`,
          answer(question, chosen),
        )
        assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      }
      if (option) {
        await decide(option)
      }
      const session = sessionTools({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 0,
        imageBudget: new Map(),
        figurePreviewWaitMs: 0,
      })
      /** Research, as queued now, publishes an output. */
      const publish = async (output: (manifest: Manifest) => object) => {
        const job = (await stageJobs(fixture, a.id)).find((item) => item.stage === 'research')!
        const { manifest } = await inputOf(fixture, job.attemptId)
        const published = await session.propose(await running(fixture, job.attemptId), {
          proposal: output(manifest),
        })
        assert.ok(published.result.ok, JSON.stringify(published.result))
        return String(published.result.id)
      }
      const apply = () => applyIdentifyResults(fixture)
      /** It gives a match note naming the part number. */
      const note = async (key: { kind: string; value: string }) => {
        await publish((manifest) =>
          researchOutput(a.id, manifest, {
            match_notes: [{ kind: 'alias', text: 'Cross-reference', key }],
          }),
        )
        assert.deepEqual(await apply(), ['merged'])
      }
      /** It reads another part number than the lot's, which Match asks about. */
      const conflict = async (mpn: string) => {
        const id = await publish((manifest) => {
          const { note: source } = citations(manifest)
          return {
            ...researchOutput(a.id, manifest),
            schema_version: 'research-identity/1',
            resolution: 'resolved',
            mpn,
            mpn_evidence: { confidence: 'high', sources: [source] },
          }
        })
        assert.deepEqual(await apply(), ['question'])
        return id
      }
      const open = async () => openQuestion(await matchOf(fixture, batchId), a.id)
      /** The lots one sweep finds, once their searches have settled after `meanwhile`. */
      const sweep = async (meanwhile?: () => Promise<unknown>) => {
        const { pool } = fixture.api
        const { searched } = await requestDriftedSearches(pool, fixture.config)
        await meanwhile?.()
        const search = matchSearch(pool, fixture.config, reader)
        await settlePendingSearches(pool, fixture.config, search)
        return searched
      }
      const decideAgain = async () => {
        const asked = await fixture.http(`/batches/${batchId}/match/lots/${a.id}/question`, {})
        assert.strictEqual(asked.status, 200, JSON.stringify(asked.value))
        return (await open())!
      }
      const checkAgain = async () => {
        const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a.id] })
        assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
        return settle()
      }
      const now = async () =>
        (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === a.id)!
      const gate = (stage: 'research' | 'images') =>
        transaction(fixture.runner.pool, (client) => matchGate(client, a.id, stage))
      /** The operator renames the lot's draft, or gives it its first name back. */
      const rename = async () => {
        const { lots, parts } = await snapshotOf(fixture, batchId)
        const bound = lots.find(({ id }) => id === a.id)!.part_subject_id
        const { id, choice } = parts.find((item) => item.id === bound)!
        assert.ok(choice.mode === 'create')
        const { name } = choice.spec
        const suffix = ' (renamed)'
        const next = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name + suffix
        const spec = { ...choice.spec, name: next }
        await edit(fixture, batchId, { kind: 'part', id, choice: { ...choice, spec } })
      }
      return {
        ...{ fixture, fake, batchId, part, a, settle, decide, note, checkAgain, now, gate },
        ...{ conflict, decideAgain, open, sweep, rename },
      }
    }

    test('a conflict asked again on a lot with only a weak key goes once its amendment is stale', async (t) => {
      const lot = await withResearch(t, null, 'question', 'new_part')
      const amendment = await lot.conflict('BC547B')
      await lot.decide('new_part')
      const asked = await lot.decideAgain()
      await lot.fixture.db.pool.query(
        "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'answer_received')",
        [amendment],
      )
      // One sweep at a time: a question kept here would be searched for ever.
      assert.deepEqual(await lot.sweep(), [lot.a.id])
      assert.notStrictEqual((await lot.open())?.id, asked.id)
      assert.deepEqual(await lot.sweep(), [])
    })

    test('Check again frees a conflict asked again whose draft was renamed while InvenTree was away', async (t) => {
      const lot = await withResearch(t, 'HOUSE-10K', 'clear')
      await lot.conflict('BC547B')
      await lot.decide('new_part')
      const asked = await lot.decideAgain()
      const renameOffline = async () => {
        await lot.rename()
        await settleMatch(lot.fixture)
        assert.strictEqual((await lot.now()).state, 'unavailable')
      }
      await renameOffline()
      // Named as before, the lot holds all its question was asked with, and still can't take an answer.
      await renameOffline()
      await lot.checkAgain()
      assert.strictEqual((await lot.open())?.id, asked.id)
      assert.strictEqual((await lot.now()).state, 'question')
      await renameOffline()
      await lot.checkAgain()
      assert.notStrictEqual((await lot.open())?.id, asked.id)
      assert.notStrictEqual((await lot.now()).state, 'unavailable')
    })

    test('a conflict whose draft is renamed while its lot is searched is not left unanswerable', async (t) => {
      const lot = await withResearch(t, 'HOUSE-10K', 'clear')
      await lot.conflict('BC547B')
      await lot.rename()
      // Named back while the search runs, then renamed again before the next sweep.
      assert.include(await lot.sweep(lot.rename), lot.a.id)
      await lot.rename()
      await lot.settle()
      if (await lot.open()) {
        await lot.decide('new_part')
      }
      assert.notInclude(['question', 'unavailable'], (await lot.now()).state)
    })

    // Random orders of what makes an amendment's question on an operator lot take no answer: a
    // stale amendment, a draft renamed, InvenTree away. Whenever Check again is refused an answer
    // is taken, and no order leaves the lot searched without end or waiting on nothing.
    test(
      'in any order of events, an operator lot’s conflict takes an answer or Check again',
      { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 },
      async (t) => {
        const events = [
          'rename',
          'stale',
          'away',
          'sweep',
          'answer',
          'decideAgain',
          'check',
          'renameDuring',
        ] as const
        await check(
          'intake/operator-lot-questions',
          'one lot',
          [
            // Each lot with an order chance seldom gives it, followed by any.
            fc.constantFrom(
              {
                named: true,
                first: ['rename', 'away', 'rename', 'away', 'check'] as const,
              },
              { named: true, first: ['rename', 'renameDuring', 'rename'] as const },
              { named: false, first: ['answer', 'decideAgain', 'stale', 'sweep'] as const },
            ),
            fc.array(fc.constantFrom(...events), { minLength: 3, maxLength: 8 }),
          ],
          ({ named, first }, rest) =>
            cleanupScope(async (step) => {
              const lot = named
                ? await withResearch(step, 'HOUSE-10K', 'clear')
                : await withResearch(step, null, 'question', 'new_part')
              const amendment = await lot.conflict('BC547B')
              /** Sends a command the lot takes, or refuses because of where it stands. */
              const post = async (path: string, body: object) => {
                const sent = await matchCommand(lot.fixture, lot.batchId, path, body)
                const { code } = sent.value as { code?: string }
                const expected = ['match_waiting', 'stale_question', undefined]
                assert.include(expected, code, JSON.stringify(sent.value))
                return sent
              }
              const answered = async () => {
                const question = await lot.open()
                return question
                  ? post(`questions/${question.id}/answers`, answer(question, 'new_part'))
                  : undefined
              }
              const steps = {
                rename: lot.rename,
                renameDuring: () => lot.sweep(lot.rename),
                stale: async () => {
                  await lot.fixture.db.pool.query(
                    `INSERT INTO processing_proposal_stale(proposal_id,reason)
                     VALUES ($1,'answer_received') ON CONFLICT DO NOTHING`,
                    [amendment],
                  )
                },
                away: async () => {
                  await settleMatch(lot.fixture)
                },
                sweep: () => lot.sweep(),
                answer: answered,
                // Refused while the lot has a question open.
                decideAgain: () => post(`lots/${lot.a.id}/question`, {}),
                check: async () => {
                  const { status } = await post('checks', { lot_ids: [lot.a.id] })
                  if (status !== 202) {
                    assert.strictEqual(
                      (await answered())?.status,
                      200,
                      'neither checked again nor answered',
                    )
                  }
                },
              }
              const drained = async () => {
                for (let pass = 0; pass < 3; pass += 1) {
                  await lot.sweep()
                }
                assert.deepEqual(await lot.sweep(), [], 'a settled lot was searched again')
              }
              for (const events of [first, rest]) {
                for (const name of events) {
                  await steps[name]()
                }
                await drained()
                if ((await lot.now()).state === 'unavailable') {
                  await steps.check()
                  await drained()
                }
                assert.notStrictEqual((await lot.now()).state, 'unavailable')
                const last = await answered()
                assert.strictEqual(last?.status ?? 200, 200, JSON.stringify(last?.value))
                await drained()
                assert.isUndefined(await lot.open())
              }
            }, t),
        )
      },
    )

    test('a match note Research adds while filling an operator lot’s Part leaves the decision in force', async (t) => {
      const lot = await withResearch(t, MPN, 'question', 'fill_gaps_1')
      await lot.note({ kind: 'mpn', value: '0603-10K' })
      assert.deepEqual(await lot.settle(), ['keep'])
      assert.strictEqual((await lot.gate('images')).allowed, true)
      assert.strictEqual((await lot.gate('research')).allowed, true)
      assert.deepEqual(await lot.checkAgain(), ['keep'])
      assert.strictEqual((await lot.gate('images')).allowed, true)
    })

    test('add stock on the Part a note found for an operator lot stands when checked again, and a relink drops the note', async (t) => {
      const lot = await withResearch(t, 'HOUSE-10K', 'clear')
      await lot.note({ kind: 'ipn', value: 'RES-0144' })
      assert.deepEqual(await lot.settle(), ['question'])
      await lot.decide('add_stock_1')
      assert.strictEqual((await lot.gate('images')).allowed, true)
      const { identity } = await lot.now()
      assert.deepEqual(await lot.checkAgain(), ['keep'])
      assert.deepEqual((await lot.now()).identity, identity)
      assert.strictEqual((await lot.gate('images')).allowed, true)
      // Back on their draft, the lot is searched by what the operator confirmed alone.
      const current = (await lot.fixture.http(`/batches/${lot.batchId}`))
        .value as CaptureSnapshotDto
      const moved = await lot.fixture.http(`/batches/${lot.batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'lot', id: lot.a.id, part_subject_id: lot.part.id },
      })
      assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
      await lot.settle()
      const after = await lot.now()
      assert.strictEqual(after.identity.notes, undefined)
      assert.notInclude(JSON.stringify(after.keys), 'RES-0144')
    })
  })
})
