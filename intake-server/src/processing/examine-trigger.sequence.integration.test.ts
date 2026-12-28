import type { MediaEditDto, RevisionChangeDto } from '@invimport/contracts'
import { runs } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { acknowledgeSessionInbox } from '#/agents/tools/inbox.service.ts'
import { transaction } from '#/db/database.ts'
import { grantMedia } from '#/media/grants.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { isLeadEvidence } from '#/media/lead-evidence.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { markFetched } from '#test/support/fetched-media.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { processingFixture } from '#test/support/processing.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { triggerExamine } from './examine-trigger.service.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'

useSystemClock()

const ROUNDS = 5
/** Each undoes itself when repeated, but for `ungroup`, which empties the group for good. */
const CHANGES = ['link', 'link', 'link', 'group', 'group', 'remove', 'remove', 'ungroup'] as const
type Event = (typeof CHANGES)[number] | 'observe' | 'fresh' | 'sweep' | 'read'

type Fixture = Awaited<ReturnType<typeof processingFixture>>

/** A batch of fetched datasheets nobody linked and one upload, and what the lead has of it. */
async function leadWorld(fixture: Fixture, labels: readonly string[]) {
  const { batch } = await fixture.seedCapture()
  const { pool } = fixture.db
  const media = mediaEditor(fixture.api.pool, fixture.config, batch.id)
  const files: { evidence: string; version: string }[] = []
  for (const label of [...labels, 'upload']) {
    const file = await seedPhoto(fixture, batch.id, { width: 612, height: 792 }, label)
    if (label !== 'upload') {
      await markFetched(pool, file.evidence, `https://maker.example/${label}.pdf`)
    }
    files.push(file)
  }
  let shown = await media.applied({ kind: 'group', label: 'Bench' })
  let bench = shown.groups[0]!.id
  const observed = new Set<string>()
  const linked = new Set<string>()
  const grouped = new Set<string>()
  const removed = new Set<string>()
  /** The notices the lead should hold by now, by version, in no order. */
  const expected: string[] = []
  /** The files a notice should have said were deleted. */
  const deleted = new Set<string>()
  let replaced = 0

  const lead = async () => {
    const { rows } = await pool.query<{ job: string; attempt: string; revision: string }>(
      `SELECT id AS job, current_attempt_id AS attempt, revision::text FROM processing_job
        WHERE batch_id=$1 AND stage='examine'`,
      [batch.id],
    )
    return rows[0]
  }

  /** The versions sealed in the lead's current manifest. */
  const manifest = async (attempt: string) => {
    const { rows } = await pool.query<{ manifest: string }>(
      `SELECT convert_from(i.manifest_bytes,'UTF8') AS manifest FROM processing_attempt a
         JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
      [attempt],
    )
    const { manifest: bytes, sha256 } = JSON.parse(rows[0]!.manifest).media
    const inputs = decodeMediaInputs(Buffer.from(bytes, 'utf8'), Buffer.from(sha256, 'hex'))
    return inputs.versions.map((version) => version.versionId)
  }

  const notices = async (job: string) => {
    const { rows } = await pool.query<{ version: string }>(
      `SELECT payload->>'version_id' AS version FROM agent_session_inbox
        WHERE session_lineage_id=$1 AND kind='evidence'`,
      [job],
    )
    return rows.map((row) => row.version)
  }

  /** What the lead's notices last said of each file, and every file one said was deleted. */
  const heard = async (job: string) => {
    const { rows } = await pool.query<{ kind: string; payload: Record<string, unknown> }>(
      `SELECT kind, payload FROM agent_session_inbox
        WHERE session_lineage_id=$1 AND kind IN ('evidence','revision') ORDER BY seq`,
      [job],
    )
    const last = new Map<string, 'present' | 'deleted'>()
    const gone = new Set<string>()
    for (const { kind, payload } of rows) {
      if (kind === 'evidence') {
        last.set(String(payload.evidence_id), 'present')
        continue
      }
      for (const told of (payload.changes ?? []) as RevisionChangeDto[]) {
        if (told.kind === 'evidence' && told.removed) {
          last.set(told.evidence_id, 'deleted')
          gone.add(told.evidence_id)
        }
      }
    }
    return { last, gone }
  }

  const change = async (made: MediaEditDto['change']) => {
    const next = await media.edit(made, { revision: shown.revision })
    if ('refused' in next) {
      throw new Error(`media_edit_refused:${next.refused}`)
    }
    shown = next
  }

  /** The present files that are the lead's to examine, by Capture's form of the rule. */
  const leads = () => {
    const ids = new Set(shown.evidence.filter(isLeadEvidence).map((item) => item.id))
    return files.filter((file) => ids.has(file.evidence)).map((file) => file.version)
  }

  /** Whether the lead is told that a file was deleted or restored: it is its own, or it knows of it. */
  const isTold = async ({ evidence, version }: (typeof files)[number]) => {
    const current = await lead()
    return (
      current !== undefined &&
      (leads().includes(version) ||
        expected.includes(version) ||
        deleted.has(evidence) ||
        (await manifest(current.attempt)).includes(version))
    )
  }

  /** The lead was told of each deletion it should have been, and of no present file last. */
  async function checkHeard() {
    const current = await lead()
    if (!current) {
      return
    }
    const { last, gone } = await heard(current.job)
    assert.sameMembers([...gone], [...deleted])
    assert.sameMembers(await notices(current.job), expected)
    const wrong = files.filter(
      ({ evidence }) => !removed.has(evidence) && last.get(evidence) === 'deleted',
    )
    assert.deepEqual(wrong, [], 'the lead last heard that a present file was deleted')
  }

  /** A sweep tells the lead of exactly the files it has neither in its manifest nor by notice. */
  async function sweep() {
    const before = await lead()
    const due = leads().filter((version) => !observed.has(version))
    const { created, notified, failed } = await triggerExamine(
      fixture.writer.pool,
      fixture.config,
      { quietMs: 0 },
    )
    assert.deepEqual(failed, [])
    const after = await lead()
    assert.lengthOf(created, !before && due.length ? 1 : 0)
    if (!before) {
      assert.deepEqual(notified, [])
      if (after) {
        assert.sameMembers(await manifest(after.attempt), leads())
      }
      return
    }
    const sealed = await manifest(before.attempt)
    const missing = due.filter(
      (version) => !sealed.includes(version) && !expected.includes(version),
    )
    assert.sameMembers(notified, missing)
    expected.push(...missing)
    assert.sameMembers(await notices(before.job), expected)
  }

  /** Start fresh, as for a session that can't be resumed. */
  async function fresh() {
    const current = await lead()
    if (!current) {
      return
    }
    await pool.query(
      "UPDATE agent_session SET session_state='resume_unavailable' WHERE attempt_id=$1",
      [current.attempt],
    )
    const { rows } = await pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_batch WHERE id=$1',
      [batch.id],
    )
    const config = { ...fixture.config, profileId: 'synthetic-session/1' as const }
    replaced += 1
    await replaceSession(fixture.api.pool, config, batch.id, current.job, `fresh-${replaced}`, {
      expected_capture_revision: rows[0]!.revision,
      expected_revision: current.revision,
      attempt_id: current.attempt,
    })
    assert.sameMembers(await manifest((await lead())!.attempt), leads())
  }

  async function observe(version: string) {
    await pool.query(
      `INSERT INTO capture_evidence_observation(id,batch_id,evidence_version_id,page,region,readings,origin,operator_edited,revision)
       VALUES(gen_random_uuid(),$1,$2,1,$3,$4,'operator',true,1)`,
      [
        batch.id,
        version,
        { kind: 'pixels', x: 0, y: 0, width: 8, height: 8, source_width: 612, source_height: 792 },
        { markings: ['0603'] },
      ],
    )
    observed.add(version)
  }

  const toggle = (set: Set<string>, id: string) => {
    if (!set.delete(id)) {
      set.add(id)
    }
    return set.has(id)
  }

  async function step(event: Event, file: (typeof files)[number]) {
    await act(event, file)
    await checkHeard()
  }

  async function act(event: Event, file: (typeof files)[number]) {
    const { evidence: evidence_id, version } = file
    if (event === 'sweep') {
      await sweep()
    } else if (event === 'fresh') {
      await fresh()
    } else if (event === 'read') {
      const current = await lead()
      if (current) {
        await transaction(pool, (client) =>
          acknowledgeSessionInbox(client, current.job, current.attempt, 1_000n),
        )
      }
    } else if (event === 'remove') {
      if (toggle(removed, evidence_id)) {
        if (await isTold(file)) {
          deleted.add(evidence_id)
        }
        await change({ kind: 'remove', evidence_ids: [evidence_id] })
        return
      }
      await change({ kind: 'restore', evidence_ids: [evidence_id] })
      if (await isTold(file)) {
        expected.push(version)
      }
    } else if (event === 'ungroup') {
      // Deleted members leave with the rest, and the group is retired, so the next is a new one.
      grouped.clear()
      await change({ kind: 'ungroup', group_id: bench })
      await change({ kind: 'group', label: 'Bench' })
      bench = shown.groups[0]!.id
    } else if (removed.has(evidence_id)) {
      return
    } else if (event === 'observe') {
      await observe(version)
    } else if (event === 'link') {
      const subject_id = batch.lots[0]!.id
      const now = toggle(linked, evidence_id)
      await change({ kind: 'link', evidence_id, subject_id, linked: now })
    } else {
      const group_id = toggle(grouped, evidence_id) ? bench : null
      await change({ kind: 'move', evidence_id, group_id })
    }
  }

  return { files, step, told: expected as readonly string[] }
}

describe('examine-trigger over sequences', () => {
  async function withFixture(run: (fixture: Fixture) => Promise<void>) {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    // Only a `/7` lead's notices name the files that were deleted.
    fixture.config.syntheticRoute = 'local'
    try {
      await grantMedia(fixture.db.pool, fixture.api.name, 'api')
      await run(fixture)
    } finally {
      await fixture.dispose()
    }
  }

  test('a file unlinked while the lead was started fresh is told to it once linked again, once', async () => {
    await withFixture(async (fixture) => {
      const { files, step, told } = await leadWorld(fixture, ['fetched'])
      const [file] = files as [(typeof files)[number]]
      const through = async (...events: Event[]) => {
        for (const event of events) {
          await step(event, file)
        }
      }
      await through('link', 'sweep', 'link', 'fresh', 'sweep')
      assert.deepEqual(told, [])

      await through('link', 'sweep')
      assert.deepEqual(told, [file.version])
      // A notice stays with the job, so a later attempt has it, read or not.
      await through('sweep', 'read', 'link', 'fresh', 'link', 'sweep')
      assert.deepEqual(told, [file.version])
    })
  })

  test('a file the lead was told was deleted is told back to it, whoever’s it is when restored', async () => {
    await withFixture(async (fixture) => {
      for (const { before, after } of [
        // The lead has it, in its manifest and then by a notice; the upload opens the second lead.
        { before: ['group', 'sweep'], after: ['link', 'sweep'] },
        { before: ['sweep', 'group', 'sweep'], after: ['link', 'sweep'] },
        // It never reached the lead, and Start fresh seals it before a check would tell of it.
        { before: ['sweep', 'group'], after: ['link', 'fresh', 'sweep'] },
      ] as const) {
        const { files, step, told } = await leadWorld(fixture, ['fetched'])
        const [file] = files as [(typeof files)[number]]
        for (const event of [...before, 'remove', 'ungroup', 'remove'] as const) {
          await step(event, file)
        }
        assert.strictEqual(told.at(-1), file.version)
        const heard = told.length
        for (const event of after) {
          await step(event, file)
        }
        assert.lengthOf(told, heard, 'and not told again by the check')
      }
    })
  })

  test('the lead’s manifest and notices hold every file it has to examine, whatever came between sweeps', async () => {
    await withFixture(async (fixture) => {
      for (let seed = 1; seed <= runs('intake/examine-lead-evidence'); seed += 1) {
        const next = seededRandom(seed)
        const { files, step } = await leadWorld(fixture, ['first', 'second', 'third'])
        const trace: string[] = []
        const run = async (event: Event, index = 0) => {
          trace.push(event === 'fresh' || event === 'sweep' ? event : `${event} ${index}`)
          await step(event, files[index]!)
        }
        const changes = async () => {
          for (let left = 1 + Math.floor(next() * 3); left > 0; left -= 1) {
            const index = Math.floor(next() * files.length)
            await run(pick(next, CHANGES), index)
          }
        }
        try {
          await changes()
          await run('sweep')
          for (let round = 0; round < ROUNDS; round += 1) {
            await changes()
            if (next() < 0.6) {
              await run('fresh')
            }
            if (next() < 0.6) {
              await changes()
            }
            if (next() < 0.2) {
              await run(pick(next, ['observe', 'read'] as const), pick(next, [...files.keys()]))
            }
            await run('sweep')
          }
        } catch (error) {
          throw new Error(`seed ${seed}: ${trace.join(', ')}`, { cause: error })
        }
      }
    })
  })
})
