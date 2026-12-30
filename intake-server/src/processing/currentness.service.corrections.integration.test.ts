import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import type { EvidenceReadingsDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running, inputOf, lotInputOf } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { proposalCurrentnessFacts } from './read.service.ts'
import { pinnedIdentityCurrent } from './stable-identity.service.ts'
import {
  citations,
  heldLots,
  researchOutput,
  result,
  revisions,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>

const LOT = 'led 0603 red'

const COUNT_TO_LEAD =
  'The operator corrected an observation’s count (or same-item mark), which doesn’t change what its lot is; publish the lot’s facts again.'

const COUNT_TO_LOT =
  'The operator corrected an observation’s count (or same-item mark) that this lot’s work relied on; revise what relied on it.'

const READING_TO_LEAD = 'The operator corrected an observation’s reading; look at its lot again.'

const READING_TO_LOT =
  'The operator corrected a reading this lot relies on, so what relied on it is stale. If the lot’s identity rested on it, the lot is held, and you are told what to decide once it can run again.'

/** The lot, its one observation and what a proposal citing it relies on, as Capture has them now. */
async function lotNow(batch: Batch) {
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  const lot = snapshot.lots.find((item) => item.label === LOT)!
  const observation = snapshot.evidence_observations.find(
    (item) => item.id === lot.evidence_observation_ids[0],
  )!
  const { note } = citations((await inputOf(batch.fixture, batch.leadAttempt)).manifest)
  const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
  return {
    lot,
    observation,
    note,
    reading,
    cited: { ...reading, revision: observation.revision },
    set: { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
  }
}

async function published(output: ReturnType<ReturnType<typeof tools>['propose']>) {
  const stored = await result(output)
  assert.strictEqual(stored.ok, true, JSON.stringify(stored))
  return String(stored.id)
}

async function publishFacts(batch: Batch, value = '500') {
  const now = await lotNow(batch)
  const lead = await running(batch.fixture, batch.leadAttempt)
  // A count is refused until the lead has read what changed.
  await result(tools(batch).read_batch(lead, {}))
  return published(
    tools(batch).propose(lead, {
      proposal: {
        schema_version: 'examine-facts/1',
        subject_id: now.lot.id,
        summary: 'The lot as counted.',
        sources: [now.note],
        relies_on: { fields: ['quantity'], sources: [now.note, now.set, now.cited] },
        quantity: { value, basis: 'Printed.', confidence: 'high', sources: [now.reading] },
      },
    }),
  )
}

async function publishIdentity(batch: Batch) {
  const now = await lotNow(batch)
  return published(
    tools(batch).propose(await running(batch.fixture, batch.leadAttempt), {
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: now.lot.id,
        summary: 'What the lot is.',
        sources: [now.note],
        relies_on: { fields: ['identity'], sources: [now.note, now.set, now.cited] },
        markings: [{ observation_id: now.observation.id, text: ['LED 0603 red'] }],
        candidates: [{ type: 'LED', confidence: 'medium', sources: [now.reading] }],
      },
    }),
  )
}

async function publishResearch(batch: Batch, attemptId: string) {
  const { manifest } = await lotInputOf(batch.fixture, attemptId)
  const { note } = citations(manifest)
  return published(
    tools(batch).propose(await running(batch.fixture, attemptId), {
      proposal: researchOutput(manifest.subject_id, manifest, {
        summary: 'Red LEDs.',
        description: { text: 'Red 0603 LEDs.', sources: [note], confidence: 'high' },
      }),
    }),
  )
}

async function staleReason(batch: Batch, id: string) {
  const facts = await transaction(batch.fixture.db.pool, (client) =>
    proposalCurrentnessFacts(client, batch.batchId, [id]),
  )
  return facts.get(id)?.stale ?? null
}

/** The lot's place in each Research and Images group it has been in. */
async function memberships(batch: Batch, lotId: string) {
  const rows = await batch.fixture.db.pool.query<{ stage: string; attempt: string; state: string }>(
    `SELECT j.stage, m.attempt_id AS attempt, m.state FROM processing_attempt_lot m
     JOIN processing_job j ON j.id=m.job_id WHERE j.subject_id=$1 ORDER BY j.stage, m.attempt_id`,
    [lotId],
  )
  return rows.rows
}

/** A lot whose Research is running, with its identity, facts and one Research output. */
async function working(t: TestContext, options: Parameters<typeof formedBatch>[1] = {}) {
  const batch = await formedBatch(t, { ...options })
  const research = await stageJob(batch, LOT, 'research')
  const images = await stageJob(batch, LOT, 'images')
  const { manifest } = await inputOf(batch.fixture, research.attemptId)
  const [identity] = manifest.pinned_proposal_ids
  const facts = await publishFacts(batch)
  const description = await publishResearch(batch, research.attemptId)
  return { batch, research, images, identity, facts, description, lotId: research.lot.id }
}

type Correction = {
  readings?: EvidenceReadingsDto
  visible_count?: number
  narrower?: boolean
}

/** The operator's edit of the lot's observation in Review. */
async function correct(batch: Batch, { narrower, ...values }: Correction) {
  const { observation } = await lotNow(batch)
  assert.ok(observation.region.kind === 'pixels')
  const region = narrower
    ? { ...observation.region, width: observation.region.width - 1 }
    : observation.region
  await edit(batch.fixture, batch.batchId, {
    kind: 'observation',
    observation_id: observation.id,
    evidence_version_id: observation.evidence_version_id,
    page: observation.page,
    region,
    ...values,
  })
  return observation
}

async function pinsCurrent(batch: Batch, identity: string) {
  return transaction(batch.fixture.runner.pool, (client) =>
    pinnedIdentityCurrent(client, [identity]),
  )
}

const claim = (batch: Batch, attemptId: string) =>
  runSessionTurn(batch.deps, attemptId, new AbortController().signal)

// What a corrected observation does to its lot's identity, groups and sessions: a count leaves the
// identity as it was, and a reading or region makes it stale.
describe('what a corrected observation changes', () => {
  test('a count correction stales the facts, and leaves the identity, the groups and the claim', async (t) => {
    const { batch, research, images, identity, facts, description, lotId } = await working(t)
    const before = await memberships(batch, lotId)
    assert.deepEqual(
      before.map((row) => [row.stage, row.state]),
      [
        ['images', 'active'],
        ['research', 'active'],
      ],
    )
    const observation = await correct(batch, { visible_count: 12 })

    assert.strictEqual(await staleReason(batch, facts), 'operator_correction')
    assert.strictEqual(await staleReason(batch, identity), null)
    assert.strictEqual(await staleReason(batch, description), null)
    assert.strictEqual(await pinsCurrent(batch, identity), true)
    assert.deepEqual(await memberships(batch, lotId), before)
    const toLead = await revisions(batch.fixture, batch.leadJob)
    assert.strictEqual(toLead.length, 1)
    assert.deepEqual(toLead[0].fields, ['quantity'])
    assert.strictEqual(toLead[0].reason, COUNT_TO_LEAD)
    assert.deepEqual(toLead[0].changes, [
      {
        kind: 'count',
        observation_id: observation.id,
        count_from: observation.visible_count,
        count_to: 12,
      },
      {
        kind: 'proposal',
        proposal_id: facts,
        proposal_kind: 'examine-facts/1',
        state: 'stale',
        reason: 'operator_correction',
      },
    ])
    // Nothing the lot's sessions published relied on the count, so neither is told.
    assert.deepEqual(await revisions(batch.fixture, research.jobId), [])
    assert.deepEqual(await revisions(batch.fixture, images.jobId), [])

    // The lead's new facts, Research's next output and the queued Images' claim all go on.
    await publishFacts(batch, '12')
    await publishResearch(batch, research.attemptId)
    assert.deepEqual(await memberships(batch, lotId), before)
    assert.notStrictEqual(await claim(batch, images.attemptId), 'cancelled')
    assert.strictEqual(await staleReason(batch, identity), null)
  })

  const CONTENT: [string, Correction][] = [
    ['a reading', { readings: { markings: ['LED 0603 green'] } }],
    ['a region', { narrower: true }],
    [
      'a reading and a count in one edit',
      { readings: { markings: ['LED 0603 green'] }, visible_count: 12 },
    ],
  ]

  for (const [what, correction] of CONTENT) {
    test(`${what} corrected stales the identity and holds the lot, which keeps its sessions`, async (t) => {
      const { batch, research, images, identity, facts, description, lotId } = await working(t)
      const before = await memberships(batch, lotId)
      await correct(batch, correction)

      for (const id of [identity, facts, description]) {
        assert.strictEqual(await staleReason(batch, id), 'operator_correction')
      }
      assert.strictEqual(await pinsCurrent(batch, identity), false)
      const [toLead] = await revisions(batch.fixture, batch.leadJob)
      assert.deepEqual(toLead.fields, ['markings', 'identity'])
      assert.strictEqual(toLead.reason, READING_TO_LEAD)
      for (const job of [research, images]) {
        const told = await revisions(batch.fixture, job.jobId)
        assert.deepEqual(told[0].fields, ['markings', 'identity'])
        assert.strictEqual(told[0].reason, READING_TO_LOT)
        assert.strictEqual(told.length, 1)
        assert.deepEqual(await heldLots(batch.fixture, job.attemptId), [lotId])
      }
      assert.strictEqual(await claim(batch, images.attemptId), 'queued')

      await publishIdentity(batch)
      assert.deepEqual(await memberships(batch, lotId), before)
    })
  }

  /** `working`, with an Images output whose crop cites the lot's observation. */
  async function cropped(t: TestContext) {
    const lot = await working(t, { images: true })
    const { batch, images } = lot
    const { observation, cited } = await lotNow(batch)
    const photo = await batch.fixture.db.pool.query<{
      evidence_id: string
      digest: string
      width: number
      height: number
    }>(
      `SELECT v.evidence_id, encode(v.blob_digest,'hex') AS digest, p.width, p.height
       FROM media_version v JOIN media_preview p ON p.version_id=v.id AND p.page=1 WHERE v.id=$1`,
      [observation.evidence_version_id],
    )
    const session = tools(batch)
    const imager = await running(batch.fixture, images.attemptId)
    const { evidence_id, digest, width, height } = photo.rows[0]
    const shown = await result(
      session.fetch_evidence(imager, { evidence_id, version_id: observation.evidence_version_id }),
    )
    assert.strictEqual(shown.ok, true, JSON.stringify(shown))
    await recordPhotoRelease(batch.fixture.runner.pool, images.attemptId, String(shown.view_seq))
    const crop = await published(
      session.propose_images(imager, {
        proposal: {
          schema_version: 'images/1',
          subject_id: images.lot.id,
          summary: 'The reel.',
          sources: [shown.source],
          relies_on: { fields: ['images'], sources: [shown.source, cited] },
          images: [
            {
              role: 'stock_image',
              recipe: {
                version: 'bench-intake-view/2',
                source_version_id: observation.evidence_version_id,
                source_digest: digest,
                page: 1,
                page_width: width,
                page_height: height,
                view: {
                  region: { x: 10, y: 10, width: 300, height: 200 },
                  quarter_turns: 0,
                  straighten_millidegrees: 0,
                },
                light: {
                  white_balance: false,
                  contrast_clip_permille: null,
                  gamma_thousandths: null,
                  sharpen: false,
                },
              },
            },
          ],
        },
      }),
    )
    return { ...lot, crop }
  }

  test('a count correction tells only the lot session whose crop cited the observation', async (t) => {
    const { batch, research, images, crop, identity } = await cropped(t)
    await correct(batch, { visible_count: 12 })
    assert.strictEqual(await staleReason(batch, crop), 'operator_correction')
    assert.strictEqual(await staleReason(batch, identity), null)
    const [toImages, ...more] = await revisions(batch.fixture, images.jobId)
    assert.deepEqual(more, [])
    assert.deepEqual(toImages.fields, ['quantity'])
    assert.strictEqual(toImages.reason, COUNT_TO_LOT)
    assert.deepEqual(
      toImages.changes.map((change) => change.kind),
      ['count', 'proposal'],
    )
    assert.deepEqual(await revisions(batch.fixture, research.jobId), [])

    // A reading correction still tells both.
    await correct(batch, { readings: { markings: ['LED 0603 green'] } })
    assert.strictEqual((await revisions(batch.fixture, images.jobId)).length, 2)
    assert.strictEqual((await revisions(batch.fixture, research.jobId)).length, 1)
  })

  test('Examine revising only its own count leaves the identity, and revising its reading doesn’t', async (t) => {
    const { batch, identity, facts, research } = await working(t)
    const revise = async (values: Record<string, unknown>) => {
      const { observation } = await lotNow(batch)
      const revised = await result(
        tools(batch).record_observation(await running(batch.fixture, batch.leadAttempt), {
          base_revision: (await snapshotOf(batch.fixture, batch.batchId)).revision,
          observation_id: observation.id,
          evidence_version_id: observation.evidence_version_id,
          page: observation.page,
          region: observation.region,
          readings: observation.readings,
          ...values,
        }),
      )
      assert.strictEqual(revised.ok, true, JSON.stringify(revised))
    }
    await revise({ visible_count: 12 })
    assert.strictEqual(await staleReason(batch, facts), 'source_superseded')
    assert.strictEqual(await staleReason(batch, identity), null)
    assert.deepEqual(await revisions(batch.fixture, research.jobId), [])
    const [toLead] = await revisions(batch.fixture, batch.leadJob)
    assert.strictEqual(
      toLead.reason,
      'Examine revised an observation’s count, which doesn’t change what its lot is; publish the lot’s facts again.',
    )
    await revise({ readings: { markings: ['LED 0603 green'], confidence: 'high' } })
    assert.strictEqual(await staleReason(batch, identity), 'source_superseded')
  })

  test('a reading put back leaves its identity stale, and a count put back never staled it', async (t) => {
    const { batch, identity } = await working(t)
    const { observation } = await lotNow(batch)
    await correct(batch, { visible_count: 12 })
    await correct(batch, { visible_count: observation.visible_count ?? 0 })
    assert.strictEqual(await staleReason(batch, identity), null)
    await correct(batch, { readings: { markings: ['LED 0603 green'] } })
    await correct(batch, { readings: { markings: observation.readings.markings } })
    assert.strictEqual(await staleReason(batch, identity), 'operator_correction')
  })
})
