import { randomUUID } from 'node:crypto'
import type { OutputPatchDto } from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { edit, setAutoTags, snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { ledLot } from '#test/support/lead-facts.ts'
import {
  applyIdentifyResults,
  formedBatch,
  settleClear,
  settleMatch,
  type Batch,
} from '#test/support/lot-pipeline.ts'
import {
  acknowledgeInbox,
  citations,
  researchOutput,
  result,
  revisions,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { photoNote } from '#test/support/photo-note.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { jobRevision } from '#test/support/continuation.ts'
import { running } from '#test/support/stage-sessions.ts'
import { amendment } from '#test/support/identify-lots.ts'
import { shownJobs } from '#test/support/shown-outputs.ts'
import { reliedNow } from '#test/support/relied-values.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import { transaction } from '#/db/database.ts'
import { recordPhotoRelease } from './photo-release.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { finishedIn } from '#/processing/lot-work.service.ts'
import { selectOutputsToDecide } from '#/processing/identity-notices.repository.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'

useSystemClock()

const LED = { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' }
const OTHER = { mpn: 'LTST-C191KGKT', manufacturer: 'Lite-On' }

type Value = Record<string, unknown> & {
  relies_on: { fields: string[]; sources: Record<string, unknown>[] }
}

/** The lot's match row, whose revision a kept output names. */
async function batchMatch({ fixture }: Batch, lotId: string) {
  const rows = await fixture.db.pool.query<{ identity_revision: number }>(
    'SELECT identity_revision FROM processing_match WHERE lot_id=$1',
    [lotId],
  )
  return rows.rows[0]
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
async function published(
  t: TestContext,
  { citesObservation = false, citesNote = true, notAnchor = false, tagged = false } = {},
) {
  const batch = await formedBatch(t, {
    lotsPerSession: { research: 2, images: 2 },
    autoTags: tagged,
  })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  await publishIdentity(batch, await ledLot(batch), LED)
  await settleClear(fixture)
  const jobs = [
    await stageJob(batch, 'led 0603 red', 'research'),
    await stageJob(batch, '16 mhz crystal', 'research'),
  ]
  // One lot's job anchors the group, and gives its attempts their numbers.
  const { rows } = await pool.query<{ anchor: string }>(
    'SELECT job_id AS anchor FROM processing_attempt WHERE id=$1',
    [jobs[0].attemptId],
  )
  if (notAnchor && jobs[0].jobId === rows[0].anchor) {
    jobs.reverse()
  }
  const [research, peer] = jobs
  const { label } = research.lot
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
        ...(citesNote ? [note] : []),
        ...(citesObservation
          ? [{ kind: 'evidence_observation', evidence_observation_id: id, revision }]
          : []),
      ],
    }
  }
  const text = (value: string) => ({ text: value, confidence: 'high', sources: [note] })
  const value = {
    ...researchOutput(lotId, manifest, { name: text('Red LED'), description: text('LED 0603') }),
    ...(tagged ? { tags: [{ name: 'Red', confidence: 'high', sources: [note] }] } : {}),
    relies_on: await reliance(),
  }
  const session = tools(batch)
  if (notAnchor) {
    const other = researchOutput(peer.lot.id, await lotInput(batch, peer.jobId))
    assert.strictEqual((await result(session.propose(token, { proposal: other }))).ok, true)
  }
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
    settleAs: async (candidate: typeof LED, more: object = {}) => {
      await publishIdentity(batch, await ledLot(batch, label), candidate, more)
      await settleClear(fixture)
      token = await acknowledgeInbox(batch, research.attemptId)
    },
    acknowledge: async () => {
      token = await acknowledgeInbox(batch, research.attemptId)
    },
    /** The operator starts the lot's Research fresh, and the new session reads its inbox. */
    startFresh: async () => {
      await replaceSession(
        fixture.api.pool,
        fixture.config,
        batchId,
        research.jobId,
        randomUUID(),
        {
          expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
          expected_revision: await jobRevision(fixture, research.jobId),
          attempt_id: research.attemptId,
        },
      )
      research.attemptId = (await stageJob(batch, label, 'research')).attemptId
      token = await acknowledgeInbox(batch, research.attemptId)
    },
    /** The operator says what the lot is, Match settles, and its session reads what it was told. */
    stateAs: async ({ mpn }: typeof LED) => {
      const refs = await catalogue(batch)
      await edit(fixture, batchId, {
        kind: 'start_part',
        label: mpn,
        lot_ids: [lotId],
        spec: {
          name: mpn,
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn },
          supplier: null,
          tags: [],
        },
      })
      await settleClear(fixture)
      const { attemptId } = await stageJob(batch, label, 'research')
      token = await acknowledgeInbox(batch, attemptId)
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
    const { id, value, keep, correct, settleAs, outputs, read, batch, research } =
      await published(t)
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
    const shown = await read(String(kept.id))
    assert.strictEqual(shown.kept_from, id)
    assert.strictEqual(
      shown.kept_under,
      (await batchMatch(batch, research.lot.id)).identity_revision,
    )
    assert.deepEqual((await read(String(kept.id))).currentness, { state: 'current' })
    assert.notProperty(await read(String(kept.id)), 'patched_fields')
    assert.notProperty(await read(id), 'kept_from')

    const { pool } = batch.fixture.db
    const { config } = batch.fixture
    const { records } = await recordsReader(pool, config, config, false)(batch.batchId)
    const named = records.flatMap((item) => item.kept_outputs ?? [])
    assert.isNotEmpty(named)
    for (const output of named) {
      assert.strictEqual(output.proposal_id, kept.id)
      assert.deepInclude(output, { kept_from: id, step: 'research', job_id: research.jobId })
    }
  })

  test('waits while Match asks the operator about the lot, though its identity is current', async (t) => {
    const { keep, correct, settleAs, outputs, batch, research } = await published(t)
    const { fake, reader } = await fakeMatchReader(t, batch.fixture)
    await fake.seedMatch({
      categories: [{ pk: 80, name: 'LEDs' }],
      parts: [{ pk: 144, name: 'A known LED', category: 80 }],
      manufacturerParts: [
        { pk: 501, part: 144, mpn: OTHER.mpn, manufacturer: 61, manufacturer_name: 'Lite-On' },
      ],
    })
    await correct()
    await settleAs(OTHER)
    // Someone added the Part to InvenTree since.
    const checked = await batch.fixture.http(`/batches/${batch.batchId}/match/checks`, {
      lot_ids: [research.lot.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await settleMatch(batch.fixture, reader)

    refused(await keep(), 'stale', /Match holds this lot/)
    assert.strictEqual((await outputs()).size, 1)
  })

  test('nothing is stored until the session reads the outcome its own amendment led to', async (t) => {
    const { acknowledge, batch, keep, note, outputs, propose, read, reliance, research, value } =
      await published(t)
    const manifest = await lotInput(batch, research.jobId)
    const { relies_on } = researchOutput(research.lot.id, manifest)
    const amended = await propose({
      ...amendment(manifest, {
        resolution: 'resolved',
        mpn: LED.mpn,
        aliases: [{ value: 'H-204', kind: 'house_number', sources: [note], confidence: 'medium' }],
      }),
      relies_on: { ...relies_on, sources: relies_on.sources.slice(0, 1) },
    })
    assert.strictEqual(amended.ok, true, JSON.stringify(amended))
    await applyIdentifyResults(batch.fixture)
    await settleClear(batch.fixture)
    const stored = (await outputs()).size

    refused(await keep(), 'stale', /newer outcome for this lot.*read_inbox/)
    const proposal = { ...value, relies_on: await reliance() }
    refused(await propose(proposal), 'stale', /newer outcome for this lot.*read_inbox/)
    assert.strictEqual((await outputs()).size, stored)

    await acknowledge()
    const kept = await keep()
    assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    assert.deepEqual((await read(String(kept.id))).currentness, { state: 'current' })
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

  test('one with a newer patched copy is kept whole again as a new output', async (t) => {
    const { id, keep, correct, settleAs, outputs } = await published(t)
    await correct()
    await settleAs(OTHER)
    const whole = await keep()
    await keep({ patch: [{ op: 'set', path: ['summary'], value: 'Looked at again.' }] })

    const again = await keep()

    assert.strictEqual(again.kept_from, id, JSON.stringify(again))
    assert.notStrictEqual(again.id, whole.id)
    assert.deepInclude(await keep(), { id: again.id, unchanged: true })
    assert.strictEqual((await outputs()).size, 4)
  })

  test('one replaced by an output now stale is decided on again, and counts once kept', async (t) => {
    const { batch, id, note, value, propose, keep, outputs, research } = await published(t)
    const { api } = batch.fixture
    const photo = await photoNote(batch)
    const newer = await propose({
      ...value,
      summary: 'Read from the photo too.',
      sources: [note, photo.source],
    })
    assert.strictEqual(newer.ok, true, JSON.stringify(newer))
    // Only the newer one cites the photo's note.
    await photo.rewrite('LED 0603 red, 20 mA')
    const current = async () =>
      (await shownJobs(batch))
        .get(research.jobId)!
        .outputs.flatMap(([output, standing]) => (standing === 'current' ? [output] : []))
    const finished = () =>
      transaction(api.pool, (client) => finishedIn(client, research.attemptId, research.lot.id))
    const listed = await transaction(api.pool, (client) =>
      selectOutputsToDecide(client, research.jobId, research.lot.id),
    )

    assert.deepEqual(
      listed.rows.map((row) => row.id),
      [String(newer.id)],
    )
    assert.deepEqual(await current(), [])
    assert.isFalse(await finished())

    const kept = await keep()
    assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
    assert.deepEqual(await current(), [String(kept.id)])
    assert.isTrue(await finished())
    assert.strictEqual((await outputs()).size, 3)
  })

  test('a restated reliance is stored once', async (t) => {
    const { id, keep, reliance, outputs } = await published(t)
    const restated = { ...(await reliance()), fields: ['identity', 'research'] }
    const kept = await keep({ relies_on: restated })
    assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
    assert.deepInclude(await keep({ relies_on: restated }), { id: kept.id, unchanged: true })
    assert.deepEqual((await outputs()).get(String(kept.id))!.relies_on, restated)
  })

  test('the newest output is the newer session’s, whatever its attempt’s number', async (t) => {
    const setup = await published(t, { notAnchor: true })
    const { batch, keep, correct, settleAs, startFresh, propose, value, outputs, research } = setup
    await startFresh()
    const newer = await propose({ ...value, summary: 'Found by the newer session.' })
    assert.strictEqual(newer.ok, true, JSON.stringify(newer))
    const again = await keep({ proposal_id: String(newer.id) })
    assert.deepInclude(again, { id: newer.id, unchanged: true })
    assert.strictEqual((await outputs()).size, 2)

    await correct()
    await settleAs(OTHER)

    const decision = (await revisions(batch.fixture, research.jobId)).at(-1)!
    const listed = decision.changes.flatMap((change) =>
      change.kind === 'proposal' ? [change.proposal_id] : [],
    )
    assert.deepEqual(listed, [String(newer.id)])
  })

  describe('under an identity the operator gave', () => {
    test('one that relied on something else too is kept', async (t) => {
      const { id, note, keep, stateAs, outputs } = await published(t)
      await stateAs(OTHER)
      const kept = await keep()
      assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
      assert.deepEqual((await outputs()).get(String(kept.id))!.relies_on.sources, [note])
    })

    test('one that relied on the identity alone says what it rests on now', async (t) => {
      const { id, note, keep, stateAs } = await published(t, { citesNote: false })
      await stateAs(OTHER)
      for (const patch of [[], [{ op: 'set', path: ['summary'], value: 'Looked at again.' }]]) {
        refused(await keep({ patch }), 'validation_failed', /Give relies_on.*"\/relies_on"/)
      }
      const kept = await keep({ relies_on: { fields: ['identity'], sources: [note] } })
      assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
    })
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

describe('what the review of a kept output’s lot binds', () => {
  /** A lot whose new Part takes its description from Research, and what its review binds now. */
  async function described(t: TestContext) {
    const setup = await published(t)
    const { batch, research, keep, settleAs } = setup
    const { fixture, batchId } = batch
    const refs = await catalogue(batch)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [research.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    })
    const bound = async () => {
      const snapshot = await snapshotOf(fixture, batchId)
      const config = { ...fixture.config, origin: '', credentialRef: '' } as ManualConfig
      const { subjects } = await transaction(fixture.api.pool, (client) =>
        materializeWithMedia(client, config, snapshot, [research.lot.id], false),
      )
      return subjects.map(({ bytes }) => bytes.toString('utf8'))
    }
    await settleAs(LED, { summary: 'Looked at again.' })
    const first = await keep()
    assert.strictEqual(first.kept_from, setup.id, JSON.stringify(first))
    const before = await bound()
    // The same identifiers, reworded: the output is stale, and nothing the lot uses changed.
    await settleAs(LED, { summary: 'Looked at once more.' })
    assert.notDeepEqual(await bound(), before, 'the Part takes nothing from Research')
    return { id: String(first.id), keep, bound, before }
  }

  for (const [what, path, value, same] of [
    ['nothing', undefined, undefined, true],
    ['a value the lot does not use', ['summary'], 'Looked at again.', true],
    ['the description', ['description', 'text'], 'LED 0603, red', false],
    ['its level', ['description', 'confidence'], 'low', false],
  ] as const) {
    test(`a patch of ${what} ${same ? 'leaves it as reviewed' : 'needs it reviewed again'}`, async (t) => {
      const { id, keep, bound, before } = await described(t)
      const patch = path ? [{ op: 'set', path, value }] : []
      const kept = await keep({ proposal_id: id, patch })
      assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
      assert.strictEqual((await bound()).join() === before.join(), same)
    })
  }
})

describe('what a kept output may not be or rest on', () => {
  test('an amendment is refused, since it is part of the identity itself', async (t) => {
    const { batch, research, propose, keep } = await published(t)
    const manifest = await lotInput(batch, research.jobId)
    const { relies_on } = researchOutput(research.lot.id, manifest)
    const amended = await propose({
      ...amendment(manifest, { resolution: 'resolved', mpn: OTHER.mpn }),
      relies_on: { ...relies_on, sources: relies_on.sources.slice(0, 1) },
    })
    assert.strictEqual(amended.ok, true, JSON.stringify(amended))
    refused(await keep({ proposal_id: String(amended.id) }), 'validation_failed', /Keep only/)
  })

  test('a lot value that changed is refused by its reference, and accepted as it is now', async (t) => {
    const { batch, research, propose, keep, correct, settleAs, reliance, value } =
      await published(t)
    const lotId = research.lot.id
    const count = (quantity: string) =>
      edit(batch.fixture, batch.batchId, {
        kind: 'lot',
        id: lotId,
        quantity: { mode: 'set', value: quantity },
      })
    await count('480')
    const relying = async () => ({
      ...(await reliance()),
      fields: ['identity', 'quantity'],
      values: [await reliedNow(batch, lotId, 'quantity')],
    })
    const counted = await propose({ ...value, relies_on: await relying() })
    assert.strictEqual(counted.ok, true, JSON.stringify(counted))
    await correct()
    await count('500')
    await settleAs(LED)

    const proposal_id = String(counted.id)
    refused(await keep({ proposal_id }), 'stale', /quantity changed/)
    const kept = await keep({ proposal_id, relies_on: await relying() })
    assert.strictEqual(kept.kept_from, proposal_id, JSON.stringify(kept))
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

  test('drops its suggested tags once the operator turned Auto tags off', async (t) => {
    const { batch, keep, correct, settleAs, outputs } = await published(t, { tagged: true })
    await correct()
    await settleAs(OTHER)
    const whole = await keep()
    assert.strictEqual(whole.ok, true, JSON.stringify(whole))
    assert.property((await outputs()).get(String(whole.id)), 'tags')

    await setAutoTags(batch.fixture, batch.batchId, false)
    await correct()
    await settleAs(LED)

    refused(await keep(), 'validation_failed', /remove them with a patch/)
    const kept = await keep({ patch: [{ op: 'remove', path: ['tags'] }] })
    assert.strictEqual(kept.ok, true, JSON.stringify(kept))
    assert.notProperty((await outputs()).get(String(kept.id)), 'tags')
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

describe('keeping an earlier images/1', () => {
  /** The batch's photo as a recipe crops it. */
  async function crop({ fixture, batchId }: Batch) {
    const rows = await fixture.db.pool.query<{
      evidence_id: string
      id: string
      digest: string
      width: number
      height: number
    }>(
      `SELECT v.evidence_id, v.id, encode(v.blob_digest,'hex') AS digest, p.width, p.height
       FROM media_version v JOIN media_preview p ON p.version_id=v.id AND p.page=1
       WHERE v.batch_id=$1 AND v.kind='original'`,
      [batchId],
    )
    const [photo] = rows.rows
    return {
      photo,
      recipe: {
        version: 'bench-intake-view/2',
        source_version_id: photo.id,
        source_digest: photo.digest,
        page: 1,
        page_width: photo.width,
        page_height: photo.height,
        view: {
          region: { x: 100, y: 50, width: 300, height: 200 },
          quarter_turns: 1,
          straighten_millidegrees: 0,
        },
        light: {
          white_balance: false,
          contrast_clip_permille: null,
          gamma_thousandths: null,
          sharpen: false,
        },
      },
    }
  }

  async function cropped(t: TestContext) {
    const batch = await formedBatch(t, { images: true })
    const { fixture } = batch
    const session = tools(batch)
    await publishIdentity(batch, await ledLot(batch), LED)
    await settleClear(fixture)
    const images = await stageJob(batch, 'led 0603 red', 'images')
    const research = await stageJob(batch, 'led 0603 red', 'research')
    let token = await acknowledgeInbox(batch, images.attemptId)
    const { photo, recipe } = await crop(batch)
    const shown = await result(
      session.fetch_evidence(token, { evidence_id: photo.evidence_id, version_id: photo.id }),
    )
    assert.strictEqual(shown.ok, true, JSON.stringify(shown))
    await recordPhotoRelease(fixture.runner.pool, images.attemptId, String(shown.view_seq))
    const first = await result(
      session.propose_images(token, {
        proposal: {
          schema_version: 'images/1',
          subject_id: images.lot.id,
          summary: 'The LEDs on their own.',
          sources: [shown.source!],
          relies_on: { fields: ['identity'], sources: [shown.source!] },
          images: [
            { role: 'part_image', recipe },
            {
              role: 'stock_image',
              recipe: { ...recipe, view: { ...recipe.view, quarter_turns: 0 } },
            },
          ],
        },
      }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    await publishIdentity(batch, await ledLot(batch), OTHER)
    await settleClear(fixture)
    token = await acknowledgeInbox(batch, images.attemptId)
    const id = String(first.id)
    return {
      batch,
      id,
      recipe,
      keep: (args: object = {}) => result(session.keep_output(token, { proposal_id: id, ...args })),
      byResearch: async () =>
        result(
          session.keep_output(await acknowledgeInbox(batch, research.attemptId), {
            proposal_id: id,
          }),
        ),
      rows: async (proposalId: string) => {
        const stored = await fixture.db.pool.query<{ image_index: number; recipe: string }>(
          `SELECT image_index, encode(recipe_digest,'hex') AS recipe FROM processing_proposal_image
           WHERE proposal_id=$1 ORDER BY image_index`,
          [proposalId],
        )
        return stored.rows
      },
    }
  }

  test('keeps its crops, by the session of its own lineage alone', async (t) => {
    const { id, keep, byResearch, rows } = await cropped(t)
    refused(await byResearch(), 'validation_failed', /Keep only/)
    const kept = await keep()
    assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
    assert.strictEqual((await rows(id)).length, 2)
    assert.deepEqual(await rows(String(kept.id)), await rows(id))
  })

  test('takes a patched crop as a new proposal would, and refuses one of another original', async (t) => {
    const { id, keep, rows, recipe, batch } = await cropped(t)
    const set = (value: string | number, ...path: (string | number)[]) => ({
      patch: [{ op: 'set', path: ['images', 1, 'recipe', ...path], value }],
    })
    const another = await keep(set(batch.batchId, 'source_version_id'))
    assert.strictEqual(another.ok, false, JSON.stringify(another))
    assert.include(JSON.stringify(another.issues), 'patch operation 0')

    const kept = await keep(set(recipe.view.quarter_turns + 1, 'view', 'quarter_turns'))
    assert.strictEqual(kept.kept_from, id, JSON.stringify(kept))
    const [before, after] = [await rows(id), await rows(String(kept.id))]
    assert.deepEqual(after[0], before[0])
    assert.notStrictEqual(after[1].recipe, before[1].recipe)
  })
})
