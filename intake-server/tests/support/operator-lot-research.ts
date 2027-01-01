import { assert } from 'vitest'
import { applyIdentifyResults, settleMatch } from './lot-pipeline.ts'
import { citations, researchOutput } from './stage-outputs.ts'
import { running, inputOf } from './stage-sessions.ts'
import type { TestHooks } from '@invimport/test-kit'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { transaction } from '#/db/database.ts'
import { RES_0144, matchFixture, operatorLots, stageJobs, answer } from './match-lots.ts'
import { edit, matchOf, openQuestion, snapshotOf } from './batch-routes.ts'

type Manifest = Awaited<ReturnType<typeof inputOf>>['manifest']

/** InvenTree's Part also has this supplier number. */
const SHOP_10K = {
  supplierParts: [{ pk: 9144, part: 144, sku: 'SHOP-10K', supplier: 9, supplier_name: 'Shop' }],
}

/** An operator lot whose question its own key opened, or that key's clear search. */
export async function researchOnOperatorLot(
  t: TestHooks,
  mpn: string | null,
  step: string,
  option?: string,
) {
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
  /** It reads this part number, and what else it's given, from the markings alone. */
  const amend = (mpn: string, manufacturer?: string, ipn?: string, alias?: string) =>
    publish((manifest) => {
      const { note: source } = citations(manifest)
      const evidence = { confidence: 'high', sources: [source] }
      const aliases = [
        ...(ipn ? [{ value: ipn, kind: 'ipn', ...evidence }] : []),
        ...(alias ? [{ value: alias, kind: 'cross_reference', ...evidence }] : []),
      ]
      return {
        ...researchOutput(a.id, manifest),
        schema_version: 'research-identity/1',
        resolution: 'resolved',
        relies_on: { fields: ['markings'], sources: [source] },
        ...{ mpn, mpn_evidence: evidence },
        ...(manufacturer ? { manufacturer, manufacturer_evidence: evidence } : {}),
        ...(aliases.length ? { aliases } : {}),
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
