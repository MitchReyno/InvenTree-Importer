import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { formedBatch, photoWithNote, type Fixture } from '../../../support/lot-pipeline.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { closeWithin, runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.ts'
import { syntheticTurn } from '#/agents/session/synthetic-turn.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.ts'
import { lockAgentSupervisor } from '#/agents/worker.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { cancelProcessing, startProcessing } from '#/processing/commands.ts'
import { replaceSession } from '#/processing/session-replacement.ts'
import { ProcessingError } from '#/processing/model.ts'
import { CaptureError } from '#/capture/model.ts'
import { transaction } from '#/db/database.ts'
import { parkStrandedAttempts, requireDrainComplete, setDrainFence } from '#/agents/vm-drain.ts'

/**
 * Seeded event sequences over a draining `shared-vm-agent/3` actor. `VM_DRAIN_SEQUENCE_SEEDS`
 * widens the search and `VM_DRAIN_SEQUENCE_FIRST_SEED` starts it later.
 */
const SEEDS = Number(process.env.VM_DRAIN_SEQUENCE_SEEDS ?? 8)
const FIRST_SEED = Number(process.env.VM_DRAIN_SEQUENCE_FIRST_SEED ?? 1)
const STEPS = 30
const VM3 = 'shared-vm-agent/3'

/** mulberry32: a small seeded generator, so a failing sequence replays from its seed. */
function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]
  return { next, pick }
}

/** A scheduler that records resume enqueues; no workflow is ever live. */
function recordingScheduler(enqueued: string[]) {
  return {
    getWorkflow: async () => undefined,
    enqueue: async (_options: unknown, attemptId: string) => {
      enqueued.push(attemptId)
    },
  } as unknown as DBOSClient
}

/** A session a worker would claim and run: queued, not parked, its attempt still live. */
function claimable(row: SessionRow) {
  return (
    row.session_state === 'queued' &&
    !row.parked &&
    !['cancelled', 'superseded'].includes(row.attempt_state)
  )
}

interface SessionRow {
  attempt_id: string
  job_id: string
  batch_id: string
  stage: string
  attempt_state: string
  session_state: string
  turn_count: string
  parked: boolean
}

async function vm3Sessions(fixture: Fixture) {
  const rows = await fixture.db.pool.query<SessionRow>(
    `SELECT s.attempt_id, a.job_id, a.batch_id, j.stage, a.state AS attempt_state, s.session_state,
       s.turn_count::text, EXISTS (SELECT 1 FROM agent_session_parked p WHERE p.attempt_id=s.attempt_id) AS parked
     FROM agent_session s JOIN processing_attempt a ON a.id=s.attempt_id
     JOIN processing_job j ON j.id=a.job_id
     WHERE a.profile_id=$1 ORDER BY a.id`,
    [VM3],
  )
  return rows.rows
}

/** The completion rule, worked out here from raw rows rather than by the check under test. */
async function oracleComplete(fixture: Fixture) {
  const sessions = await vm3Sessions(fixture)
  const running = sessions.some((row) => ['running', 'cancelling'].includes(row.session_state))
  const queued = sessions.some(
    (row) =>
      ['queued', 'waiting_for_capacity'].includes(row.session_state) &&
      !['cancelled', 'superseded'].includes(row.attempt_state) &&
      !row.parked,
  )
  const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL')
  const lanes = await fixture.db.pool.query(
    'SELECT 1 FROM processing_lane WHERE attempt_id IS NOT NULL',
  )
  return !running && !queued && slots.rowCount === 0 && lanes.rowCount === 0
}

/** What a VM guest reports for a CLI that didn't accept the session's setup in time. */
function guestAdmissionTimeout() {
  return new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_admission_timeout'),
  })
}

type TurnMode = 'run' | 'unstarted' | 'timeout' | 'cancelled_confirmed' | 'cancelled_unconfirmed'

async function sequence(t: TestContext, seed: number) {
  const random = generator(seed)
  const world = await formedBatch(t, { profileId: VM3 })
  const { fixture, batchId, leadJob } = world
  const other = await fixture.seedCapture()
  const log: string[] = []
  const enqueued: string[] = []
  const scheduler = recordingScheduler(enqueued)

  // What the fence saw: every `/3` attempt, the claimable ones and their turn counts.
  let fenced = false
  const atFence = new Map<string, { claimable: boolean; turnCount: bigint }>()
  const runsAfterFence = new Map<string, number>()
  const parkedAt = new Map<string, bigint>()

  const violations: string[] = []
  const fail = (message: string): never =>
    assert.fail(`seed ${seed}: ${message}\nsequence:\n  ${log.join('\n  ')}`)

  async function setFence(setBy: 'api' | 'worker') {
    await transaction(fixture.runner.pool, (client) =>
      setDrainFence(client, fixture.config.actorId, setBy),
    )
    if (fenced) {
      return
    }
    fenced = true
    for (const row of await vm3Sessions(fixture)) {
      atFence.set(row.attempt_id, { claimable: claimable(row), turnCount: BigInt(row.turn_count) })
    }
  }

  async function snapshot() {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  async function refused(action: () => Promise<unknown>) {
    try {
      await action()
      return 'accepted'
    } catch (error) {
      if (error instanceof ProcessingError || error instanceof CaptureError) {
        return error.code
      }
      throw error
    }
  }

  const chatTo = async (lineageId: string) =>
    submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      lineageId,
      actorId: fixture.identity.actor,
      idempotencyKey: randomUUID(),
      kind: 'chat',
      payload: { text: 'Check the back label.' },
    })

  async function lineages() {
    const rows = await fixture.db.pool.query<{ id: string }>(
      'SELECT id FROM processing_job WHERE batch_id=$1 ORDER BY id',
      [batchId],
    )
    return rows.rows.map((row) => row.id)
  }

  /** Review mutations, which may land at the claim, between tool calls or between turns. */
  const reviewEvents: Record<string, () => Promise<string>> = {
    chat: async () => {
      const lineage = random.pick(await lineages())
      // Review refuses chat to an archived batch, as the route does.
      return `chat ${lineage.slice(0, 8)} ${await refused(() => chatTo(lineage))}`
    },
    edit: async () => {
      const current = await snapshot()
      const lot = random.pick(current.lots.filter((item) => !item.retired))
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'note', subject_id: lot.id, text: `Operator note ${randomUUID()}` },
      })
      return `edit ${result.status}`
    },
    removeRestore: async () => {
      const current = await snapshot()
      const lot = random.pick(current.lots.filter((item) => !item.retired))
      const removed = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'lot_exclusion', lot_id: lot.id, reason: 'Not needed' },
      })
      const after = await snapshot()
      const restored = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: after.revision,
        change: { kind: 'lot_exclusion', lot_id: lot.id, reason: null },
      })
      return `remove ${removed.status} restore ${restored.status}`
    },
    pause: async () => {
      const paused = random.next() < 0.5
      await setBatchPause(fixture.api.pool, fixture.config, batchId, paused)
      return paused ? 'pause' : 'unpause'
    },
    fence: async () => {
      await setFence(random.pick(['api', 'worker'] as const))
      return 'fence'
    },
  }

  async function inject(gap: string) {
    if (random.next() >= 0.25) {
      return
    }
    const name = random.pick(Object.keys(reviewEvents))
    log.push(`  [${gap}] ${await reviewEvents[name]()}`)
  }

  async function cancel(attemptId: string) {
    const rows = await fixture.db.pool.query<{ id: string; revision: string; batch_id: string }>(
      'SELECT id,revision::text,batch_id FROM processing_job WHERE current_attempt_id=$1',
      [attemptId],
    )
    const job = rows.rows[0]
    if (!job) {
      return 'no job'
    }
    return refused(() =>
      cancelProcessing(fixture.api.pool, fixture.config, job.batch_id, job.id, randomUUID(), {
        expected_revision: job.revision,
        attempt_id: attemptId,
      }),
    )
  }

  /** The synthetic `/3` driver, making its calls through the real tool handlers. */
  function driver(mode: TurnMode): SessionDriver {
    return async (turn, context) => {
      const attemptId = context.identity.attemptId
      // Thrown here, the runner would settle it as the turn's failure; `check` reports it.
      if (parkedAt.has(attemptId)) {
        violations.push(`parked attempt ${attemptId} was claimed`)
      }
      if (fenced) {
        runsAfterFence.set(attemptId, (runsAfterFence.get(attemptId) ?? 0) + 1)
      }
      await inject('send')
      if (mode === 'unstarted') {
        throw new SessionCapacityUnavailable()
      }
      await context.recordChild!({ kind: 'vm', command: JSON.stringify({ turn: attemptId }) })
      if (mode === 'timeout') {
        throw guestAdmissionTimeout()
      }
      if (mode === 'cancelled_confirmed' || mode === 'cancelled_unconfirmed') {
        log.push(`  cancel ${await cancel(attemptId)}`)
        if (mode === 'cancelled_unconfirmed') {
          throw new ResearchReapPendingError()
        }
        return
      }
      const client = new Client({ name: 'vm3-sequence', version: '1' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(turn.toolUrl), {
          requestInit: { headers: { Authorization: `Bearer ${turn.capability}` } },
        }),
      )
      await turn.onStarted({ providerSessionId: `vm3-${attemptId}`, actualModel: 'haiku' })
      try {
        await syntheticTurn(turn, context, async (name, args) => {
          await inject(`before ${name}`)
          const result = await client.callTool({ name, arguments: args })
          await inject(`after ${name}`)
          return result.structuredContent as never
        })
      } finally {
        await closeWithin(client, 5_000)
      }
    }
  }

  const events: Record<string, () => Promise<string>> = {
    ...reviewEvents,
    evidenceLead: async () => {
      await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
      const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
      return `evidence for the lead: ${swept.notified.length} notices`
    },
    evidenceNoLead: async () => {
      await photoWithNote(fixture, other.batch.id, 'Tray', 'Resistor 10k')
      const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
      return `evidence without a lead: ${swept.created.length} created`
    },
    start: async () => {
      const current = await snapshot()
      const lot = random.pick(current.lots.filter((item) => !item.retired))
      const code = await refused(() =>
        startProcessing(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: current.revision,
          subject_ids: [lot.id],
          stages: [random.pick(['research', 'images'] as const)],
        }),
      )
      if (fenced && code !== 'vm_agent_draining') {
        fail(`Start under the fence: ${code}`)
      }
      return `start ${code}`
    },
    replace: async () => {
      const sessions = await vm3Sessions(fixture)
      const candidates = sessions.filter((row) =>
        ['failed', 'cancelled', 'interrupted', 'resume_unavailable'].includes(row.session_state),
      )
      if (!candidates.length) {
        return 'replace: none'
      }
      const row = random.pick(candidates)
      const current = await snapshot()
      const job = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM processing_job WHERE id=$1',
        [row.job_id],
      )
      const code = await refused(() =>
        replaceSession(fixture.api.pool, fixture.config, row.batch_id, row.job_id, randomUUID(), {
          expected_capture_revision: current.revision,
          expected_revision: job.rows[0].revision,
          attempt_id: row.attempt_id,
        }),
      )
      if (fenced && code !== 'vm_agent_draining') {
        fail(`replacement under the fence: ${code}`)
      }
      return `replace ${code}`
    },
    turn: async () => {
      const queued = (await vm3Sessions(fixture)).filter((row) => row.session_state === 'queued')
      if (!queued.length) {
        return 'turn: none queued'
      }
      const row = random.pick(queued)
      const mode = random.pick<TurnMode>([
        'run',
        'run',
        'unstarted',
        'timeout',
        'cancelled_confirmed',
        'cancelled_unconfirmed',
      ])
      await inject('claim')
      let outcome: string
      try {
        outcome = await runSessionTurn(
          { ...world.deps, drivers: { [VM3]: driver(mode) } },
          row.attempt_id,
          new AbortController().signal,
        )
      } catch (error) {
        if (!(error instanceof ResearchReapPendingError)) {
          throw error
        }
        outcome = 'reap pending'
      }
      return `turn ${row.attempt_id.slice(0, 8)} ${mode}: ${outcome}`
    },
    reap: async () => {
      const lock = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      try {
        const outcomes = await recoverHeldCapacity(lock.owner, fixture.config, {
          confirmVmReaped: async () => true,
        })
        return `reap ${outcomes.filter((outcome) => outcome.released).length}`
      } finally {
        lock.owner.release(true)
      }
    },
    sweep: async () => {
      const before = enqueued.length
      const parked = fenced ? await parkStrandedAttempts(fixture.runner.pool, fixture.config) : []
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      return `sweep: ${enqueued.length - before} woken, ${parked.length} parked`
    },
    restart: async () => {
      const drain = random.next() < 0.5
      if (drain) {
        await setFence('worker')
      }
      return `restart drain=${drain}`
    },
    archive: async () => {
      // Rare: an archived batch ends the sequence's main subject.
      if (random.next() >= 0.15) {
        return 'archive: skipped'
      }
      const current = await snapshot()
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'batch', archived: true },
      })
      return `archive ${result.status}`
    },
  }

  let inboxItems = 0
  async function check() {
    if (violations.length) {
      fail(violations.join('; '))
    }
    // No inbox item is ever lost: a drained session's items stay for the switched profile.
    const items = Number(
      (
        await fixture.db.pool.query<{ n: string }>(
          'SELECT count(*)::text AS n FROM agent_session_inbox',
        )
      ).rows[0].n,
    )
    if (items < inboxItems) {
      fail(`inbox items fell from ${inboxItems} to ${items}`)
    }
    inboxItems = items
    const fence = await fixture.db.pool.query('SELECT 1 FROM agent_vm_drain_fence')
    if (fenced && fence.rowCount !== 1) {
      fail('the fence was cleared')
    }
    const sessions = await vm3Sessions(fixture)
    for (const row of sessions) {
      const turnCount = BigInt(row.turn_count)
      if (row.parked && !parkedAt.has(row.attempt_id)) {
        parkedAt.set(row.attempt_id, turnCount)
      }
      const parkedTurn = parkedAt.get(row.attempt_id)
      if (parkedTurn !== undefined) {
        if (!row.parked) {
          fail(`attempt ${row.attempt_id} left the parked state`)
        }
        if (turnCount !== parkedTurn || row.session_state === 'running') {
          fail(`parked attempt ${row.attempt_id} ran`)
        }
      }
      if (!fenced) {
        continue
      }
      const seen = atFence.get(row.attempt_id)
      if (!seen) {
        fail(`attempt ${row.attempt_id} was created after the fence`)
      }
      const claimableNow = claimable(row)
      const ranSince = turnCount > seen!.turnCount
      if (claimableNow && !(seen!.claimable && !ranSince)) {
        fail(`attempt ${row.attempt_id} was requeued or resumed after the fence`)
      }
      if ((runsAfterFence.get(row.attempt_id) ?? 0) > 1) {
        fail(`attempt ${row.attempt_id} ran twice after the fence`)
      }
      if (runsAfterFence.has(row.attempt_id) && !seen!.claimable) {
        fail(`attempt ${row.attempt_id} ran after the fence without being queued at it`)
      }
    }
    const complete = await oracleComplete(fixture)
    let admitted = true
    try {
      await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
    } catch (error) {
      if ((error as Error).message !== 'vm_agent_drain_incomplete') {
        throw error
      }
      admitted = false
    }
    if (admitted !== complete) {
      fail(`the completion check said ${admitted}, the rows say ${complete}`)
    }
  }

  log.push(`lead ${leadJob.slice(0, 8)}`)
  for (let step = 0; step < STEPS; step += 1) {
    const name = random.pick(Object.keys(events))
    log.push(`${step}: ${await events[name]()}`)
    await check()
  }
  // The drain always finishes: the fence, every queued turn run, every slot reaped.
  await setFence('worker')
  for (let round = 0; round < 12; round += 1) {
    log.push(`drain: ${await events.sweep()}`)
    for (const row of await vm3Sessions(fixture)) {
      if (row.session_state === 'queued' && !row.parked) {
        const outcome = await runSessionTurn(
          { ...world.deps, drivers: { [VM3]: driver('run') } },
          row.attempt_id,
          new AbortController().signal,
        )
        log.push(`drain: turn ${row.attempt_id.slice(0, 8)} ${outcome}`)
      }
    }
    log.push(`drain: ${await events.reap()}`)
    await check()
    if (await oracleComplete(fixture)) {
      return
    }
  }
  fail('the drain did not complete')
}

for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
  test(`drain sequence, seed ${seed}`, { timeout: 300_000 }, async (t) => {
    await sequence(t, seed)
  })
}
