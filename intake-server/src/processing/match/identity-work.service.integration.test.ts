import type { Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { applyIdentifyResults, formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { citations, researchOutput, result, tools } from '#test/support/stage-outputs.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { cleanupScope, testStep, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { matchGate } from './gate.service.ts'
import { namesCompany } from './keys.ts'
import { requestDriftedSearches } from './match.service.ts'
import { matchSearch } from './search.service.ts'
import { settlePendingSearches } from './settle.service.ts'
import { decodeIdentity, operatorKeysOf, readMatch } from './state.service.ts'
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

/** InvenTree's Part also has this supplier number. */
const SHOP_10K = {
  supplierParts: [{ pk: 9144, part: 144, sku: 'SHOP-10K', supplier: 9, supplier_name: 'Shop' }],
}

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
      const { fixture, reader, fake } = await matchFixture(t, { ...RES_0144, ...SHOP_10K })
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
        const token = await running(fixture, job.attemptId)
        // A session that outlived its lot's identity reads the new one before it publishes.
        const inbox = (await session.read_inbox(token, { after_seq: '0' })) as {
          result: { read_token?: string }
        }
        if (inbox.result.read_token) {
          const { read_token } = inbox.result
          await session.read_inbox(token, { after_seq: '0', read_token })
        }
        const published = await session.propose(token, { proposal: output(manifest) })
        assert.ok(published.result.ok, JSON.stringify(published.result))
        return String(published.result.id)
      }
      const apply = () => applyIdentifyResults(fixture)
      /** It gives a match note naming the part number, and Match applies it if it still can. */
      const offerNote = async (key: { kind: string; value: string }) => {
        await publish((manifest) =>
          researchOutput(a.id, manifest, {
            match_notes: [{ kind: 'alias', text: 'Cross-reference', key }],
          }),
        )
        return apply()
      }
      const note = async (key: { kind: string; value: string }) =>
        assert.deepEqual(await offerNote(key), ['merged'])
      /** It reads this part number, and its maker and IPN when given them, from the markings alone. */
      const amend = (mpn: string, manufacturer?: string, ipn?: string) =>
        publish((manifest) => {
          const { note: source } = citations(manifest)
          const evidence = { confidence: 'high', sources: [source] }
          return {
            ...researchOutput(a.id, manifest),
            schema_version: 'research-identity/1',
            resolution: 'resolved',
            relies_on: { fields: ['markings'], sources: [source] },
            ...{ mpn, mpn_evidence: evidence },
            ...(manufacturer ? { manufacturer, manufacturer_evidence: evidence } : {}),
            ...(ipn ? { aliases: [{ value: ipn, kind: 'ipn', ...evidence }] } : {}),
          }
        })
      /** It reads another part number than the lot's, which Match asks about. */
      const conflict = async (mpn: string) => {
        const id = await amend(mpn)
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
        ...{ amend, apply, conflict, decideAgain, open, sweep, rename, offerNote },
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
        const EVENTS = [
          'rename',
          'stale',
          'away',
          'sweep',
          'answer',
          'decideAgain',
          'check',
          'renameDuring',
        ] as const
        const run = (named: boolean, order: readonly (typeof EVENTS)[number][]) =>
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
            for (const name of order) {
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
          }, t)
        // Orders chance seldom gives.
        const known = [
          [true, ['rename', 'away', 'rename', 'away', 'check']],
          [true, ['rename', 'renameDuring', 'rename']],
          [false, ['answer', 'decideAgain', 'stale', 'sweep']],
        ] as const
        for (const [named, order] of known) {
          await testStep(t, order.join(', '), () => run(named, order))
        }
        await check(
          'intake/operator-lot-questions',
          'one lot',
          [fc.boolean(), fc.array(fc.constantFrom(...EVENTS), { minLength: 3, maxLength: 10 })],
          run,
        )
      },
    )

    describe('decided again as New Part', () => {
      const goesStale = (fixture: { db: { pool: Pool } }, proposalId: string) =>
        fixture.db.pool.query(
          "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'answer_received')",
          [proposalId],
        )

      /** An operator lot moved off an existing Part by that decision, and ways to fill its new draft. */
      async function movedLot(t: TestHooks) {
        const lot = await withResearch(t, MPN, 'question', 'add_stock_1')
        const { fixture, batchId, a, part } = lot
        const first = (await snapshotOf(fixture, batchId)).parts.find(({ id }) => id === part.id)!
        assert.ok(first.choice.mode === 'create')
        const { spec } = first.choice
        const at = fixture.config.targetContextId
        const shop = {
          observation_id: randomUUID(),
          target_context_id: at,
          model: 'company',
          pk: '9',
        }
        await fixture.db.pool.query(
          `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
           VALUES ($1,$2,$3,$4,'company','9','Shop',now(),$5)`,
          [
            ...[shop.observation_id, batchId, fixture.config.targetId, at],
            { kind: 'company', manufacturer: false, supplier: true },
          ],
        )
        await lot.decideAgain()
        await lot.decide('new_part')
        /** The manufacturers drafted so far, by name. */
        const makers = new Map<string, string>()
        const partOf = async () =>
          (await snapshotOf(fixture, batchId)).lots.find(({ id }) => id === a.id)!.part_subject_id!
        return {
          ...lot,
          /** Gives the lot's draft this name, MPN and SKU, by InvenTree's maker or a drafted one. */
          draft: async (
            name: string,
            mpn: string | null,
            { by, sku }: { by?: string; sku?: string } = {},
          ) => {
            let { company } = spec.manufacturer!
            if (by && !makers.has(by)) {
              const id = randomUUID()
              const drafts = [{ draft_id: id, kind: 'manufacturer', value: { name: by } }]
              await edit(fixture, batchId, { kind: 'catalogue_draft', op: 'create', drafts })
              makers.set(by, id)
            }
            if (by) {
              company = { draft_id: makers.get(by)!, kind: 'manufacturer' }
            }
            const manufacturer = mpn === null ? null : { company, mpn }
            await edit(fixture, batchId, {
              kind: 'part',
              id: await partOf(),
              choice: {
                mode: 'create',
                spec: {
                  ...spec,
                  name,
                  manufacturer,
                  supplier: sku ? { company: shop, sku } : null,
                },
              },
            })
          },
          /** Clears everything the lot's draft gives. */
          empty: async () => {
            const choice = { mode: 'unset' }
            await edit(fixture, batchId, { kind: 'part', id: await partOf(), choice })
          },
          /** The operator moves it to another empty draft. */
          moveAway: async (label: string) => {
            await edit(fixture, batchId, { kind: 'add_part', label })
            const { parts } = await snapshotOf(fixture, batchId)
            const { id } = parts.find((item) => item.label === label)!
            await edit(fixture, batchId, { kind: 'lot', id: a.id, part_subject_id: id })
          },
          /** Whether its Part is one InvenTree has. */
          targeted: async () => {
            const id = await partOf()
            const { parts } = await snapshotOf(fixture, batchId)
            return parts.find((item) => item.id === id)!.choice.mode === 'set'
          },
          /** The identifiers Match holds as the operator's own, but for the names its draft gives. */
          given: () =>
            transaction(fixture.db.pool, async (client) => {
              const row = (await readMatch(client, a.id))!
              const keys = await operatorKeysOf(client, a.id, decodeIdentity(row))
              return keys.flatMap((key) => {
                if (key.kind === 'sku') {
                  return [`${key.supplier} (${key.supplier_pk}) ${key.sku}`]
                }
                assert.ok(key.kind === 'mpn', JSON.stringify(key))
                const named = !namesCompany(key) && ['A resistor', 'Renamed'].includes(key.mpn)
                return named ? [] : [`${key.manufacturer} ${key.mpn}`]
              })
            }),
          mpns: async () =>
            (await lot.now()).keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : [])),
        }
      }

      test('keeps the operator’s identifiers and the decision, whatever else is edited', async (t) => {
        const lot = await movedLot(t)
        const stands = async () => {
          assert.deepEqual(await lot.mpns(), [MPN])
          assert.strictEqual((await lot.now()).identity_revision, '1')
          assert.deepEqual((await lot.now()).outcome?.basis, {
            kind: 'decision',
            decision: 'new_part',
          })
          assert.isUndefined(await lot.open())
        }
        await edit(lot.fixture, lot.batchId, { kind: 'add_part', label: 'Another' })
        await lot.sweep()
        await stands()
        assert.deepEqual(await lot.checkAgain(), ['keep'])
        await stands()
        // Naming the new Part gives it no identifier.
        await lot.draft('A resistor', null)
        await lot.sweep()
        await stands()
      })

      test('asks before Research replaces them, even after Research has read the same one', async (t) => {
        const lot = await movedLot(t)
        await lot.amend(MPN)
        assert.deepEqual(await lot.apply(), ['merged'])
        await lot.settle()
        await lot.decide('new_part')
        await lot.conflict(`${MPN}-T5`)
        const question = (await lot.open())!
        assert.strictEqual(question.kind, 'conflict')
        // The question names it once, though the operator and Research both gave it.
        const [, named] = /the identity so far is ([^.]*)\./.exec(JSON.stringify(question))!
        assert.lengthOf(named!.split(MPN), 2, named)
        assert.deepEqual([...new Set(await lot.mpns())], [MPN])
      })

      /** What each event leaves: whose identifiers, whether New Part stands, and Research's findings. */
      const CELLS = {
        'the operator, kept from before': {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'Yageo RC0603FR-0710KL | stands | none',
          'take back': 'Yageo RC0603FR-0710KL | stands | none',
          'keep name': 'Yageo RC0603FR-0710KL | stands | none',
          rename: 'Yageo RC0603FR-0710KL | stands | none',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | asks unresolved | none',
          'decide again': 'Yageo RC0603FR-0710KL | stands | none',
          closer: 'Yageo RC0603FR-0710KL | asks conflict | none',
          stale: 'Yageo RC0603FR-0710KL | stands | none',
        },
        'the operator, on the draft, by a drafted maker': {
          type: 'New Maker NM-10K + Shop (9) SHOP-22K | lapses | none',
          confirm: 'New Maker NM-10K | stands | none',
          'take back': 'nobody | asks unresolved | none',
          'keep name': 'nobody | asks unresolved | none',
          rename: 'New Maker NM-10K | stands | none',
          replace: 'New Maker OTHER-1 | lapses | none',
          move: 'nobody | asks unresolved | none',
          'decide again': 'New Maker NM-10K | stands | none',
          closer: 'New Maker NM-10K | asks conflict | none',
          stale: 'New Maker NM-10K | stands | none',
        },
        'the operator, on the draft': {
          type: 'Yageo RC0603FR-0710KL + Shop (9) SHOP-22K | asks candidates | none',
          confirm: 'Yageo RC0603FR-0710KL | stands | none',
          'take back': 'nobody | asks unresolved | none',
          'keep name': 'nobody | asks unresolved | none',
          rename: 'Yageo RC0603FR-0710KL | stands | none',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | asks unresolved | none',
          'decide again': 'Yageo RC0603FR-0710KL | stands | none',
          closer: 'Yageo RC0603FR-0710KL | asks conflict | none',
          stale: 'Yageo RC0603FR-0710KL | stands | none',
        },
        'Research, by a drafted maker': {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'New Maker NM-10K | stands | kept',
          'take back': 'nobody | stands | kept',
          'keep name': 'nobody | lapses | kept',
          rename: 'nobody | lapses | kept',
          replace: 'New Maker OTHER-1 | lapses | none',
          move: 'nobody | stands | kept',
          'decide again': 'nobody | stands | kept',
          closer: 'nobody | lapses | kept',
          stale: 'nobody | asks unresolved | none',
        },
        Research: {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'Yageo RC0603FR-0710KL | asks candidates | kept',
          'take back': 'nobody | stands | kept',
          'keep name': 'nobody | asks candidates | kept',
          rename: 'nobody | asks candidates | kept',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | stands | kept',
          'decide again': 'nobody | stands | kept',
          closer: 'nobody | asks candidates | kept',
          stale: 'nobody | asks unresolved | none',
        },
        'both, the operator’s kept from before': {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'Yageo RC0603FR-0710KL | stands | kept',
          'take back': 'Yageo RC0603FR-0710KL | stands | kept',
          'keep name': 'Yageo RC0603FR-0710KL | stands | kept',
          rename: 'Yageo RC0603FR-0710KL | stands | kept',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | asks candidates | kept',
          'decide again': 'Yageo RC0603FR-0710KL | stands | kept',
          closer: 'Yageo RC0603FR-0710KL | asks conflict | kept',
          stale: 'Yageo RC0603FR-0710KL | asks candidates | none',
        },
        'both, by a drafted maker': {
          type: 'New Maker NM-10K + Shop (9) SHOP-22K | lapses | none',
          confirm: 'New Maker NM-10K | stands | kept',
          'take back': 'nobody | stands | kept',
          'keep name': 'nobody | lapses | kept',
          rename: 'New Maker NM-10K | stands | kept',
          replace: 'New Maker OTHER-1 | lapses | none',
          move: 'nobody | stands | kept',
          'decide again': 'New Maker NM-10K | stands | kept',
          closer: 'New Maker NM-10K | lapses | kept',
          stale: 'New Maker NM-10K | lapses | none',
        },
        both: {
          type: 'Yageo RC0603FR-0710KL + Shop (9) SHOP-22K | asks candidates | none',
          confirm: 'Yageo RC0603FR-0710KL | stands | kept',
          'take back': 'nobody | asks candidates | kept',
          'keep name': 'nobody | asks candidates | kept',
          rename: 'Yageo RC0603FR-0710KL | stands | kept',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | asks candidates | kept',
          'decide again': 'Yageo RC0603FR-0710KL | stands | kept',
          closer: 'Yageo RC0603FR-0710KL | asks conflict | kept',
          stale: 'Yageo RC0603FR-0710KL | asks candidates | none',
        },
        'Research, on a draft with a name': {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'Yageo RC0603FR-0710KL | asks candidates | kept',
          'take back': 'nobody | asks candidates | kept',
          'keep name': 'nobody | stands | kept',
          rename: 'nobody | asks candidates | kept',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | asks candidates | kept',
          'decide again': 'nobody | stands | kept',
          closer: 'nobody | asks candidates | kept',
          stale: 'nobody | asks unresolved | none',
        },
        nobody: {
          type: 'Shop (9) SHOP-22K | lapses | none',
          confirm: 'Yageo RC0603FR-0710KL | asks candidates | none',
          'take back': 'nobody | stands | none',
          'keep name': 'nobody | asks unresolved | none',
          rename: 'nobody | asks unresolved | none',
          replace: 'Yageo OTHER-1 | lapses | none',
          move: 'nobody | stands | none',
          'decide again': 'nobody | stands | none',
          closer: 'nobody | lapses | none',
          stale: 'nobody | stands | none',
        },
      } as const

      for (const [holder, cells] of Object.entries(CELLS)) {
        test(
          `what each event leaves of identifiers held by ${holder}`,
          { timeout: 300_000 },
          async (t) => {
            const left: Record<string, string> = {}
            const leaves = (event: string) =>
              cleanupScope(async (step) => {
                const lot = await movedLot(step)
                const drafted = holder.includes('drafted maker')
                const [mpn, by] = drafted ? ['NM-10K', 'New Maker'] : [MPN, undefined]
                const kept = holder.includes('kept from before')
                const onDraft = !kept && /^(the operator|both)/.test(holder)
                if (onDraft) {
                  await lot.draft('A resistor', mpn, { by })
                } else if (!kept) {
                  await lot.moveAway('Elsewhere')
                }
                const decided = async () => {
                  await lot.sweep()
                  await lot.settle()
                  if ((await lot.now()).state !== 'decided') {
                    if (!(await lot.open())) {
                      await lot.decideAgain()
                    }
                    await lot.decide('new_part')
                  }
                }
                await decided()
                let read: string | undefined
                if (/^(both|Research)/.test(holder)) {
                  read = await lot.amend(mpn, by ?? 'Yageo', 'IPN-9')
                  assert.deepEqual(await lot.apply(), ['merged'])
                  await decided()
                }
                if (holder.includes('with a name')) {
                  await lot.draft('A resistor', null)
                  await decided()
                }
                const events: Record<string, () => Promise<unknown>> = {
                  type: () =>
                    lot.draft('A resistor', onDraft ? mpn : null, { by, sku: 'SHOP-22K' }),
                  confirm: () => lot.draft('A resistor', mpn, { by }),
                  'take back': lot.empty,
                  'keep name': () => lot.draft('A resistor', null),
                  rename: () => lot.draft('Renamed', onDraft ? mpn : null, { by }),
                  replace: () => lot.draft('A resistor', 'OTHER-1', { by }),
                  move: () => lot.moveAway('Another'),
                  'decide again': async () => {
                    await lot.decideAgain()
                    await lot.decide('new_part')
                    await edit(lot.fixture, lot.batchId, { kind: 'add_part', label: 'Unrelated' })
                  },
                  closer: async () => {
                    await lot.amend(`${mpn}-T5`, by ?? 'Yageo')
                    await lot.apply()
                  },
                  stale: async () => {
                    if (read) {
                      await goesStale(lot.fixture, read)
                    }
                  },
                }
                await events[event]!()
                await lot.sweep()
                await lot.settle()
                const { state, keys } = await lot.now()
                const question = await lot.open()
                left[event] = [
                  (await lot.given()).join(' + ') || 'nobody',
                  question ? `asks ${question.kind}` : state === 'decided' ? 'stands' : 'lapses',
                  JSON.stringify(keys).includes('IPN-9') ? 'kept' : 'none',
                ].join(' | ')
              }, t)
            // Each has a lot and a database of its own.
            const events = Object.keys(cells)
            for (const some of [events.slice(0, 5), events.slice(5)]) {
              await Promise.all(some.map(leaves))
            }
            assert.deepEqual(left, { ...cells })
          },
        )
      }

      describe('an MPN the operator takes back, which Research read too', () => {
        /** A lot whose draft gave that MPN by a drafted maker, and has been cleared since. */
        async function takenBack(t: TestHooks) {
          const lot = await movedLot(t)
          await lot.draft('A resistor', 'NM-10K', { by: 'New Maker' })
          await lot.sweep()
          const read = await lot.amend('NM-10K', 'New Maker')
          assert.deepEqual(await lot.apply(), ['merged'])
          await lot.settle()
          await lot.decideAgain()
          await lot.decide('new_part')
          await lot.empty()
          await lot.sweep()
          assert.deepEqual(await lot.given(), [])
          return { ...lot, read }
        }

        test('stays as Research’s own, which it can refine, and the decision stands', async (t) => {
          const lot = await takenBack(t)
          assert.strictEqual((await lot.now()).state, 'decided')
          assert.deepEqual(await lot.mpns(), ['NM-10K'])
          await lot.amend('NM-10K-T5', 'New Maker')
          assert.deepEqual(await lot.apply(), ['merged'])
          await lot.settle()
          assert.include(await lot.mpns(), 'NM-10K-T5')
          assert.deepEqual(await lot.given(), [])
        })

        test('is nobody’s once the lot is moved and Research’s reading goes stale', async (t) => {
          const lot = await takenBack(t)
          await lot.moveAway('Another')
          await lot.sweep()
          await goesStale(lot.fixture, lot.read)
          await lot.sweep()
          assert.deepEqual(await lot.mpns(), [])
          assert.deepEqual(await lot.given(), [])
        })
      })

      test('a part number Research notes never becomes the operator’s, and the decision stays', async (t) => {
        const lot = await movedLot(t)
        await lot.note({ kind: 'mpn', value: 'NOTE-10K' })
        await lot.settle()
        if (await lot.open()) {
          await lot.decide('new_part')
        }
        await lot.decideAgain()
        await lot.decide('new_part')
        const stands = async () => {
          assert.deepEqual(await lot.given(), [`Yageo ${MPN}`])
          const { state, outcome } = await lot.now()
          assert.strictEqual(state, 'decided')
          assert.deepEqual(outcome?.basis, { kind: 'decision', decision: 'new_part' })
        }
        await stands()
        await lot.draft('A resistor', null)
        await lot.sweep()
        await stands()
        await lot.checkAgain()
        await stands()
      })

      test('a made-up SKU on its new Part, kept or cleared, leaves the operator’s identifiers', async (t) => {
        const lot = await movedLot(t)
        for (const sku of ['NO-SKU-1A2B3C4D', undefined]) {
          await lot.draft('A resistor', null, { sku })
          await lot.sweep()
          assert.deepEqual(await lot.mpns(), [MPN], String(sku))
          assert.strictEqual((await lot.now()).state, 'decided')
        }
      })

      test('keeps a supplier’s number, alone or beside an MPN, until its new Part gives another', async (t) => {
        for (const mpn of [null, MPN]) {
          await testStep(t, mpn ?? 'SKU only', async (step) => {
            const lot = await movedLot(step)
            await lot.draft('A resistor', mpn, { sku: 'SHOP-10K' })
            await lot.sweep()
            await lot.settle()
            await lot.decide('add_stock_1')
            await lot.decideAgain()
            await lot.decide('new_part')
            assert.isFalse(await lot.targeted())
            const both = [...(mpn ? [`Yageo ${mpn}`] : []), 'Shop (9) SHOP-10K']
            for (const clear of [() => lot.draft('A resistor', null), lot.empty]) {
              await clear()
              await lot.sweep()
              assert.deepEqual(await lot.given(), both)
              assert.strictEqual((await lot.now()).state, 'decided')
            }
            await lot.draft('A resistor', null, { sku: 'SHOP-22K' })
            await lot.sweep()
            assert.deepEqual(await lot.given(), ['Shop (9) SHOP-22K'])
            await lot.draft('A resistor', null)
            await lot.sweep()
            assert.deepEqual(await lot.given(), [])
          })
        }
      })

      test('has the identifiers of its new Part once that gives one, and none once they are cleared', async (t) => {
        const lot = await movedLot(t)
        await lot.draft('A resistor', 'RC0603JR-0710KL')
        await lot.sweep()
        assert.deepEqual(await lot.mpns(), ['RC0603JR-0710KL'])
        await lot.draft('A resistor', null)
        await lot.sweep()
        assert.deepEqual(await lot.mpns(), ['A resistor'])
      })

      test('a name its draft gave goes with that draft’s fields, decided or not', async (t) => {
        for (const option of [undefined, 'new_part']) {
          await testStep(t, option ?? 'not decided', async (step) => {
            const lot = await withResearch(step, null, 'question', option)
            const { fixture, batchId, a } = lot
            assert.lengthOf((await lot.now()).keys, 1)
            const { lots } = await snapshotOf(fixture, batchId)
            const id = lots.find((item) => item.id === a.id)!.part_subject_id!
            await edit(fixture, batchId, { kind: 'part', id, choice: { mode: 'unset' } })
            await lot.sweep()
            assert.deepEqual((await lot.now()).keys, [])
          })
        }
      })

      test('has none of them once the operator moves it to another empty draft', async (t) => {
        const lot = await movedLot(t)
        await lot.moveAway('Another')
        await lot.sweep()
        assert.deepEqual(await lot.mpns(), [])
        assert.strictEqual((await lot.open())?.kind, 'unresolved')
      })

      // Random orders of the decisions, edits, moves and Research's outputs that decide whose
      // identifiers the lot has, each settled or not before the next: once it settles, they are the
      // last ones the operator gave it, never Research's, and it asks before it reads a closer one.
      test(
        'in any order, the lot’s identifiers are the last the operator gave it',
        { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 },
        async (t) => {
          const EVENTS = [
            'addStock',
            'newPart',
            'give',
            'giveDrafted',
            'supply',
            'giveBoth',
            'clear',
            'madeUp',
            'empty',
            'move',
            'note',
            'repeat',
            'read',
            'confirm',
            'closer',
            'edit',
            'check',
          ] as const
          type Event = (typeof EVENTS)[number]
          /** Each event, and whether its search settles before the next one. */
          const run = (order: readonly (readonly [Event, boolean])[], all = false) =>
            cleanupScope(async (step) => {
              const lot = await movedLot(step)
              const { fixture, batchId } = lot
              /** What the operator last gave the lot, and whether its draft was ever given one. */
              let own: string | null = MPN
              let sku: string | null = null
              let maker = 'Yageo'
              let given = false
              let repeated = ''
              /** What Research last read, and the IPN only it gave. */
              let reading: { mpn: string; maker: string; ipn: string } | undefined
              let count = 0
              const owned = () => [
                ...(own === null ? [] : [`${maker} ${own}`]),
                ...(sku === null ? [] : [`Shop (9) ${sku}`]),
              ]
              const onDraft = async () => !(await lot.targeted())
              const found = async () =>
                !!reading && JSON.stringify((await lot.now()).keys).includes(reading.ipn)
              /** Whether the operator gives nothing but what Research read. */
              const sameAsRead = () =>
                sku === null && (own === null || (own === reading?.mpn && maker === reading.maker))
              const readAs = async (mpn: string, by: string) => {
                reading = { mpn, maker: by, ipn: `IPN-${count}X` }
                await lot.amend(mpn, by, reading.ipn)
                return lot.apply()
              }
              const settled = async () => {
                await lot.sweep()
                await lot.settle()
              }
              /** Asks the lot's question, if it isn't open, and answers it where it offers this. */
              const decide = async (option: string) => {
                await settled()
                const question = (await lot.open()) ?? (await lot.decideAgain())
                const offered = question.steps.flatMap(({ answer: asked }) =>
                  asked.kind === 'choice' ? asked.options.map(({ id }) => id) : [],
                )
                const possible = offered.includes(option)
                await lot.decide(possible ? option : 'new_part')
                return possible
              }
              const steps = {
                addStock: async () => {
                  const draft = await onDraft()
                  given = (await decide('add_stock_1')) ? false : draft && given
                },
                newPart: async () => {
                  const draft = await onDraft()
                  await decide('new_part')
                  given = draft && given
                },
                give: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  // Every other one is the MPN InvenTree has, so add stock can be offered again.
                  own = count % 2 ? MPN : `RC0603-${count}`
                  ;[given, maker, sku] = [true, 'Yageo', null]
                  await lot.draft('A resistor', own)
                },
                giveDrafted: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  own = `NM-${count}`
                  ;[given, maker, sku] = [true, `New Maker ${count}`, null]
                  await lot.draft('A resistor', own, { by: maker })
                },
                supply: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  // As above, every other one is InvenTree's.
                  sku = count % 2 ? 'SHOP-10K' : `SHOP-${count}`
                  ;[given, own] = [true, null]
                  await lot.draft('A resistor', null, { sku })
                },
                giveBoth: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  sku = `SHOP-${count}`
                  ;[given, own, maker] = [true, MPN, 'Yageo']
                  await lot.draft('A resistor', own, { sku })
                },
                clear: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  ;[own, sku] = given ? [null, null] : [own, sku]
                  await lot.draft('A resistor', null)
                },
                // A made-up SKU is no identifier, so it clears one it replaces and gives none.
                madeUp: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  ;[own, sku] = given ? [null, null] : [own, sku]
                  await lot.draft('A resistor', null, { sku: 'NO-SKU-1A2B3C4D' })
                },
                empty: async () => {
                  if (!(await onDraft())) {
                    return false
                  }
                  ;[own, sku] = given ? [null, null] : [own, sku]
                  await lot.empty()
                },
                move: async () => {
                  await lot.moveAway(`Another ${count}`)
                  ;[own, sku, given] = [null, null, false]
                },
                note: async () => {
                  if (!(await lot.gate('research')).allowed) {
                    return false
                  }
                  await lot.offerNote({ kind: 'mpn', value: `NOTE-${count}` })
                },
                repeat: async () => {
                  if (own === null || !(await lot.gate('research')).allowed) {
                    return false
                  }
                  assert.deepEqual(await readAs(own, maker), ['merged'])
                  repeated = owned().join()
                },
                // Research reads one where the operator gave none. It asks first if the draft has a name.
                read: async () => {
                  if (owned().length || !(await lot.gate('research')).allowed) {
                    return false
                  }
                  const by = count % 2 ? 'Yageo' : `New Maker ${count}`
                  await readAs(`READ-${count}`, by)
                },
                confirm: async () => {
                  if (!reading || !(await onDraft())) {
                    return false
                  }
                  ;[given, own, maker, sku] = [true, reading.mpn, reading.maker, null]
                  repeated = owned().join()
                  await lot.draft('A resistor', own, maker === 'Yageo' ? {} : { by: maker })
                },
                closer: async () => {
                  const from = own === null ? reading : { mpn: own, maker }
                  // TODO(#1831): once repeated, a drafted maker's MPN is replaced with no question.
                  const unprotected = maker !== 'Yageo' && repeated === owned().join()
                  const known = own === null ? await found() : !unprotected
                  if (!from || !known || !(await lot.gate('research')).allowed) {
                    return false
                  }
                  await lot.amend(`${from.mpn}-T5`, from.maker)
                  const asks = own !== null || sku !== null
                  assert.deepEqual(await lot.apply(), [asks ? 'question' : 'merged'])
                },
                edit: () =>
                  edit(fixture, batchId, { kind: 'add_part', label: `Unrelated ${count}` }),
                // A conflict Research opened waits for its answer, not for another search.
                check: async () => {
                  if ((await lot.open())?.kind !== 'conflict') {
                    await lot.checkAgain()
                  }
                },
              }
              for (const [name, settles] of [...order, ['edit', true] as const]) {
                count += 1
                const before = owned().join()
                const held =
                  sameAsRead() && (await lot.now()).state !== 'searching' && (await found())
                const acted = await steps[name]()
                assert.isFalse(all && acted === false, `${count}: ${name} did nothing`)
                if (!settles) {
                  // The next event finds this one's search still to run.
                  if (owned().join() !== before) {
                    assert.strictEqual((await lot.now()).state, 'searching', `${count}: ${name}`)
                  }
                  continue
                }
                await settled()
                assert.deepEqual(await lot.given(), owned(), `${count}: ${name}`)
                // Who gives an identifier can change, and what Research found stays.
                if (held && sameAsRead() && ['confirm', 'clear', 'empty', 'move'].includes(name)) {
                  assert.isTrue(await found(), `${count}: ${name} lost what Research found`)
                }
                assert.deepEqual(await lot.sweep(), [], `${count}: searched again after ${name}`)
              }
            }, t)
          // Orders chance seldom gives.
          for (const [order, settles] of [
            [['edit', 'clear', 'addStock', 'newPart', 'edit'], true],
            [['give', 'clear', 'edit', 'give', 'addStock', 'note', 'newPart', 'check'], true],
            [['give', 'clear', 'newPart', 'check', 'edit'], false],
            [['madeUp', 'clear', 'addStock', 'newPart', 'madeUp', 'empty'], true],
            [['repeat', 'newPart', 'closer', 'newPart'], true],
            [['giveDrafted', 'closer', 'empty', 'addStock', 'newPart'], true],
            [['give', 'giveDrafted', 'clear', 'give', 'empty', 'edit'], false],
            [['supply', 'addStock', 'newPart', 'clear', 'madeUp', 'supply', 'empty'], true],
            [['giveBoth', 'addStock', 'newPart', 'empty', 'edit', 'giveBoth', 'clear'], true],
            [['supply', 'empty', 'newPart', 'note'], true],
            [['giveDrafted', 'repeat', 'empty', 'move', 'edit', 'newPart', 'closer'], true],
            [['giveDrafted', 'repeat', 'empty', 'newPart', 'giveDrafted', 'closer'], true],
            [['move', 'newPart', 'read', 'confirm', 'empty', 'confirm', 'clear', 'move'], true],
            [['move', 'newPart', 'read', 'newPart', 'confirm', 'empty', 'closer'], true],
          ] as [Event[], boolean][]) {
            await testStep(t, order.join(', '), () =>
              run(
                order.map((name) => [name, settles]),
                true,
              ),
            )
          }
          await check(
            'intake/operator-identifiers',
            'one lot',
            [
              fc.array(fc.tuple(fc.constantFrom(...EVENTS), fc.constantFrom(true, true, false)), {
                minLength: 4,
                maxLength: 10,
              }),
            ],
            (order) => run(order),
          )
        },
      )
    })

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
