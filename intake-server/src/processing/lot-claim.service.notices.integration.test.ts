import { randomUUID } from 'node:crypto'
import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import type { Pool } from 'pg'
import { assert, describe, test } from 'vitest'
import type { ProcessingInputV7Dto, ProcessingSnapshotDto } from '@invimport/contracts'
import { cleanupScope, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { setSessionState } from '#/agents/session/session-transition.service.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { transaction } from '#/db/database.ts'
import { grantMedia } from '#/media/grants.ts'
import { sha256 } from '#/db/authority.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { edit, observedOf, snapshotOf } from '#test/support/batch-routes.ts'
import { jobRevision, replace } from '#test/support/continuation.ts'
import { amendment, propose } from '#test/support/identify-lots.ts'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { seedNotedPhotos, seedUndecodedPhoto } from '#test/support/queued-research.ts'
import { reliedNow, staleReason } from '#test/support/relied-values.ts'
import { ruledJobs, shownJobs } from '#test/support/shown-outputs.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { inputOf, lotInputOf, running } from '#test/support/stage-sessions.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { ageNotices } from '#test/support/value-notices.ts'
import { MAX_PROCESSING_INPUT_BYTES } from './limits.ts'
import { applyPendingIdentityWork } from './match/identity-work.service.ts'
import { proposalCurrentnessFacts } from './read.service.ts'
import { RESTART_LOOK_MS } from './restart-looks.ts'
import { claimLotGroups, lotClaimRuns } from './lot-claim.service.ts'

useSystemClock()

/** A deep run of a sequence takes minutes. */
const SEQUENCE_TIME = { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 600_000 }

/** Longer than a value notice waits to settle (`NOTICE_PERIODS`). */
const SETTLED_SECONDS = 3_600

/** The pool, with `gaps` run one at a time before each read and transaction the caller starts. */
function gapped(pool: Pool, gaps: (() => Promise<unknown>)[]) {
  return new Proxy(pool, {
    get(target, name) {
      if (name === 'connect' || name === 'query') {
        return async (...args: unknown[]) => {
          await gaps.shift()?.()
          return (target[name] as (...given: unknown[]) => unknown)(...args)
        }
      }
      const value = Reflect.get(target, name) as unknown
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}

/**
 * A lot in Research on its own, in a batch whose Match has cleared it. A provider runs its sessions,
 * and it has 15 photos whose notes leave its input room for less than two more long notes. With
 * `ofPart`, the operator said what it is with a draft Part, which can have an attachment.
 */
async function researching(t: TestHooks, { ofPart = false } = {}) {
  const batch = await formedBatch(t, { note: 'LED 0603 red ×500', profileId: 'shared-vm-agent/4' })
  const { fixture, batchId } = batch
  const { pool } = fixture.db
  const session = tools(batch)
  const [{ id: lotId }] = (await snapshotOf(fixture, batchId)).lots.filter(
    (lot) => lot.origin === 'agent',
  )
  const jobId = (await batch.successors(lotId)).find((row) => row.stage === 'research')!.job_id
  await grantMedia(pool, fixture.api.name, 'api')
  const media = mediaEditor(fixture.api.pool, fixture.config, batchId)

  // Real time, moved on by each pass so that a lot it couldn't seal is looked at again.
  let ahead = 0
  useClock(t, { ...systemClock, now: () => systemClock.now() + ahead })
  const runs = lotClaimRuns()
  const refs = ofPart ? await catalogue(batch) : undefined
  const specOf = (mpn: string) => ({
    name: 'Red LED',
    category: refs!.category,
    parameters: [],
    manufacturer: { company: refs!.company, mpn },
    supplier: null,
    tags: [],
  })
  if (refs) {
    const spec = specOf('KP-2012')
    await edit(fixture, batchId, { kind: 'start_part', label: 'Red LED', lot_ids: [lotId], spec })
    await settleClear(fixture)
  }
  const partId = (await snapshotOf(fixture, batchId)).parts.find(
    (part) => part.label === 'Red LED',
  )?.id
  await seedNotedPhotos(fixture, batchId, lotId, { count: 13, text: 'n'.repeat(8000) })
  const growing = await seedNotedPhotos(fixture, batchId, lotId, { count: 2, text: 'n' })
  const picture = (await media.snapshot()).evidence[0].versions.find(
    (version) => version.kind === 'original',
  )!
  const noted = async (text: string) => {
    for (const evidence_id of growing) {
      await media.applied({ kind: 'evidence_note', evidence_id, text })
    }
  }
  const attach = (mode: 'selected' | 'unset') =>
    media.applied({
      kind: 'select_attachment',
      subject_id: partId!,
      mode,
      version_id: mode === 'selected' ? picture.id : null,
      destination: 'part_attachment',
    })
  let undecoded: Awaited<ReturnType<typeof seedUndecodedPhoto>> | undefined
  const addPhoto = async () => {
    undecoded = await seedUndecodedPhoto(fixture, batchId)
    await media.applied({
      kind: 'link',
      evidence_id: undecoded.evidence,
      subject_id: lotId,
      linked: true,
    })
  }
  /** What keeps the lot's input from being sealed, or makes it too large, and what ends that. */
  const changes = {
    attach: () => attach('selected'),
    detach: () => attach('unset'),
    add: addPhoto,
    decode: async () => undecoded?.decoded(),
    grow: () => noted('n'.repeat(8000)),
    shrink: () => noted('n'),
  }

  const now = async () => {
    const { rows } = await pool.query<{
      state: string
      attempt: string | null
      membership: string | null
      failed: boolean
      attempts: number
    }>(
      `SELECT j.state, j.current_attempt_id AS attempt, m.state AS membership,
         COALESCE(a.state='failed', false) AS failed,
         (SELECT count(*)::int FROM processing_attempt_lot x WHERE x.job_id=j.id) AS attempts
       FROM processing_job j
       LEFT JOIN processing_attempt a ON a.id=j.current_attempt_id
       LEFT JOIN processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
       WHERE j.id=$1`,
      [jobId],
    )
    return rows[0]
  }
  /** The keys of the lot's notices no session has acknowledged, oldest first. */
  const unread = async () =>
    (
      await pool.query<{ key: string }>(
        `SELECT i.idempotency_key AS key FROM agent_session_inbox i
         LEFT JOIN agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
         WHERE i.session_lineage_id=$1 AND i.seq>COALESCE(c.acked_seq,0) ORDER BY i.seq`,
        [jobId],
      )
    ).rows.map((row) => row.key)
  /** The operator's quantity now. */
  let held = '500'
  const quantity = async (value: string) => {
    held = value
    await fixture.beforeClaim(() =>
      edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } }),
    )
  }
  /**
   * Examine asks how many there are and the operator answers with the quantity they already gave.
   * Research is told if its output names it, which stays in force (`answerSessionQuestion`).
   */
  const tell = async () => {
    const lead = await running(fixture, batch.leadAttempt)
    const asked = await result(
      session.ask(lead, { ...syntheticQuestion(lotId), conflict: randomUUID() }),
    )
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    const { digest } = await inputOf(fixture, batch.leadAttempt)
    const answered = await fixture.beforeClaim(async () =>
      fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: batch.leadAttempt,
        input_sha256: digest,
        steps: [
          { step_id: 'left', value: { kind: 'number', value: held, basis: 'counted' } },
          { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
        ],
      }),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
  }
  const observed = () => observedOf(fixture, batchId, lotId)
  /** The session reads its inbox: the keys of the items it is given, and what acknowledges them. */
  const deliver = async () => {
    const token = await running(fixture, (await now()).attempt!)
    const page = await result(session.read_inbox(token, { after_seq: '0' }))
    assert.strictEqual(page.ok, true, JSON.stringify(page))
    const { rows } = await pool.query<{ key: string }>(
      `SELECT idempotency_key AS key FROM agent_session_inbox
       WHERE session_lineage_id=$1 AND id=ANY($2::uuid[]) ORDER BY seq`,
      [jobId, (page.items as { id: string }[]).map(({ id }) => id)],
    )
    return { token: page.read_token as string | undefined, keys: rows.map((row) => row.key) }
  }
  const acknowledge = async (read_token: string) => {
    const token = await running(fixture, (await now()).attempt!)
    const page = await result(session.read_inbox(token, { after_seq: '0', read_token }))
    assert.strictEqual(page.ok, true, JSON.stringify(page))
  }
  const readInbox = async () => {
    const { token } = await deliver()
    if (token) {
      await acknowledge(token)
    }
  }
  /** The growing photo's note, as its session's input holds it, unless it was replaced since. */
  const photoNote = async ({ notes }: ProcessingInputV7Dto) => {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM media_evidence_note WHERE evidence_id=$1 ORDER BY revision DESC LIMIT 1`,
      [growing[0]],
    )
    const held = evidenceNotes(notes, batchId).find(({ id }) => id === rows[0].id)
    return (
      held && {
        kind: 'note',
        note_id: held.id,
        text_sha256: sha256(Buffer.from(held.text, 'utf8')).toString('hex'),
      }
    )
  }
  const publish = async (photo?: Awaited<ReturnType<typeof photoNote>>) => {
    const { attempt } = await now()
    const { manifest } = await lotInputOf(fixture, attempt!)
    const { note, reliesOn } = citations(manifest)
    const { cited } = await observed()
    const stored = await result(
      session.propose(await running(fixture, attempt!), {
        proposal: {
          schema_version: 'research/1',
          subject_id: lotId,
          summary: 'A red LED.',
          sources: photo ? [note, photo] : [note],
          relies_on: {
            ...reliesOn,
            sources: [...reliesOn.sources, cited],
            values: [await reliedNow(batch, lotId, 'quantity')],
          },
        },
      }),
    )
    assert.strictEqual(stored.ok, true, JSON.stringify(stored))
    return String(stored.id)
  }
  const end = async (state: 'finished' | 'failed') => {
    const { attempt } = await now()
    await running(fixture, attempt!)
    const settled = await transaction(fixture.runner.pool, (client) =>
      setSessionState(client, attempt!, jobId, state),
    )
    assert.strictEqual(settled, state)
  }
  /** One worker pass, with `gaps` landing before each of its steps, and any left over after it. */
  const pass = async (gaps: (() => Promise<unknown>)[] = []) => {
    ahead += RESTART_LOOK_MS
    const failed = (_key: string, fields: { error?: unknown }) => {
      throw fields.error
    }
    await claimLotGroups(
      gapped(fixture.writer.pool, gaps),
      fixture.config,
      {
        looks: runs.looks,
        settle: { ...runs.settle, failed },
        claim: { ...runs.claim, failed },
        restart: { ...runs.restart, failed },
      },
      UNPACED,
    )
    for (const gap of gaps) {
      await gap()
    }
  }
  /** Whether Processing shows the output as stale. */
  const stale = async (id: string) =>
    (
      await transaction(fixture.runner.pool, (client) =>
        proposalCurrentnessFacts(client, batchId, [id]),
      )
    ).get(id)!.stale !== null
  await quantity(held)
  await readInbox()
  assert.deepEqual(await unread(), [])
  return {
    ...{
      batch,
      fixture,
      batchId,
      jobId,
      lotId,
      now,
      unread,
      quantity,
      tell,
      deliver,
      acknowledge,
      publish,
      end,
    },
    ...{ changes, media, pass, stale },
    /** Gives the first of the lot's two growing notes, or the second, this many characters. */
    note: (which: 0 | 1, length: number) =>
      media.applied({
        kind: 'evidence_note',
        evidence_id: growing[which],
        text: 'n'.repeat(length),
      }),
    /** The bytes of the input its session has. */
    inputSize: async () =>
      (
        await pool.query<{ size: number }>(
          `SELECT length(i.manifest_bytes) AS size FROM processing_input i
           JOIN processing_attempt_lot m ON m.input_id=i.id WHERE m.attempt_id=$1 AND m.job_id=$2`,
          [(await now()).attempt, jobId],
        )
      ).rows[0].size,
    /** How the lot's part in an earlier attempt ended. */
    membershipIn: async (attempt: string) =>
      (
        await pool.query<{ state: string }>(
          'SELECT state FROM processing_attempt_lot WHERE job_id=$1 AND attempt_id=$2',
          [jobId, attempt],
        )
      ).rows[0].state,
    /** The photo note its session's output can cite. */
    photoNote: async () => photoNote((await lotInputOf(fixture, (await now()).attempt!)).manifest),
    /** Research reads its inbox, publishes, citing the photo's note or not, and ends its turn. */
    finish: async ({ citesPhoto = false } = {}) => {
      await readInbox()
      const { manifest } = await lotInputOf(fixture, (await now()).attempt!)
      const photo = citesPhoto ? await photoNote(manifest) : undefined
      assert.strictEqual(photo !== undefined, citesPhoto, 'its input lacks the note')
      const id = await publish(photo)
      await end('finished')
      return id
    },
    /** The operator corrects the count of the observation Research relied on. */
    count: async (visible_count: number) => {
      const { observation } = await observed()
      await fixture.beforeClaim(() =>
        edit(fixture, batchId, {
          kind: 'observation',
          observation_id: observation.id,
          evidence_version_id: observation.evidence_version_id,
          page: observation.page,
          region: observation.region,
          visible_count,
        }),
      )
    },
    /** The operator, or Examine without a Part, says the lot is something else: a new identity. */
    identify: async (mpn: string) => {
      if (partId) {
        await fixture.beforeClaim(() =>
          edit(fixture, batchId, {
            kind: 'part',
            id: partId,
            choice: { mode: 'create', spec: specOf(mpn) },
          }),
        )
        await settleClear(fixture)
        return
      }
      const { lot, observation, cited } = await observed()
      const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const published = await result(
        session.propose(await running(fixture, batch.leadAttempt), {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [note],
            relies_on: { fields: ['identity'], sources: [note, set, cited] },
            markings: [{ observation_id: observation.id, text: ['LED'] }],
            candidates: [
              {
                mpn,
                manufacturer: 'Kingbright',
                confidence: 'high',
                sources: [{ kind: 'note', note_id: note.note_id }],
              },
            ],
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      await settleClear(fixture)
    },
    settleValues: () => ageNotices(batch, jobId, SETTLED_SECONDS),
    startFresh: async () => {
      const { attempt } = await now()
      return fixture.beforeClaim(() => replace(fixture, batchId, jobId, attempt!))
    },
    /** The lot's Research as Processing shows it. */
    shown: async () => {
      const read = await fixture.http(`/batches/${batchId}/processing`)
      const { jobs } = read.value as ProcessingSnapshotDto
      return jobs.find((job) => job.id === jobId)
    },
    /** The same in brief. Its outputs must be those the rule on which outputs count gives. */
    followsRule: async () => {
      const shown = (await shownJobs(batch)).get(jobId)
      // The states can differ: a lot whose media isn't ready reads as superseded.
      assert.deepEqual(shown?.outputs, (await ruledJobs(batch)).get(jobId)?.outputs)
      return shown
    },
    cancel: async () => {
      const cancelled = await fixture.beforeClaim(async () =>
        fixture.http(`/batches/${batchId}/processing/${jobId}/cancellation`, {
          expected_revision: await jobRevision(fixture, jobId),
        }),
      )
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
    },
    /** Research names the part, and its session is told once Match has taken that in. */
    amend: async () => {
      const { attempt } = await now()
      const { manifest } = await lotInputOf(fixture, attempt!)
      const named = { resolution: 'resolved', mpn: 'LTST-C190KRKT', manufacturer: 'Lite-On' }
      const published = await propose(
        fixture,
        await running(fixture, attempt!),
        amendment(manifest, named),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
      await settleClear(fixture)
      return String(published.id)
    },
  }
}

type Lot = Awaited<ReturnType<typeof researching>>

/** The lot's Research finished, then its session failed and recovery let the lot go. */
async function finishedThenFailed(t: TestHooks, of?: { ofPart: boolean }) {
  const lot = await researching(t, of)
  const output = await lot.finish()
  await lot.end('failed')
  await lot.pass()
  const { state, membership, attempt } = await lot.now()
  assert.deepEqual([state, membership], ['ready', 'finished'])
  return { ...lot, output, failedAttempt: attempt! }
}

describe('a notice to a lot whose group finished it and then failed', () => {
  test('starts it again when a count correction staled its output, and its next session reads it', async (t) => {
    const lot = await finishedThenFailed(t)

    await lot.count(12)
    assert.isTrue(await lot.stale(lot.output))
    const notices = await lot.unread()
    assert.lengthOf(notices, 1)
    await lot.pass()

    const next = await lot.now()
    assert.strictEqual(next.state, 'queued')
    assert.notStrictEqual(next.attempt, lot.failedAttempt)
    assert.deepEqual(await lot.unread(), notices)
    assert.isFalse(await lot.stale(await lot.finish()))
    assert.deepEqual(await lot.unread(), [])
    assert.strictEqual((await lot.now()).state, 'ready')
  })

  test('leaves it Done with its output shown while that is in force, until Start fresh', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const notices = await lot.unread()
    assert.lengthOf(notices, 1)

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt, attempts: 1 })
    const shown = await lot.shown()
    assert.deepInclude(shown, {
      state: 'ready',
      start_fresh: { allowed: true, settings_revision: '1' },
    })
    assert.include(shown?.proposals.map((proposal) => proposal.id) ?? [], lot.output)

    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
    assert.deepEqual(await lot.unread(), notices)
    await lot.finish()
    assert.deepEqual(await lot.unread(), [])
  })

  test('starts it once a note its output cites is replaced, which marks nothing stale', async (t) => {
    const lot = await finishedThenFailed(t)
    // The first session's input is older than the photos.
    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    const output = await lot.finish({ citesPhoto: true })
    await lot.end('failed')
    await lot.tell()
    await lot.pass()
    assert.isFalse(await lot.stale(output))
    const done = await lot.now()
    assert.deepInclude(done, { state: 'ready', membership: 'finished' })
    const notices = await lot.unread()
    assert.lengthOf(notices, 1)

    await lot.note(0, 20)
    assert.isTrue(await lot.stale(output))
    assert.isNull(await staleReason(lot.batch, output))
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'queued', attempts: done.attempts + 1 })
    assert.deepEqual(await lot.unread(), notices)
  })

  test('keeps showing its stale output once started again, also if that wait is cancelled', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    let cancelled = false
    const cancelWaiting = async () => {
      if (!cancelled && (await lot.now()).state === 'unclaimed') {
        assert.deepEqual((await lot.followsRule())!.outputs, [[lot.output, 'stale']])
        await lot.cancel()
        cancelled = true
      }
    }

    await lot.pass(Array<typeof cancelWaiting>(9).fill(cancelWaiting))

    assert.isTrue(cancelled)
    assert.isNull((await lot.now()).attempt)
    assert.deepEqual(await lot.followsRule(), {
      state: 'cancelled',
      outputs: [[lot.output, 'stale']],
    })
  })

  test('keeps an amendment that stands when a notice starts it again for its output', async (t) => {
    const lot = await researching(t)
    const amendment = await lot.amend()
    const output = await lot.finish()
    await lot.end('failed')
    await lot.pass()
    await lot.count(12)

    await lot.pass()

    const { state, attempts } = await lot.now()
    assert.deepEqual([state, attempts], ['queued', 2])
    assert.sameDeepMembers((await lot.followsRule())!.outputs, [
      [amendment, 'current'],
      [output, 'stale'],
    ])
  })

  test('starts it once the newest of its session’s outputs is stale, though an older one is not', async (t) => {
    const lot = await finishedThenFailed(t)
    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    const older = await lot.finish()
    const newer = await lot.finish({ citesPhoto: true })
    await lot.end('failed')
    await lot.tell()
    await lot.pass()
    const done = await lot.now()
    assert.deepInclude(done, { state: 'ready', membership: 'finished' })

    await lot.note(0, 20)
    assert.deepEqual([await lot.stale(older), await lot.stale(newer)], [false, true])
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'queued', attempts: done.attempts + 1 })
  })

  test('starts it with every notice that waited once one takes its output out of force', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const waiting = await lot.unread()
    await lot.pass()
    await lot.count(12)

    await lot.pass()

    assert.strictEqual((await lot.now()).state, 'queued')
    const unread = await lot.unread()
    assert.lengthOf(unread, 2)
    assert.includeMembers(unread, waiting)
  })

  test('is started once for a new identity, by Match, and its session reads what waited', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.tell()
    const waiting = await lot.unread()

    await lot.identify('KP-1')
    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), { state: 'queued', attempts: 2 })
    const unread = await lot.unread()
    assert.includeMembers(unread, waiting)
    assert.deepEqual((await lot.deliver()).keys, unread)
  })

  test('leaves a lot its session kept through a new identity there, and starts it once when that fails', async (t) => {
    const lot = await researching(t)
    await lot.finish()
    const kept = await lot.now()
    await lot.identify('KP-3216')
    const told = await lot.unread()
    assert.lengthOf(
      told.filter((key) => key.startsWith('match:')),
      1,
    )
    await lot.pass()
    await lot.pass()
    assert.deepEqual(await lot.now(), kept)

    await lot.end('failed')
    await lot.pass()
    await lot.pass()
    assert.deepInclude(await lot.now(), { state: 'queued', attempts: 2 })
    assert.deepEqual(await lot.unread(), told)

    // Its next session reads what Match told it, publishes and fails: that item starts nothing more.
    await lot.finish()
    const done = await lot.now()
    await lot.end('failed')
    await lot.pass()
    await lot.pass()
    assert.deepInclude(await lot.now(), { state: 'ready', attempt: done.attempt, attempts: 2 })
  })

  test('starts nothing while a changed value settles, and once when it has', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.quantity('480')
    assert.match((await lot.unread()).join(), /^value:/)
    assert.isTrue(await lot.stale(lot.output))
    await lot.pass()
    assert.strictEqual((await lot.now()).attempt, lot.failedAttempt)

    await lot.settleValues()
    await lot.pass()
    await lot.pass()

    const next = await lot.now()
    assert.deepEqual([next.state, next.attempts], ['queued', 2])
  })

  test('starts it in the pass that recovers it when its first notice comes in between', async (t) => {
    const lot = await researching(t)
    await lot.finish()
    await lot.end('failed')
    const { attempt } = await lot.now()
    const settled: unknown[] = []

    // Before the read of failed groups, before the recovery's transaction, then after it.
    const idle = async () => undefined
    await lot.pass([
      idle,
      idle,
      async () => {
        settled.push((await lot.now()).membership)
        await lot.count(12)
      },
    ])

    assert.deepEqual(settled, ['finished'])
    const next = await lot.now()
    assert.strictEqual(next.state, 'queued')
    assert.notStrictEqual(next.attempt, attempt)
  })

  test('gets its one retry when the session started for the notice fails before finishing', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    await lot.pass()
    await lot.end('failed')
    await lot.pass()
    const third = await lot.now()
    assert.deepEqual([third.state, third.attempts], ['queued', 3])

    await lot.end('failed')
    await lot.pass()

    const { state, attempts } = await lot.now()
    assert.deepEqual([state, attempts], ['failed', 3])
  })

  test('shows it Failed when its input has grown too large, until it fits again', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.changes.grow()
    await lot.count(12)
    const notices = await lot.unread()

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.shown(), {
      state: 'failed',
      start_fresh: { allowed: false, reason: 'processing_input_capacity', settings_revision: '1' },
    })
    assert.deepInclude(await lot.now(), { attempt: lot.failedAttempt, attempts: 1 })
    await lot.changes.shrink()
    assert.deepInclude(await lot.shown(), {
      start_fresh: { allowed: true, settings_revision: '1' },
    })
    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
    assert.deepEqual(await lot.unread(), notices)
  })

  test('is queued by Match for a new identity while its Part has a selected attachment, and starts once that ends', async (t) => {
    const lot = await finishedThenFailed(t, { ofPart: true })
    await lot.changes.attach()
    await lot.count(12)
    await lot.pass()
    const notices = await lot.unread()
    assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt })

    await lot.identify('KP-3216')
    await lot.pass()
    assert.deepInclude(await lot.now(), { state: 'unclaimed', attempt: null })
    assert.deepEqual((await lot.followsRule())?.outputs, [[lot.output, 'stale']])

    await lot.changes.detach()
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
    assert.includeMembers((await lot.deliver()).keys, notices)
  })

  // A lot reads as superseded for as long as its media isn't ready.
  for (const [block, unblock, why, reads] of [
    ['attach', 'detach', 'its Part has a selected attachment', 'ready'],
    ['add', 'decode', 'a photo of it is still being decoded', 'superseded'],
  ] as const) {
    test(`stays Done with its old output while ${why}, and starts once that ends`, async (t) => {
      const lot = await finishedThenFailed(t, { ofPart: true })
      const { attempts } = await lot.now()
      await lot.changes[block]()
      await lot.count(12)
      await lot.pass()
      await lot.pass()
      assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt })
      const shown = await lot.shown()
      assert.deepInclude(shown, { state: reads })
      assert.isFalse(shown?.start_fresh?.allowed)
      assert.include(shown?.proposals.map((proposal) => proposal.id) ?? [], lot.output)

      await lot.changes[unblock]()
      await lot.pass()
      assert.deepInclude(await lot.now(), { state: 'queued', attempts: attempts + 1 })
    })

    test(`is Failed on its attempt when it was too large while ${why}, once that ends`, async (t) => {
      const lot = await finishedThenFailed(t, { ofPart: true })
      await lot.changes.grow()
      await lot.changes[block]()
      await lot.count(12)
      await lot.pass()
      assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt })

      await lot.changes[unblock]()
      await lot.pass()

      assert.deepInclude(await lot.now(), { state: 'failed', attempt: lot.failedAttempt })
      assert.deepInclude(await lot.shown(), {
        state: 'failed',
        start_fresh: {
          allowed: false,
          reason: 'processing_input_capacity',
          settings_revision: '1',
        },
      })
    })
  }

  test('starts for an identity that came while it couldn’t be sealed, once its input fits', async (t) => {
    const lot = await finishedThenFailed(t, { ofPart: true })
    await lot.changes.grow()
    await lot.changes.add()
    await lot.identify('KP-3216')
    await lot.pass()
    await lot.changes.decode()
    await lot.pass()
    // Nothing failed under the new outcome, so it waits Done until it fits.
    assert.deepInclude(await lot.now(), { state: 'ready', attempt: lot.failedAttempt })

    await lot.changes.shrink()
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
  })

  test('is marked Failed, not queued, when it has more photos than one session takes', async (t) => {
    const lot = await finishedThenFailed(t)
    await seedNotedPhotos(lot.fixture, lot.batchId, lot.lotId, { count: 65, text: 'Bench.' })
    await lot.count(12)

    await lot.pass()
    await lot.pass()

    assert.deepInclude(await lot.now(), {
      state: 'failed',
      attempt: lot.failedAttempt,
      attempts: 1,
    })
    assert.deepInclude(await lot.shown(), {
      state: 'failed',
      blocked_code: 'media_input_capacity',
      start_fresh: { allowed: false, reason: 'media_input_capacity', settings_revision: null },
    })
  })

  test('leaves a paused batch’s lot as it is until Resume', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    const { pool } = lot.fixture.db
    await pool.query('INSERT INTO agent_batch_pause(batch_id,actor_id) VALUES($1,$2)', [
      lot.batchId,
      lot.fixture.identity.actor,
    ])
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'ready')

    await pool.query('DELETE FROM agent_batch_pause WHERE batch_id=$1', [lot.batchId])
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
  })

  test('is left Failed when its group before failed too, until Start fresh', async (t) => {
    const lot = await finishedThenFailed(t)
    await lot.count(12)
    await lot.pass()
    await lot.finish()
    await lot.end('failed')
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'ready')
    await lot.count(13)
    const notices = await lot.unread()

    await lot.pass()
    await lot.pass()

    const { state, attempts } = await lot.now()
    assert.deepEqual([state, attempts], ['failed', 2])
    assert.deepInclude(await lot.shown(), {
      state: 'failed',
      start_fresh: { allowed: true, settings_revision: '1' },
    })

    assert.strictEqual(await lot.startFresh(), 'accepted')
    await lot.pass()
    assert.deepEqual(await lot.unread(), notices)
    // Start fresh earns it another start for a notice.
    await lot.finish()
    await lot.end('failed')
    await lot.pass()
    await lot.count(14)
    await lot.pass()
    assert.strictEqual((await lot.now()).state, 'queued')
  })

  // A claimed input names its group, which takes about 80 bytes more than the lot's own input.
  test('that is just too large for a session is not started afresh, and keeps its place, finished or not', async (t) => {
    /** Characters that fit and that don't, between which the limit is. */
    let [fits, over] = [1, 8000]
    for (const finishes of [true, false]) {
      await cleanupScope(async (scope) => {
        const lot = await researching(scope)
        if (finishes) {
          await lot.finish()
          await lot.end('failed')
          await lot.pass()
        } else {
          for (const _ of [1, 2]) {
            await lot.end('failed')
            await lot.pass()
          }
        }
        const held = await lot.now()
        assert.deepInclude(held, {
          state: finishes ? 'ready' : 'failed',
          membership: finishes ? 'finished' : 'failed',
        })

        /** Whether Processing offers Start fresh with notes of this length. */
        const offered = async (length: number) => {
          await lot.note(1, length)
          const offer = (await lot.shown())!.start_fresh!
          assert.ok(offer.allowed || offer.reason === 'processing_input_capacity')
          return offer.allowed
        }
        await lot.note(0, 8000)
        assert.isTrue(await offered(fits))
        while (over - fits > 1) {
          const length = Math.floor((fits + over) / 2)
          if (await offered(length)) {
            fits = length
          } else {
            over = length
          }
        }
        assert.isFalse(await offered(over))
        assert.strictEqual(await lot.startFresh(), 'processing_input_capacity')
        await lot.pass()
        assert.deepEqual(await lot.now(), held)

        assert.isTrue(await offered(fits))
        assert.strictEqual(await lot.startFresh(), 'accepted')
        await lot.pass()
        assert.deepInclude(await lot.now(), { state: 'queued', attempts: held.attempts + 1 })
        // One character more is what was refused, and the input holds a note twice.
        assert.isAbove(await lot.inputSize(), MAX_PROCESSING_INPUT_BYTES - 2)
        // The other lot's limit is close by.
        ;[fits, over] = [fits - 100, over + 100]
      }, t)
    }
  })

  type Notice = 'told' | 'value' | 'count'
  type Turn = 'deliver' | 'acknowledge' | 'publish' | 'finished' | 'failed'
  /** What stops the lot's input being sealed, or makes it too large, and what ends that. */
  type Change = 'attach' | 'detach' | 'add' | 'decode' | 'grow' | 'shrink'
  type Event = Notice | Turn | Change | 'settle' | 'identify' | 'fresh'
  type Gap = Notice | Change | undefined
  type Step = Event | { pass: Gap[] }

  // Mostly ones that stale the output, as those start the lot again.
  const notice = fc.oneof(
    { weight: 6, arbitrary: fc.constant(undefined) },
    { weight: 2, arbitrary: fc.constant<Notice>('told') },
    { weight: 5, arbitrary: fc.constantFrom<Notice>('value', 'count') },
  )
  const mostly = fc.integer({ min: 0, max: 3 }).map((chance) => chance > 0)

  /** A notice that leaves the output in force, where there was one. */
  const milder = (name: Gap) => (isNotice(name) ? 'told' : name)
  const isNotice = (name: Gap) => name === 'told' || name === 'value' || name === 'count'
  const change = fc.constantFrom<Change>('attach', 'detach', 'add', 'decode', 'grow', 'shrink')
  const gap = fc.oneof({ weight: 7, arbitrary: notice }, { weight: 1, arbitrary: change })
  // A live session keeps the lot through a new identity, wherever in its turn that comes.
  const moment = fc.oneof(
    { weight: 16, arbitrary: notice },
    { weight: 2, arbitrary: fc.constant<'identify'>('identify') },
    { weight: 1, arbitrary: change },
  )

  /** Before a round's last event: often its input can't be sealed then, or has grown too large. */
  const troubles = fc.constantFrom<Change[]>(
    [],
    [],
    [],
    ['attach'],
    ['add'],
    ['grow', 'attach'],
    ['grow', 'add'],
    ['grow'],
  )
  const ends = { attach: 'detach', add: 'decode', grow: 'shrink' } as const

  /**
   * One turn and the pass after it, with a notice or none at every point between their calls, then
   * perhaps one more event and its pass. In half of the rounds what was published `stands` until
   * then, as finished work seldom would otherwise.
   */
  const round = fc
    .record({
      at: fc.array(moment, { minLength: 6, maxLength: 6 }),
      publishes: mostly,
      fails: mostly,
      stands: fc.boolean(),
      // From any step on: a pass that recovers, restarts and claims the lot takes eight.
      gaps: fc
        .tuple(fc.oneof(fc.constant(0), fc.nat({ max: 8 })), fc.array(gap, { maxLength: 6 }))
        .map(([idle, drawn]) => [...Array<Gap>(idle).fill(undefined), ...drawn]),
      troubles,
      then: fc.constantFrom(undefined, 'count', 'count', 'value', 'settle', 'identify', 'fresh'),
    })
    .map(({ at: drawn, publishes, fails, stands, gaps, troubles: had, then }) => {
      const at = drawn.map((name, index) =>
        !stands || index <= 2 ? name : name === 'identify' ? undefined : milder(name),
      )
      const turn: (Turn | undefined)[] = [
        'deliver',
        'acknowledge',
        publishes ? 'publish' : undefined,
        'finished',
        fails ? 'failed' : undefined,
      ]
      const events: (Step | undefined)[] = turn.flatMap((call, index) => [at[index], call])
      return [
        ...events,
        at[5],
        { pass: stands ? gaps.map(milder) : gaps },
        ...had,
        then,
        then && { pass: [] },
        // What stopped it ends first, then what made it too large, each with a pass to see it.
        ...had
          .toReversed()
          .flatMap((name): Step[] => [ends[name as keyof typeof ends], { pass: [] }]),
      ].filter((step): step is Step => step !== undefined)
    })

  // Notices land anywhere: before the turn, between its calls, a read's delivery and its
  // acknowledgement included, after it fails and between the reads and transactions of the pass that
  // recovers it, starts it again and claims it.
  test(
    'in any order, reaches a session, waits beside output in force or leaves the lot Failed',
    SEQUENCE_TIME,
    async (t) => {
      await check(
        'intake/finished-lot-notices',
        'one lot',
        [fc.array(round, { minLength: 4, maxLength: 5 })],
        (rounds) =>
          cleanupScope(async (scope) => {
            await sequence(await researching(scope, { ofPart: true }), rounds.flat())
          }, t),
      )
    },
  )

  async function sequence(lot: Lot, steps: Step[]) {
    let counted = 0
    let named = 0
    /** Groups that failed since the lot's identity changed, and since Start fresh. */
    let failures = 0
    let sinceFresh = 0
    /** The lot's output in force, and the attempt that published it. */
    let output: { id: string; attempt: string | null; citesPhoto: boolean } | undefined
    let published = 0
    /** A delivery its session hasn't acknowledged, and what it held. */
    let delivered: { token: string; attempt: string | null; keys: string[] } | undefined
    /** Every notice seen that no session has acknowledged, whatever became of the lot since. */
    const awaited = new Set<string>()
    const noteUnread = async () => {
      const unread = await lot.unread()
      unread.forEach((key) => awaited.add(key))
      return unread
    }
    /** Every notice seen and not acknowledged is still unread. */
    const noneLost = async (after: string) =>
      assert.sameMembers(await noteUnread(), [...awaited], `${after} lost a notice unread`)
    /** What is true of the lot's inputs now. */
    const inputs = { attached: false, undecoded: false, large: false }
    const sealable = () => !inputs.attached && !inputs.undecoded
    /** Whether its inputs were ever too large, as a lot that fails with no attempt must have been. */
    let outgrown = false
    /**
     * Match gave the lot another outcome while its media couldn't be used and no session held it, so
     * it queued nothing. A finished lot waits for the pass until it fits.
     */
    let passedOver = false
    const setter = (key: keyof typeof inputs, value: boolean, name: Change) => async () => {
      if (inputs[key] !== value) {
        inputs[key] = value
        // The photo's note is replaced.
        if (key === 'large' && output?.citesPhoto) {
          output = undefined
        }
        await lot.changes[name]()
        outgrown ||= inputs.large
      }
    }
    const alter = {
      attach: setter('attached', true, 'attach'),
      detach: setter('attached', false, 'detach'),
      add: setter('undecoded', true, 'add'),
      decode: setter('undecoded', false, 'decode'),
      grow: setter('large', true, 'grow'),
      shrink: setter('large', false, 'shrink'),
    }
    const live = async () => {
      const { attempt, membership, failed } = await lot.now()
      return attempt !== null && membership === 'active' && !failed
    }
    /** Whether its session has yet to acknowledge the identity Match gave it, and can't publish. */
    const behind = async () => (await lot.unread()).some((key) => key.startsWith('match:'))
    const send = {
      told: () => lot.tell(),
      value: async () => {
        counted += 1
        output = undefined
        await lot.quantity(String(counted))
      },
      count: async () => {
        counted += 1
        output = undefined
        await lot.count(counted)
      },
    }
    /** Waking notices nobody has read; one still settling wakes nobody yet. */
    const waking = async () => {
      await lot.settleValues()
      return lot.unread()
    }
    const land = { ...send, ...alter }
    const run = {
      ...land,
      deliver: async () => {
        if (await live()) {
          const { attempt } = await lot.now()
          const { token, keys } = await lot.deliver()
          assert.deepEqual(keys, await lot.unread(), 'a notice was not delivered')
          delivered = token ? { token, attempt, keys } : undefined
        }
      },
      acknowledge: async () => {
        if (delivered && (await live()) && (await lot.now()).attempt === delivered.attempt) {
          const { token, keys } = delivered
          const later = (await lot.unread()).filter((key) => !keys.includes(key))
          await lot.acknowledge(token)
          assert.deepEqual(await lot.unread(), later, 'acknowledged what it was not given')
          keys.forEach((key) => awaited.delete(key))
        }
        delivered = undefined
      },
      publish: async () => {
        if ((await live()) && !(await behind())) {
          const { attempt } = await lot.now()
          // Every other output that can cites the note that growing and shrinking replace.
          const held = await lot.photoNote()
          published += held ? 1 : 0
          const photo = published % 2 ? held : undefined
          output = { id: await lot.publish(photo), attempt, citesPhoto: photo !== undefined }
        }
      },
      finished: async () => {
        if (await live()) {
          await lot.end('finished')
        }
      },
      failed: async () => {
        if (await live()) {
          failures += 1
          sinceFresh += 1
          await lot.end('failed')
        }
      },
      settle: () => lot.settleValues(),
      identify: async () => {
        named += 1
        output = undefined
        passedOver = !sealable()
        failures = 0
        const kept = await live()
        const { attempt } = await lot.now()
        await lot.identify(`KP-${named}`)
        const after = await lot.now()
        if (kept) {
          passedOver = false
          assert.strictEqual(after.attempt, attempt, 'its session lost the lot')
          assert.isTrue(await behind(), 'its session was not told')
        }
      },
      fresh: async () => {
        const { state, attempt } = await lot.now()
        if (state === 'failed' && attempt && sealable() && !inputs.large) {
          await lot.pass()
          if ((await lot.now()).state === 'failed') {
            failures = 0
            sinceFresh = 0
            assert.strictEqual(await lot.startFresh(), 'accepted')
          }
        }
      },
    }
    for (const step of steps) {
      const before = await lot.now()
      const unread = await lot.unread()
      // Output that goes out of force once the pass has looked is left for the next pass.
      const stood = output !== undefined && output.attempt === before.attempt
      const urgent = stood ? [] : unread.filter((key) => !key.startsWith('value:'))
      if (typeof step === 'string') {
        await run[step]()
      } else {
        const large = inputs.large || step.pass.includes('grow')
        const still =
          sealable() &&
          !(passedOver && large) &&
          !step.pass.some((name) => name === 'attach' || name === 'add')
        await lot.pass(
          step.pass.map((name) => async () => {
            if (name) {
              await land[name]()
              // Noted at once, so the rest of the pass can't lose it unseen.
              await noteUnread()
            }
          }),
        )
        const after = await lot.now()
        if (after.attempts > before.attempts) {
          passedOver = false
          assert.isAtMost(failures, 2, 'started again past the limit')
          if (failures === 2) {
            const left = await lot.membershipIn(before.attempt!)
            assert.notStrictEqual(left, 'finished', 'a notice started it after two failures')
          }
        }
        if (after.state === 'failed' && before.state !== 'failed' && !large) {
          assert.isAtLeast(sinceFresh, 2, 'failed with a start left')
        }
        if (!unread.length && before.state === 'ready' && step.pass.every((name) => !name)) {
          assert.deepEqual(after, before, 'finished work started again for nothing')
        }
        if (
          still &&
          urgent.length &&
          after.state === 'ready' &&
          after.attempt !== output?.attempt
        ) {
          assert.strictEqual(after.membership, 'active', 'a pass left a notice with no session')
        }
      }
      await noneLost(JSON.stringify(step))
      // Whatever happens to it, the operator still sees a lot a session has worked on.
      assert.isDefined(await lot.followsRule(), `${JSON.stringify(step)} hid the lot`)
      if (output) {
        const after = await lot.now()
        assert.isFalse(await lot.stale(output.id), `${JSON.stringify(step)} lost work that stands`)
        if (step !== 'fresh') {
          assert.strictEqual(after.attempt, output.attempt, 'started work that stands again')
        }
        if (typeof step !== 'string' && after.membership === 'finished') {
          assert.strictEqual(after.state, 'ready', 'finished work does not read as Done')
        }
      }
    }
    await alter.detach()
    await alter.decode()
    await alter.shrink()
    // Everything still unread reaches a session or waits beside the output in force, or the
    // operator sees the lot Failed.
    await waking()
    await noneLost('clearing what held the lot')
    await lot.pass()
    await noneLost('the next pass')
    await lot.pass()
    await noneLost('the pass after it')
    const settled = await lot.now()
    const waits = await waking()
    if (settled.state === 'ready' && settled.membership === 'finished' && !output) {
      assert.deepEqual(waits, [], 'a notice was left with no session to read it')
    }
    assert.notStrictEqual(settled.state, 'unclaimed', 'the lot waits for a session it can have')
    if (settled.state === 'failed' && settled.attempt) {
      assert.deepInclude(await lot.shown(), {
        start_fresh: { allowed: true, settings_revision: '1' },
      })
    } else if (settled.state === 'failed') {
      assert.isTrue(outgrown, 'failed with no attempt, though its inputs always fitted')
      assert.deepInclude(await lot.shown(), { blocked_code: 'media_input_capacity' })
    }
    // With nothing new, more passes start nothing.
    await lot.pass()
    await noneLost('a pass with nothing new')
    assert.deepEqual(await lot.now(), settled)
    if (output && settled.membership === 'finished') {
      const proposals = (await lot.shown())?.proposals.map((proposal) => proposal.id)
      assert.include(proposals ?? [], output.id, 'the output in force is not shown')
      assert.strictEqual(await lot.startFresh(), 'accepted')
      await lot.pass()
      assert.deepEqual(await lot.unread(), waits, 'its next session is not given what waited')
    }
  }
})
