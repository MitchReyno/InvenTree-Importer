import assert from 'node:assert/strict'
import type { TestHooks } from '@invimport/test-kit'
import type { AgentSelectionDto } from '@invimport/contracts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from './agent-settings.ts'
import { formedBatch } from './lot-pipeline.ts'
import { receiptAttempts } from './stage-sessions.ts'
import { sessionLineageFor } from '#/processing/lot-groups.service.ts'

/** A queued lot session of a formed batch, as a test runs or cancels it. */
export interface LotSession {
  job: string
  attempt: string
  batch: string
  /** The lot group's lineage, which names the session's directory in the guest. */
  lineage: string
}

/**
 * The photo note's items: the lead forms one lot for each. The first two are `formedBatch`'s
 * default note, so two sessions reuse its sealed batch. Ten cover the VM smoke rows' largest
 * session limit (`sessionLimit`, `vm-smoke.ts`) plus the two the capacity row queues past it.
 */
const NOTE_ITEMS = [
  '16 MHz crystal',
  'LED 0603 red ×500',
  '10k resistor 0603',
  '100 nF capacitor 0402',
  '1N4148 diode',
  'BC547 transistor',
  '22 pF capacitor 0603',
  'LM358 op amp',
  'NE555 timer',
  '470 uF capacitor',
]

type LotSessionOptions = {
  count: number
  selection: AgentSelectionDto
  sessionConcurrency: number
  /** `shared-vm-agent/4` unless given. */
  profileId?: 'shared-vm-agent/4' | 'native-agent/3'
}

/**
 * A formed stage batch with `count` lots whose Research Match has settled, and no session queued:
 * the lead forms the lots, Match settles them, and every successor sealed then is cancelled, so
 * none holds a place in the slot queue (`queuedAhead`, `src/agents/session/slots.service.ts`).
 * The settings name `selection`, one lot a session. `startSessions` then starts each lot's
 * Research through the Start route, as the operator does, one at a time, so the sessions queue in
 * the order it returns them. A `/7` lot session runs only once Match has settled its lot
 * (`matchGate`, `src/processing/match/gate.service.ts`), which an Examine lead never waits for.
 */
export async function formedLotBatch(t: TestHooks, options: LotSessionOptions) {
  if (options.count < 1 || options.count > NOTE_ITEMS.length) {
    throw new Error(`lot_session_count: ${options.count}`)
  }
  const note = NOTE_ITEMS.slice(0, Math.max(2, options.count)).join('; ')
  const profileId = options.profileId ?? 'shared-vm-agent/4'
  const formed = await formedBatch(t, { stageInputs: true, profileId, note })
  const { fixture, batchId } = formed
  const current = await fixture.http('/agent-settings')
  await saveAgentSettings(
    fixture.api.pool,
    fixture.config,
    singleProvider({
      expected_revision: (current.value as { revision: string }).revision,
      selection: options.selection,
      session_concurrency: options.sessionConcurrency,
      lots_per_session: { research: 1, images: 1 },
      web: { public_pages: false, prefer_datasheets: false },
    }),
  )
  // The lead's lots, which Match settled and queued Research for; the seeded packets are not.
  const researched = await fixture.db.pool.query<{ subject_id: string }>(
    "SELECT subject_id FROM processing_job WHERE batch_id=$1 AND stage='research'",
    [batchId],
  )
  const subjects = new Set(researched.rows.map((row) => row.subject_id))
  const lots = (await formed.read()).lots.filter((lot) => subjects.has(lot.id))
  assert.ok(lots.length >= options.count, `the lead formed ${lots.length} lots`)
  await cancelSuccessors(fixture, batchId)
  const queued = await fixture.db.pool.query(
    `SELECT s.attempt_id FROM agent_session s JOIN processing_attempt a ON a.id=s.attempt_id
     WHERE s.session_state='queued' AND a.state NOT IN ('cancelled','superseded')`,
  )
  assert.deepEqual(queued.rows, [], 'no session is left queued')

  /** Starts one lot's Research through the Start route, and gives the route's receipt. */
  const start = async (index: number) => {
    const started = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await formed.read()).revision,
      subject_ids: [lots[index].id],
      stages: ['research'],
    })
    assert.strictEqual(started.status, 202, JSON.stringify(started.value))
    return started.value as { job_ids: string[] }
  }

  /** Starts one lot's Research and gives its job, for a test whose own worker claims it. */
  const startResearch = async (index: number) => (await start(index)).job_ids[0]

  const startSessions = async () => {
    const sessions: LotSession[] = []
    for (let index = 0; index < options.count; index += 1) {
      const receipt = await start(index)
      const [job] = receipt.job_ids
      const [attempt] = await receiptAttempts(fixture, receipt)
      const client = await fixture.db.pool.connect()
      const lineage = await sessionLineageFor(client, job).finally(() => client.release())
      sessions.push({ job, attempt, batch: batchId, lineage })
    }
    return sessions
  }
  return { formed, fixture, startResearch, startSessions }
}

/** `count` queued Research sessions of one formed batch, as `formedLotBatch` starts them. */
export async function formedLotSessions(t: TestHooks, options: LotSessionOptions) {
  const { formed, fixture, startSessions } = await formedLotBatch(t, options)
  return { formed, fixture, sessions: await startSessions() }
}

/** Cancels, through the Processing route, every lot stage the formed batch queued. */
async function cancelSuccessors(
  fixture: Awaited<ReturnType<typeof formedBatch>>['fixture'],
  batchId: string,
) {
  const queued = await fixture.db.pool.query<{ id: string; attempt: string; revision: string }>(
    `SELECT j.id,j.current_attempt_id AS attempt,j.revision::text AS revision
     FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
     WHERE j.batch_id=$1 AND j.stage IN ('research','images')
       AND a.state NOT IN ('cancelled','superseded')`,
    [batchId],
  )
  for (const job of queued.rows) {
    const response = await fixture.http(`/batches/${batchId}/processing/${job.id}/cancellation`, {
      expected_revision: job.revision,
      attempt_id: job.attempt,
    })
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
  }
}
