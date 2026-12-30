import type { OutputPatchDto } from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import { formedBatch, settleClear, type Batch } from '#test/support/lot-pipeline.ts'
import {
  acknowledgeInbox,
  citations,
  researchOutput,
  result,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

useSystemClock()

const LED = { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' }
const OTHER = { mpn: 'LTST-C191KGKT', manufacturer: 'Lite-On' }

type Value = Record<string, unknown> & {
  relies_on: { fields: string[]; sources: Record<string, unknown>[] }
}

/** The input a group sealed for one of its lots. */
async function lotInput({ fixture }: Batch, jobId: string) {
  const rows = await fixture.db.pool.query<{ bytes: Buffer; digest: Buffer }>(
    `SELECT i.manifest_bytes AS bytes, i.manifest_digest AS digest FROM processing_attempt_lot m
     JOIN processing_input i ON i.id=m.input_id WHERE m.job_id=$1`,
    [jobId],
  )
  return decodeSessionInput(rows.rows[0].bytes, rows.rows[0].digest)
}

/** A lot's Research session with one output published, and what can happen to the lot after it. */
async function published(t: TestContext, { citesObservation = false } = {}) {
  const batch = await formedBatch(t, { lotsPerSession: { research: 2, images: 2 } })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  await publishIdentity(batch, await ledLot(batch), LED)
  await settleClear(fixture)
  const research = await stageJob(batch, 'led 0603 red', 'research')
  const peer = await stageJob(batch, '16 mhz crystal', 'research')
  const lotId = research.lot.id
  let token = await acknowledgeInbox(batch, research.attemptId)
  const manifest = await lotInput(batch, research.jobId)
  const { note } = citations(manifest)

  const observation = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = snapshot.lots.find((item) => item.id === lotId)!
    return snapshot.evidence_observations.find(
      (item) => item.id === lot.evidence_observation_ids[0],
    )!
  }
  /** The lot's identity, note and, if asked, its observation as they are now. */
  const reliance = async () => {
    const identity = await pool.query<{ id: string }>(
      `SELECT convert_from(identity_bytes,'UTF8')::jsonb->>'proposal_id' AS id
       FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    const { id, revision } = await observation()
    return {
      fields: ['identity'],
      sources: [
        { kind: 'proposal', proposal_id: identity.rows[0].id },
        note,
        ...(citesObservation
          ? [{ kind: 'evidence_observation', evidence_observation_id: id, revision }]
          : []),
      ],
    }
  }
  const text = (value: string) => ({ text: value, confidence: 'high', sources: [note] })
  const value = {
    ...researchOutput(lotId, manifest, { name: text('Red LED'), description: text('LED 0603') }),
    relies_on: await reliance(),
  }
  const session = tools(batch)
  const first = await result(session.propose(token, { proposal: value }))
  assert.strictEqual(first.ok, true, JSON.stringify(first))

  const outputs = async () => {
    const rows = await pool.query<{ id: string; value: Value }>(
      `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb AS value FROM processing_proposal p
       WHERE processing_proposal_job(p.id)=$1`,
      [research.jobId],
    )
    return new Map(rows.rows.map((row) => [row.id, row.value]))
  }
  return {
    batch,
    id: String(first.id),
    value: value as Value,
    note,
    session,
    propose: (proposal: unknown) => result(session.propose(token, { proposal })),
    reliance,
    outputs,
    observation,
    keep: (args: { patch?: unknown; relies_on?: unknown; proposal_id?: string } = {}) =>
      result(session.keep_output(token, { proposal_id: String(first.id), ...args })),
    /** The operator draws the lot's region again, which stales its identity. */
    correct: async () => {
      const drawn = await observation()
      assert.ok(drawn.region.kind === 'pixels')
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: drawn.id,
        evidence_version_id: drawn.evidence_version_id,
        page: drawn.page,
        region: { ...drawn.region, width: drawn.region.width - 1 },
      })
    },
    /** The lead names the lot again, Match settles, and the session reads what it was told. */
    settleAs: async (candidate: typeof LED) => {
      await publishIdentity(batch, await ledLot(batch), candidate)
      await settleClear(fixture)
      token = await acknowledgeInbox(batch, research.attemptId)
    },
    /** The output as the operator's page reads it. */
    read: async (id: string) => {
      const { value: read } = await fixture.http(`/batches/${batchId}/processing`)
      const { jobs } = read as { jobs: { proposals: Record<string, unknown>[] }[] }
      return jobs.flatMap((job) => job.proposals).find((proposal) => proposal.id === id)!
    },
    peer,
    research,
  }
}

function refused(reply: Awaited<ReturnType<typeof result>>, error: string, says: RegExp) {
  assert.strictEqual(reply.ok, false, JSON.stringify(reply))
  assert.strictEqual(reply.error, error, JSON.stringify(reply))
  assert.match(`${reply.message} ${JSON.stringify(reply.issues ?? [])}`, says)
}

describe('keeping an earlier output', () => {
  test('waits for the lot’s identity, then keeps it whole under the new one', async (t) => {
    const { id, value, keep, correct, settleAs, outputs, read } = await published(t)
    await correct()
    refused(await keep(), 'stale', /identity changed/)
    assert.strictEqual((await outputs()).size, 1)

    await settleAs(OTHER)
    const kept = await keep()

    assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    assert.strictEqual(kept.kept_from, id)
    const stored = (await outputs()).get(String(kept.id))!
    assert.deepEqual({ ...stored, relies_on: null }, { ...value, relies_on: null })
    assert.notDeepEqual(stored.relies_on.sources, value.relies_on.sources)
    assert.include(await read(String(kept.id)), { kept_from: id })
    assert.deepEqual((await read(String(kept.id))).currentness, { state: 'current' })
    assert.notProperty(await read(String(kept.id)), 'patched_fields')
    assert.notProperty(await read(id), 'kept_from')
  })

  test('one that is current, or has a current whole copy, is returned and nothing is stored', async (t) => {
    const { id, keep, correct, settleAs, outputs } = await published(t)
    const whole = await keep()
    assert.deepInclude(whole, { ok: true, id, unchanged: true })
    assert.notProperty(whole, 'kept_from')

    await correct()
    await settleAs(OTHER)
    const kept = await keep()
    const again = await keep()
    assert.deepInclude(again, { ok: true, id: kept.id, kept_from: id, unchanged: true })
    assert.strictEqual((await outputs()).size, 2)

    // A copy of the copy is found from the first output too.
    await correct()
    await settleAs(LED)
    const second = await keep({ proposal_id: String(kept.id) })
    assert.strictEqual(second.kept_from, kept.id)
    assert.deepInclude(await keep(), { id: second.id, kept_from: kept.id, unchanged: true })
    assert.strictEqual((await outputs()).size, 3)
  })

  test('a moved observation it cited is named, and accepted once restated', async (t) => {
    const setup = await published(t, { citesObservation: true })
    const { keep, correct, settleAs, reliance, observation, outputs } = setup
    const before = await observation()
    await correct()
    await settleAs(LED)
    const after = await observation()

    refused(
      await keep(),
      'stale',
      new RegExp(`observation ${before.id} at revision ${before.revision}, now ${after.revision}`),
    )
    assert.strictEqual((await outputs()).size, 1)

    const relies_on = await reliance()
    const kept = await keep({ relies_on })
    assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    assert.deepEqual((await outputs()).get(String(kept.id))!.relies_on, relies_on)
  })

  test('only the lot’s own research/1 or images/1 can be kept', async (t) => {
    const { id, keep, correct, settleAs, batch, peer, session, propose, research } =
      await published(t)
    await correct()
    await settleAs(LED)
    const manifest = await lotInput(batch, peer.jobId)
    const other = await propose(researchOutput(peer.lot.id, manifest))
    assert.strictEqual(other.ok, true, JSON.stringify(other))
    // The group serves both lots, so each keep acts as the lot its output is about.
    assert.deepInclude(await keep({ proposal_id: String(other.id) }), { unchanged: true })

    const identity = await batch.fixture.db.pool.query<{ id: string }>(
      `SELECT convert_from(identity_bytes,'UTF8')::jsonb->>'proposal_id' AS id
       FROM processing_match WHERE lot_id=$1`,
      [research.lot.id],
    )
    refused(await keep({ proposal_id: identity.rows[0].id }), 'validation_failed', /Keep only/)
    refused(await keep({ proposal_id: batch.batchId }), 'validation_failed', /Keep only/)
    const lead = await running(batch.fixture, batch.leadAttempt)
    refused(
      await result(session.keep_output(lead, { proposal_id: id })),
      'tool_not_allowed',
      /Research or Images/,
    )
    assert.strictEqual((await keep()).kept_from, id)
  })
})

describe('keeping an earlier output with a patch', () => {
  test('changes only what the patch names, and says so', async (t) => {
    const { id, value, note, keep, correct, settleAs, outputs, read } = await published(t)
    await correct()
    await settleAs(OTHER)
    const name = { text: 'Green LED', confidence: 'high', sources: [note] }
    const patch: OutputPatchDto = [
      { op: 'set', path: ['name'], value: name },
      { op: 'set', path: ['description', 'confidence'], value: 'medium' },
      { op: 'set', path: ['description', 'text'], value: 'LED 0603 green' },
    ]

    const kept = await keep({ patch })

    assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    const stored = (await outputs()).get(String(kept.id))!
    assert.deepEqual(
      { ...stored, relies_on: null },
      {
        ...value,
        name,
        description: {
          ...(value.description as object),
          confidence: 'medium',
          text: 'LED 0603 green',
        },
        relies_on: null,
      },
    )
    assert.deepInclude(await read(String(kept.id)), {
      kept_from: id,
      patched_fields: ['description', 'name'],
    })
  })

  test('is refused as a publish of the result would be, naming the operation, and stores nothing', async (t) => {
    const { keep, correct, settleAs, outputs } = await published(t)
    await correct()
    await settleAs(OTHER)
    const fine = { op: 'set', path: ['summary'], value: 'Looked at again.' }

    refused(
      await keep({ patch: [fine, { op: 'remove', path: ['description', 'sources', 0] }] }),
      'validation_failed',
      /\/proposal\/description\/sources.*patch operation 1/,
    )
    refused(
      await keep({ patch: [fine, { op: 'set', path: ['sources', 3], value: {} }] }),
      'validation_failed',
      /Patch operation 1 names a place/,
    )
    for (const path of [['subject_id'], ['relies_on', 'fields']]) {
      refused(
        await keep({ patch: [{ op: 'set', path, value: 'x' }] }),
        'validation_failed',
        /Patch operation 0 names a member/,
      )
    }
    assert.strictEqual((await outputs()).size, 1)
    assert.strictEqual((await keep({ patch: [fine] })).ok, true)
    assert.strictEqual((await outputs()).size, 2)
  })
})
