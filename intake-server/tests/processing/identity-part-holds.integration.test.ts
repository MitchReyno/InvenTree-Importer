import { useSystemClock } from '#test/support/clocks.ts'
// REPRODUCTION (BI-072 PR-B, undecided): the changes that make Research's part of a lot's Match
// identity stale while Examine's identity stands, whether Match then holds the lot, and what
// clears it. Each case pins today's behaviour, wanted or not; a fix changes the ones marked HELD.
import { assert, describe, test, type TestContext } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { decodeIdentity, readMatch } from '#/processing/match/state.service.ts'
import { currentLotFacts } from '#/processing/stable-identity.service.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { citations, edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'

useSystemClock()

const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'

/** What a Research output relies on beside its note and pinned identity. */
interface Reliance {
  fields?: string[]
  /** The lot's observation, as Capture has it now. */
  observation?: boolean
  proposals?: string[]
}

/** A lot Research has identified and is researching in full, with Match clear. */
async function researched(t: TestContext, amendmentRests: Reliance = {}) {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  const fake = await inventoryFake(pool)
  testCleanup(t).after(() => fake.close())
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  const reader = matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
  const session = tools(batch)
  const lotOf = (snapshot: CaptureSnapshotDto) =>
    snapshot.lots.find((item) => item.origin === 'agent' && !item.retired)!
  const lotNow = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = lotOf(snapshot)
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    return {
      snapshot,
      lot,
      observation,
      reading,
      cited: { ...reading, revision: observation.revision },
    }
  }
  const lotId = (await lotNow()).lot.id
  const job = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
  const { manifest } = await inputOf(fixture, job.attempt_id)
  const { note } = citations(manifest)
  const researcher = await running(fixture, job.attempt_id)

  const researchOutput = async (kind: string, rests: Reliance, values: object) => {
    const { cited } = await lotNow()
    return result(
      session.propose(researcher, {
        proposal: {
          schema_version: kind,
          subject_id: lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: {
            fields: rests.fields ?? ['identity'],
            sources: [
              note,
              ...manifest.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.proposals ?? []).map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.observation ? [cited] : []),
            ],
          },
          ...values,
        },
      }),
    )
  }
  const evidence = { confidence: 'high', sources: [note] }
  const amend = (rests: Reliance = {}) =>
    researchOutput('research-identity/1', rests, {
      resolution: 'resolved',
      mpn: '1N4148W-7-F',
      mpn_evidence: evidence,
      manufacturer: 'Diodes',
      manufacturer_evidence: evidence,
    })
  const research = (rests: Reliance = {}) => researchOutput('research/1', rests, {})
  const noted = (rests: Reliance = {}) =>
    researchOutput('research/1', rests, {
      match_notes: [
        { kind: 'alias', text: 'Cross-reference', key: { kind: 'mpn', value: '1N914' } },
      ],
    })
  const applied = () => applyPendingIdentityWork(fixture.writer.pool, fixture.config)
  const settle = () => settleMatch(fixture, reader)
  const acknowledge = async () => {
    const page = await result(session.read_inbox(researcher, { after_seq: '0' }))
    assert.ok(page.ok && page.read_token, JSON.stringify(page))
    await result(session.read_inbox(researcher, { after_seq: '0', read_token: page.read_token }))
  }
  const ok = (stored: { ok: boolean; id?: unknown }) => {
    assert.strictEqual(stored.ok, true, JSON.stringify(stored))
    return String(stored.id)
  }

  const amendment = ok(await amend(amendmentRests))
  assert.deepEqual(await applied(), ['merged'])
  assert.deepEqual(await settle(), ['clear'])
  await acknowledge()

  const merge = async (stored: Awaited<ReturnType<typeof noted>>) => {
    const id = ok(stored)
    assert.deepEqual(await applied(), ['merged'])
    assert.deepEqual(await settle(), ['keep'])
    return id
  }
  const leadPublishes = async (kind: 'facts' | 'identity', quantity = '500') => {
    const { lot, observation, reading, cited } = await lotNow()
    const lead = citations((await inputOf(fixture, batch.leadAttempt)).manifest).note
    const set = { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version }
    const base = { subject_id: lot.id, summary: 'As examined.', sources: [lead] }
    return ok(
      await result(
        session.propose(await running(fixture, batch.leadAttempt), {
          proposal:
            kind === 'facts'
              ? {
                  schema_version: 'examine-facts/1',
                  ...base,
                  relies_on: { fields: ['quantity'], sources: [lead, set, cited] },
                  quantity: {
                    value: quantity,
                    basis: 'Counted.',
                    confidence: 'high',
                    sources: [reading],
                  },
                }
              : {
                  schema_version: 'examine-identity/2',
                  ...base,
                  relies_on: { fields: ['identity'], sources: [lead, set, cited] },
                  markings: [{ observation_id: observation.id, text: ['TK-1N4148'] }],
                  candidates: [],
                },
        }),
      ),
    )
  }
  const correctCount = async (visible_count: number) => {
    const { observation } = await lotNow()
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      visible_count,
    })
  }
  const setQuantity = (value: string) =>
    edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } })
  const gate = async () => {
    const now = await transaction(pool, (client) => matchGate(client, lotId, 'images'))
    return now.allowed ? 'allowed' : now.reason
  }
  const staleReason = async (id: string) =>
    (
      await pool.query<{ reason: string }>(
        'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
        [id],
      )
    ).rows[0]?.reason ?? null
  const reasonsTo = async (lineage: string) =>
    (
      await pool.query<{ reason: string }>(
        `SELECT payload->>'reason' AS reason FROM agent_session_inbox
         WHERE session_lineage_id=$1 AND kind='revision' ORDER BY seq`,
        [lineage],
      )
    ).rows.map((row) => row.reason)

  /** What a change left: the hold, who was told, and which attempts to clear it work. */
  const after = async (what: string, change: () => Promise<unknown>) => {
    const examined = await transaction(pool, async (client) => {
      const identity = decodeIdentity((await readMatch(client, lotId))!)
      return identity.kind === 'examine' ? identity.proposal_id : ''
    })
    const before = [await reasonsTo(batch.leadJob), await reasonsTo(job.job_id)]
    await change()
    const seen: Record<string, unknown> = {
      gate: await gate(),
      identity: await staleReason(examined),
      lead: (await reasonsTo(batch.leadJob)).slice(before[0].length),
      research: (await reasonsTo(job.job_id)).slice(before[1].length),
    }
    if (seen.gate !== 'allowed') {
      const again = await research()
      seen.republish = again.ok ? 'stored' : `${again.error}: ${again.message}`
      await leadPublishes('facts', '490')
      seen.afterFacts = await gate()
      const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lotId] })
      seen.afterCheckAgain = `${checked.status} ${(await settle()).join()} ${await gate()}`
      const amended = await amend()
      seen.afterAmendment = amended.ok
        ? `${(await applied()).join()} ${(await settle()).join()} ${await gate()}`
        : `${amended.error}: ${amended.message}`
      if ((await gate()) !== 'allowed') {
        await leadPublishes('identity')
        const settled = (await settle()).join()
        const now = await transaction(pool, (client) => readMatch(client, lotId))
        const identity = decodeIdentity(now!)
        seen.afterIdentity = `${settled} notes=${identity.notes?.length ?? 0} amendments=${identity.amendments?.length ?? 0} state=${now!.state}`
      }
    }
    console.log(`HOLD ${what} ${JSON.stringify(seen)}`)
    return seen
  }
  return {
    batch,
    lotId,
    job,
    session,
    researcher,
    note,
    amendment,
    research,
    noted,
    amend,
    merge,
    ok,
    applied,
    leadPublishes,
    correctCount,
    setQuantity,
    after,
    staleReason,
    gate,
    lotNow,
  }
}

type Seen = Record<string, unknown>
const HELD = 'Match holds this lot until the operator decides or a new search settles.'

describe('identity-part-holds', () => {
  test('A, B: neither a research/1 nor an amendment can cite the lot’s facts proposal', async (t) => {
    const lot = await researched(t)
    await lot.leadPublishes('facts')
    const facts = await transaction(lot.batch.fixture.db.pool, (client) =>
      currentLotFacts(client, lot.batch.batchId, lot.lotId),
    )
    for (const publish of [lot.noted, lot.amend]) {
      const refused = await publish({ proposals: [facts!] })
      assert.strictEqual(refused.error, 'source_not_delivered', JSON.stringify(refused))
      assert.strictEqual(refused.message, 'A relied-on proposal was not delivered to this session.')
    }
    // The same outputs without it are taken.
    await lot.merge(await lot.noted())
  })

  test('A2: a noted research/1 resting on an earlier research/1 that cites the corrected observation', async (t) => {
    const lot = await researched(t)
    const earlier = lot.ok(await lot.research({ observation: true }))
    const noted = await lot.merge(await lot.noted({ proposals: [earlier] }))
    const seen: Seen = await lot.after('A2', () => lot.correctCount(12))
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    // HELD
    assert.strictEqual(seen.gate, 'held')
  })

  test('B2: an amendment can’t rest on the lot’s own research/1', async (t) => {
    const lot = await researched(t)
    const earlier = lot.ok(await lot.research({ observation: true }))
    const refused = await lot.amend({ proposals: [earlier] })
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
  })

  test('C: a count correction, then new facts, stale no noted research/1 that names the quantity', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: ['identity', 'quantity'] }))
    const seen = await lot.after('C', async () => {
      await lot.correctCount(12)
      await lot.leadPublishes('facts', '12')
    })
    assert.strictEqual(await lot.staleReason(noted), null)
    assert.strictEqual(seen.gate, 'allowed')
  })

  test('D1: the operator’s quantity edit stales a noted research/1 that names the quantity', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: ['identity', 'quantity'] }))
    const seen = await lot.after('D1', () => lot.setQuantity('480'))
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    // HELD
    assert.strictEqual(seen.gate, 'held')
    assert.include(String(seen.republish), HELD)
  })

  test('D2: the operator’s quantity edit stales a merged amendment that names the quantity', async (t) => {
    const lot = await researched(t, { fields: ['identity', 'quantity'] })
    const seen = await lot.after('D2', () => lot.setQuantity('480'))
    assert.strictEqual(await lot.staleReason(lot.amendment), 'operator_correction')
    // HELD
    assert.strictEqual(seen.gate, 'held')
  })

  test('D3: an answered quantity question stales a noted research/1 that names the quantity', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: ['identity', 'quantity'] }))
    const { fixture, batchId } = lot.batch
    // Research asks, as its pack tells it to when sources contradict the operator.
    const question = await result(lot.session.ask(lot.researcher, syntheticQuestion(lot.lotId)))
    assert.strictEqual(question.ok, true, JSON.stringify(question))
    const { digest } = await inputOf(fixture, lot.job.attempt_id)
    const seen = await lot.after('D3', async () => {
      const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: lot.job.attempt_id,
        input_sha256: digest,
        steps: [
          { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
          { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
        ],
      })
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    })
    assert.strictEqual(await lot.staleReason(noted), 'answer_received')
    // HELD
    assert.strictEqual(seen.gate, 'held')
  })

  test('F: a merged amendment citing the corrected observation, which the count leaves current', async (t) => {
    const lot = await researched(t, { observation: true })
    const seen = await lot.after('F', () => lot.correctCount(12))
    assert.strictEqual(await lot.staleReason(lot.amendment), null)
    assert.strictEqual(seen.gate, 'allowed')
  })

  test('E: a count correction tells Research nothing of a noted research/1 citing the observation', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(
      await lot.noted({ fields: ['identity', 'quantity'], observation: true }),
    )
    const seen = await lot.after('E', () => lot.correctCount(12))
    assert.strictEqual(await lot.staleReason(noted), null)
    assert.deepEqual(seen.research, [])
    assert.strictEqual(seen.gate, 'allowed')
  })
})
