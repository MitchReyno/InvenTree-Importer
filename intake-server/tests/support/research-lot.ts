import { randomUUID } from 'node:crypto'
import { assert } from 'vitest'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { edit, snapshotOf } from './batch-routes.ts'
import { replace } from './continuation.ts'
import { catalogue } from './field-figures.ts'
import { formedBatch, settleClear } from './lot-pipeline.ts'
import { recordsWithProcessing } from './records-read.ts'
import { shownJobs } from './shown-outputs.ts'
import { citations, result, tools } from './stage-outputs.ts'
import { inputOf, running } from './stage-sessions.ts'
import { sha256 } from '#/digest.ts'
import { setSessionState } from '#/agents/session/session-transition.service.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'

const EVIDENCE = { confidence: 'medium' as const }

/**
 * A lot in Research whose Part the operator started, in a batch Match has cleared. `grouped` puts
 * it in a session with another lot whose job numbers the session's attempts.
 */
export async function researchingLot(t: TestHooks, { grouped = false } = {}) {
  const batch = await formedBatch(t, {
    note: grouped ? '16 MHz crystal; LED 0603 red ×500' : 'LED 0603 red ×500',
    profileId: 'shared-vm-agent/4',
    ...(grouped ? { lotsPerSession: { research: 2, images: 2 } } : {}),
  })
  const { fixture, batchId } = batch
  const { pool } = fixture.db
  const session = tools(batch)
  const lots = (await snapshotOf(fixture, batchId)).lots.filter((lot) => lot.origin === 'agent')
  const { category } = await catalogue(batch)
  const spec = {
    name: 'LED',
    category,
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  for (const { id } of lots) {
    await edit(fixture, batchId, { kind: 'start_part', label: 'LED', lot_ids: [id], spec })
  }
  await settleClear(fixture)
  const held = await pool.query<{ lot: string; job: string }>(
    `SELECT j.subject_id AS lot, j.id AS job FROM processing_job j
     JOIN processing_attempt a ON a.id=j.current_attempt_id
     WHERE j.batch_id=$1 AND j.stage='research' AND (a.job_id=j.id)=$2`,
    [batchId, !grouped],
  )
  assert.lengthOf(held.rows, 1)
  const { lot: lotId, job: jobId } = held.rows[0]!

  const now = async () =>
    (
      await pool.query<{ state: string; attempt: string | null; revision: string }>(
        `SELECT state, current_attempt_id AS attempt, revision::text AS revision
         FROM processing_job WHERE id=$1`,
        [jobId],
      )
    ).rows[0]
  /** The lot's own input in the session, not that of the lot its group is numbered on. */
  const manifestOf = async (attempt: string) => {
    const input = await pool.query<{ manifest_bytes: Buffer }>(
      `SELECT i.manifest_bytes FROM processing_attempt_lot m
       JOIN processing_input i ON i.id=m.input_id WHERE m.attempt_id=$1 AND m.job_id=$2`,
      [attempt, jobId],
    )
    return JSON.parse(input.rows[0]!.manifest_bytes.toString('utf8')) as ProcessingInputV7Dto
  }
  const partOf = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = snapshot.lots.find(({ id }) => id === lotId)!
    return snapshot.parts.find(({ id }) => id === lot.part_subject_id)!
  }
  const observed = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = snapshot.lots.find(({ id }) => id === lotId)!
    const observation = snapshot.evidence_observations.find(
      ({ id }) => id === lot.evidence_observation_ids[0],
    )
    return { snapshot, lot, observation }
  }
  const propose = async (proposal: object) => {
    const { attempt } = await now()
    const manifest = await manifestOf(attempt!)
    const { note, reliesOn } = citations(manifest)
    return result(
      session.propose(await running(fixture, attempt!), {
        proposal: { subject_id: lotId, sources: [note], relies_on: reliesOn, ...proposal },
      }),
    )
  }
  /** The note of the batch's photo, with its media's revision. */
  const photoNote = async () => {
    const { rows } = await pool.query<{
      id: string
      text: string
      evidence_id: string
      revision: string
    }>(
      `SELECT n.id, n.text, n.evidence_id, m.revision::text FROM media_evidence_note n
       JOIN media_batch m ON m.batch_id=n.batch_id
       WHERE n.batch_id=$1 ORDER BY n.revision DESC LIMIT 1`,
      [batchId],
    )
    return rows[0]!
  }
  const said = async (value: object) => {
    const manifest = await manifestOf((await now()).attempt!)
    return { ...value, ...EVIDENCE, sources: [citations(manifest).note] }
  }

  return {
    batch,
    jobId,
    lotId,
    now,
    /** The operator gives the lot a Part of its own that isn't described yet. */
    changePart: async () => {
      const label = 'Another LED'
      const { parts } = await edit(fixture, batchId, { kind: 'add_part', label })
      await edit(fixture, batchId, {
        kind: 'lot',
        id: lotId,
        part_subject_id: parts.find((part) => part.label === label)!.id,
      })
    },
    /**
     * Research's own output, naming the Part and maybe its datasheet, and citing the photo's note
     * when asked to; undefined when refused.
     */
    publish: async (name: string, datasheet?: string, { citesPhoto = false } = {}) => {
      const { observation } = await observed()
      const manifest = await manifestOf((await now()).attempt!)
      const { note, reliesOn } = citations(manifest)
      const page = datasheet ? { kind: 'web_page', url: datasheet } : undefined
      const cited: object[] = [note]
      if (citesPhoto) {
        const { id, text } = await photoNote()
        cited.push({
          kind: 'note',
          note_id: id,
          text_sha256: sha256(Buffer.from(text, 'utf8')).toString('hex'),
        })
      }
      const counted = observation && {
        kind: 'evidence_observation',
        evidence_observation_id: observation.id,
        revision: observation.revision,
      }
      const published = await propose({
        schema_version: 'research/1',
        summary: 'A red LED.',
        relies_on: { ...reliesOn, sources: [...reliesOn.sources, ...(counted ? [counted] : [])] },
        name: await said({ text: name }),
        sources: cited,
        ...(page
          ? { sources: [...cited, page], datasheet: { url: page.url, sources: [page] } }
          : {}),
      })
      return published.ok ? String(published.id) : undefined
    },
    amend: async (mpn: string) => {
      const evidence = await said({})
      const published = await propose({
        schema_version: 'research-identity/1',
        summary: 'A likely part number.',
        resolution: 'resolved',
        mpn,
        mpn_evidence: evidence,
        manufacturer: 'Lite-On',
        manufacturer_evidence: evidence,
      })
      return published.ok ? String(published.id) : undefined
    },
    settle: async () => {
      await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
      await settleClear(fixture)
    },
    end: async (state: 'finished' | 'failed') => {
      const { attempt } = await now()
      await running(fixture, attempt!)
      await transaction(fixture.runner.pool, (client) =>
        setSessionState(client, attempt!, jobId, state),
      )
    },
    /** Start fresh, leaving the lot waiting or having a session claim it. */
    fresh: async (claimed: boolean) => {
      const { attempt } = await now()
      const run = () => replace(fixture, batchId, jobId, attempt!)
      return claimed ? run() : fixture.beforeClaim(run)
    },
    cancel: async () => {
      const { attempt, revision } = await now()
      const path = `/batches/${batchId}/processing/${jobId}/cancellation`
      const body = { expected_revision: revision, ...(attempt ? { attempt_id: attempt } : {}) }
      return (await fixture.beforeClaim(() => fixture.http(path, body))).status
    },
    start: async () =>
      (
        await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
          subject_ids: [lotId],
          stages: ['research'],
        })
      ).status,
    /** Examine says what the lot is again, which has Match search and queue it. */
    identify: async (mpn: string) => {
      const { lot, observation } = await observed()
      if (!observation) {
        return
      }
      const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const cited = {
        kind: 'evidence_observation',
        evidence_observation_id: observation.id,
        revision: observation.revision,
      }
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
      assert.isTrue(published.ok, JSON.stringify(published))
    },
    /** The operator corrects the count Research relied on. */
    count: async (visible_count: number) => {
      const { observation } = await observed()
      if (observation) {
        await edit(fixture, batchId, {
          kind: 'observation',
          observation_id: observation.id,
          evidence_version_id: observation.evidence_version_id,
          page: observation.page,
          region: observation.region,
          visible_count,
        })
      }
    },
    /** The operator rewrites the note of the batch's photo. */
    replaceNote: async (text: string) => {
      const { evidence_id, revision } = await photoNote()
      await editMedia(pool, fixture.config, batchId, randomUUID(), {
        expected_revision: revision,
        change: { kind: 'evidence_note', evidence_id, text },
      })
    },
    /** The operator moves what was seen of the lot to another. */
    regroup: async () => {
      const { snapshot, observation } = await observed()
      const other = snapshot.lots.find(({ id, retired }) => id !== lotId && !retired)
      if (observation && other) {
        const change = {
          kind: 'observation_move',
          observation_id: observation.id,
          lot_id: other.id,
        }
        await fixture.beforeClaim(() => edit(fixture, batchId, change))
      }
    },
    retire: async () => {
      const half = (label: string) => ({ label, quantity: '10' })
      const split = await operatorReviewService(fixture.db.pool, fixture.config).restructure(
        batchId,
        randomUUID(),
        {
          expected_revision: (await snapshotOf(fixture, batchId)).revision,
          preview: false,
          change: { kind: 'split_lot', lot_id: lotId, children: [half('One'), half('Two')] },
        },
      )
      assert.strictEqual(split.status, 'applied')
    },
    /** The operator gives the Part this name, as confirming a proposed one does. */
    name: async (name: string) => {
      const part = await partOf()
      const held = part.choice.mode === 'create' ? part.choice.spec : spec
      await edit(fixture, batchId, {
        kind: 'part',
        id: part.id,
        choice: { mode: 'create', spec: { ...held, name } },
      })
    },
    /** The Part's record, and every record of the batch. */
    records: async () => {
      const { records } = (await recordsWithProcessing(fixture.api.pool, fixture.config, batchId))
        .records
      const part = await partOf()
      return { all: records, part: records.find(({ key }) => key === `part:${part.id}`)! }
    },
    shown: async () => (await shownJobs(batch)).get(jobId),
  }
}
