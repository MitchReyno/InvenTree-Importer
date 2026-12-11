import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { formedBatch, photoWithNote, type Fixture } from '../../../support/lot-pipeline.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { promptedInbox } from '../../../support/opening-prompt.ts'
import {
  closeWithin,
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.ts'
import { syntheticTurn } from '#/agents/session/synthetic-turn.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import {
  executeSessionCommand,
  SESSION_RESUME_WORKFLOW,
  wakePendingSessions,
} from '#/agents/session/session-execution.ts'
import { dispatchProcessingCommands } from '#/processing/delivery.ts'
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
 * widens the search, `VM_DRAIN_SEQUENCE_FIRST_SEED` starts it later and
 * `VM_DRAIN_SEQUENCE_TRACE=1` prints each passing seed's events. Choices are made over rows in a
 * stable logical order (batch, stage, lot label, attempt number), never by random IDs, and the
 * log names sessions the same way, so a seed replays with the same events.
 */
const SEEDS = Number(process.env.VM_DRAIN_SEQUENCE_SEEDS ?? 8)
const FIRST_SEED = Number(process.env.VM_DRAIN_SEQUENCE_FIRST_SEED ?? 1)
const TRACE = process.env.VM_DRAIN_SEQUENCE_TRACE === '1'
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

interface ScheduledWorkflow {
  workflowID: string
  workflowName: string
  queueName: string
  applicationVersion: string
  workflowClassName: string
  input: unknown[]
  status: 'ENQUEUED' | 'PENDING' | 'SUCCESS' | 'ERROR'
}

/**
 * The scheduler as the dispatcher and the sweep use it, over `DBOSClient`
 * (`@dbos-inc/dbos-sdk` `dist/src/client.js`):
 * - `enqueue` records an `ENQUEUED` workflow under its ID; an ID already recorded under the same
 *   name is kept as it is (`initWorkflowStatus`), one under another name refuses.
 * - `getWorkflow` returns the recorded status, or undefined for an ID never enqueued; the sweep's
 *   `liveWorkflow` (`src/agents/session/session-execution.ts`) counts `PENDING` and `ENQUEUED`
 *   as live, and the dispatcher's `workflowConflict` (`src/workers/delivery.ts`) reads the name,
 *   version, queue and input.
 * - Only `run` executes a workflow, as the worker's registered `intakeCommand` and
 *   `sessionResume` do (`src/agents/session/session-worker-main.ts`): `PENDING` while it runs,
 *   then `SUCCESS`, or `ERROR` if it throws. Statuses are retained, as DBOS retains them.
 */
class SequenceScheduler {
  readonly workflows: ScheduledWorkflow[] = []

  client() {
    return {
      enqueue: async (
        options: {
          workflowID: string
          workflowName: string
          queueName: string
          appVersion: string
        },
        ...input: unknown[]
      ) => {
        const existing = this.find(options.workflowID)
        if (existing) {
          if (existing.workflowName !== options.workflowName) {
            throw new Error('conflicting_workflow')
          }
          return
        }
        this.workflows.push({
          workflowID: options.workflowID,
          workflowName: options.workflowName,
          queueName: options.queueName,
          applicationVersion: options.appVersion,
          workflowClassName: '',
          input,
          status: 'ENQUEUED',
        })
      },
      getWorkflow: async (workflowID: string) => this.find(workflowID),
    } as unknown as DBOSClient
  }

  find(workflowID: string) {
    return this.workflows.find((workflow) => workflow.workflowID === workflowID)
  }

  /** Enqueued workflows, oldest first, as the queue hands them out. */
  enqueued() {
    return this.workflows.filter((workflow) => workflow.status === 'ENQUEUED')
  }

  /** The attempt a workflow runs: a command's payload names it, a resume is given it. */
  static attemptOf(workflow: ScheduledWorkflow) {
    if (workflow.workflowName === SESSION_RESUME_WORKFLOW) {
      return workflow.input[0] as string
    }
    return (workflow.input[0] as { attempt_id: string }).attempt_id
  }

  async run(workflow: ScheduledWorkflow, deps: SessionRunnerDeps) {
    workflow.status = 'PENDING'
    const signal = new AbortController().signal
    try {
      const outcome =
        workflow.workflowName === SESSION_RESUME_WORKFLOW
          ? await runSessionTurn(deps, SequenceScheduler.attemptOf(workflow), signal)
          : await executeSessionCommand(deps, workflow.workflowID, workflow.input[0], signal)
      workflow.status = 'SUCCESS'
      return outcome
    } catch (error) {
      workflow.status = 'ERROR'
      throw error
    }
  }
}

/** `Date.now` stepped forward on demand, so the sweep's one-minute wake bucket can turn over. */
function steppedClock(t: TestContext) {
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  t.after(() => {
    Date.now = realNow
  })
  return {
    advance: (ms: number) => {
      offset += ms
    },
  }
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
  subject_id: string | null
  stage: string
  number: string
  attempt_state: string
  session_state: string
  turn_count: string
  parked: boolean
}

function compareText(left: string, right: string) {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

/** Sorts by a key computed for each item, so seeded picks never depend on random IDs. */
function inOrder<T>(items: readonly T[], key: (item: T) => string) {
  const keyed = items.map((item) => ({ item, key: key(item) }))
  keyed.sort((left, right) => compareText(left.key, right.key))
  return keyed.map((entry) => entry.item)
}

/** Every `/3` session's row, unordered. */
async function vm3Rows(fixture: Fixture) {
  const rows = await fixture.db.pool.query<SessionRow>(
    `SELECT s.attempt_id, a.job_id, a.batch_id, j.subject_id, j.stage, a.number::text,
       a.state AS attempt_state, s.session_state, s.turn_count::text,
       EXISTS (SELECT 1 FROM agent_session_parked p WHERE p.attempt_id=s.attempt_id) AS parked
     FROM agent_session s JOIN processing_attempt a ON a.id=s.attempt_id
     JOIN processing_job j ON j.id=a.job_id
     WHERE a.profile_id=$1`,
    [VM3],
  )
  return rows.rows
}

/** The live lots of a snapshot, by label. */
function liveLots(snapshot: CaptureSnapshotDto) {
  return inOrder(
    snapshot.lots.filter((item) => !item.retired),
    (lot) => lot.label,
  )
}

/** The completion rule, worked out here from raw rows rather than by the check under test. */
async function oracleComplete(fixture: Fixture) {
  const sessions = await vm3Rows(fixture)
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
  const { fixture, batchId } = world
  const other = await fixture.seedCapture()
  const log: string[] = []
  const scheduled = new SequenceScheduler()
  const scheduler = scheduled.client()
  const clock = steppedClock(t)

  // What the fence saw: every `/3` attempt, the claimable ones and their turn counts.
  let fenced = false
  const atFence = new Map<string, { claimable: boolean; turnCount: bigint }>()
  const runsAfterFence = new Map<string, number>()
  const parkedAt = new Map<string, bigint>()

  const violations: string[] = []
  const fail = (message: string): never =>
    assert.fail(`seed ${seed}: ${message}\nsequence:\n  ${log.join('\n  ')}`)

  // Lot labels by subject, for ordering and naming; a subject formed later is read when met.
  const labels = new Map<string, string>()

  async function labelOf(subjectId: string | null) {
    if (subjectId === null) {
      return 'batch'
    }
    if (!labels.has(subjectId)) {
      for (const id of [batchId, other.batch.id]) {
        const read = (await fixture.http(`/batches/${id}`)).value as CaptureSnapshotDto
        for (const lot of read.lots) {
          labels.set(lot.id, lot.label)
        }
      }
    }
    return labels.get(subjectId) ?? 'unlabelled'
  }

  /** A session's stable name: batch, stage, lot label and attempt number. */
  async function nameOf(row: SessionRow) {
    const batch = row.batch_id === batchId ? 'main' : 'other'
    return `${batch}/${row.stage}/${await labelOf(row.subject_id)}#${row.number.padStart(4, '0')}`
  }

  /** Every `/3` session, in the stable order seeded picks use. */
  async function vm3Sessions() {
    const rows = await vm3Rows(fixture)
    const names = new Map<string, string>()
    for (const row of rows) {
      names.set(row.attempt_id, await nameOf(row))
    }
    return inOrder(rows, (row) => names.get(row.attempt_id)!)
  }

  /**
   * The enqueued workflows in a stable order: the dispatcher sends one Start's commands, which
   * share a creation time, in command ID order.
   */
  async function scheduledInOrder() {
    const rows = await vm3Rows(fixture)
    const keys = new Map<ScheduledWorkflow, string>()
    for (const workflow of scheduled.enqueued()) {
      const row = rows.find((item) => item.attempt_id === SequenceScheduler.attemptOf(workflow))!
      // A resume's ID ends in its turn count and wake bucket; a command has one per attempt.
      const turnAndBucket = workflow.workflowID.split(':').slice(2).join(':')
      keys.set(workflow, `${await nameOf(row)} ${workflow.workflowName} ${turnAndBucket}`)
    }
    return inOrder([...keys.keys()], (workflow) => keys.get(workflow)!)
  }

  async function setFence(setBy: 'api' | 'worker') {
    await transaction(fixture.runner.pool, (client) =>
      setDrainFence(client, fixture.config.actorId, setBy),
    )
    if (fenced) {
      return
    }
    fenced = true
    for (const row of await vm3Sessions()) {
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

  /** The batch's lineages, by stage and lot label, with their names. */
  async function lineages() {
    const rows = await fixture.db.pool.query<{ id: string; stage: string; subject_id: string }>(
      'SELECT id, stage, subject_id FROM processing_job WHERE batch_id=$1',
      [batchId],
    )
    const named = []
    for (const row of rows.rows) {
      named.push({ id: row.id, name: `${row.stage}/${await labelOf(row.subject_id)}` })
    }
    return inOrder(named, (row) => row.name)
  }

  /** Review mutations, which may land at the claim, between tool calls or between turns. */
  const reviewEvents: Record<string, () => Promise<string>> = {
    chat: async () => {
      const lineage = random.pick(await lineages())
      // Review refuses chat to an archived batch, as the route does.
      return `chat ${lineage.name} ${await refused(() => chatTo(lineage.id))}`
    },
    edit: async () => {
      const current = await snapshot()
      const lot = random.pick(liveLots(current))
      const result = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: current.revision,
        change: { kind: 'note', subject_id: lot.id, text: `Operator note ${randomUUID()}` },
      })
      return `edit ${result.status}`
    },
    removeRestore: async () => {
      const current = await snapshot()
      const lot = random.pick(liveLots(current))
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

  /**
   * The synthetic `/3` driver, making its calls through the real tool handlers. Between calls it
   * may take a live delivery, as a CLI between messages does. Every item a turn is given (read,
   * delivered or counted as pending) is checked against the turn's claim: one claimed after the
   * fence is given none.
   */
  function driver(mode: TurnMode, claimedAfterFence: boolean): SessionDriver {
    return async (turn, context) => {
      const attemptId = context.identity.attemptId
      const given = (how: string, count: number) => {
        if (claimedAfterFence && count > 0) {
          violations.push(`a turn claimed after the fence was given ${count} item(s) by ${how}`)
        }
      }
      // Thrown here, the runner would settle it as the turn's failure; `check` reports it.
      if (parkedAt.has(attemptId)) {
        violations.push(`parked attempt ${attemptId} was claimed`)
      }
      if (fenced) {
        runsAfterFence.set(attemptId, (runsAfterFence.get(attemptId) ?? 0) + 1)
      }
      try {
        given('its first prompt', promptedInbox(turn.text))
      } catch (error) {
        violations.push((error as Error).message)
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

      const deliverLive = async () => {
        if (random.next() >= 0.3) {
          return
        }
        const next = await turn.nextDelivery()
        given('live delivery', next ? 1 : 0)
        if (next) {
          turn.onDelivered(next.seq)
          log.push(`  live delivery ${next.seq}`)
        }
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
          const content = result.structuredContent as {
            items?: unknown[]
            pending_inbox?: number
          }
          given(name, content?.items?.length ?? 0)
          given(`${name}'s pending count`, content?.pending_inbox ?? 0)
          await inject(`after ${name}`)
          await deliverLive()
          return result.structuredContent as never
        })
      } finally {
        await closeWithin(client, 5_000)
      }
    }
  }

  /** Each lineage's acknowledged inbox position. */
  async function cursors() {
    const rows = await fixture.db.pool.query<{ session_lineage_id: string; acked_seq: string }>(
      'SELECT session_lineage_id, acked_seq::text FROM agent_session_cursor',
    )
    return new Map(rows.rows.map((row) => [row.session_lineage_id, row.acked_seq]))
  }

  /** A `/3` session's row by attempt. */
  async function sessionRow(attemptId: string) {
    return (await vm3Rows(fixture)).find((row) => row.attempt_id === attemptId)!
  }

  /**
   * Runs one scheduled workflow as the worker would, injecting at its claim. A turn claimed after
   * the fence acknowledges nothing: its lineage's cursor is where it was. Review events between
   * its calls never move it.
   */
  async function runWorkflow(workflow: ScheduledWorkflow, mode: TurnMode, injecting = true) {
    if (injecting) {
      await inject('claim')
    }
    const row = await sessionRow(SequenceScheduler.attemptOf(workflow))
    const claimedAfterFence = fenced
    const before = await cursors()
    let outcome: string
    try {
      outcome = await scheduled.run(workflow, {
        ...world.deps,
        drivers: { [VM3]: driver(mode, claimedAfterFence) },
      })
    } catch (error) {
      if (error instanceof ResearchReapPendingError) {
        outcome = 'reap pending'
      } else if ((error as Error).message === 'session_not_queued') {
        // A duplicate or stale workflow's claim refuses; its workflow ends in ERROR.
        outcome = 'refused: session_not_queued'
      } else {
        throw error
      }
    }
    const after = await cursors()
    if (claimedAfterFence && after.get(row.job_id) !== before.get(row.job_id)) {
      violations.push(
        `a turn claimed after the fence acknowledged ${before.get(row.job_id) ?? '0'} to ${after.get(row.job_id)}`,
      )
    }
    const kind = workflow.workflowName === SESSION_RESUME_WORKFLOW ? 'resume' : 'command'
    return `${kind} ${await nameOf(row)} ${mode}${claimedAfterFence ? ' (after the fence)' : ''}: ${outcome}`
  }

  /** The worker's dispatch: commands for queued attempts, delivered to the scheduler. */
  async function dispatch() {
    const sent = await dispatchProcessingCommands(fixture.runner.pool, scheduler, fixture.config)
    return `dispatch ${sent}`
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
      const lot = random.pick(liveLots(current))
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
      const sessions = await vm3Sessions()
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
    dispatch,
    turn: async () => {
      const ready = await scheduledInOrder()
      if (!ready.length) {
        return 'turn: none scheduled'
      }
      const workflow = random.pick(ready)
      const mode = random.pick<TurnMode>([
        'run',
        'run',
        'unstarted',
        'timeout',
        'cancelled_confirmed',
        'cancelled_unconfirmed',
      ])
      return runWorkflow(workflow, mode)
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
      const parked = fenced ? await parkStrandedAttempts(fixture.runner.pool, fixture.config) : []
      const woken = await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      return `sweep: ${woken} woken, ${parked.length} parked`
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

  // Every inbox item seen so far, by ID.
  const itemsSeen = new Set<string>()

  async function check() {
    if (violations.length) {
      fail(violations.join('; '))
    }
    // No inbox item is ever lost: a drained session's items stay for the switched profile.
    const items = await fixture.db.pool.query<{ id: string }>('SELECT id FROM agent_session_inbox')
    const present = new Set(items.rows.map((row) => row.id))
    for (const id of itemsSeen) {
      if (!present.has(id)) {
        fail(`inbox item ${id} was lost`)
      }
    }
    for (const id of present) {
      itemsSeen.add(id)
    }
    const fence = await fixture.db.pool.query('SELECT 1 FROM agent_vm_drain_fence')
    if (fenced && fence.rowCount !== 1) {
      fail('the fence was cleared')
    }
    const sessions = await vm3Sessions()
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

  // A first turn from a real Start, run once the dispatcher schedules it, so the fence can
  // find a session with turns behind it whose workflow has ended.
  log.push(`setup: ${await events.start()}`)
  log.push(`setup: ${await dispatch()}`)
  const first = (await scheduledInOrder())[0]
  if (!first) {
    fail('the dispatcher scheduled no first turn')
  }
  log.push(
    `setup: ${await runWorkflow(first, random.pick<TurnMode>(['run', 'timeout', 'unstarted']), false)}`,
  )
  for (let step = 0; step < STEPS; step += 1) {
    const name = random.pick(Object.keys(events))
    log.push(`${step}: ${await events[name]()}`)
    await check()
  }
  // The drain always finishes, running only what the dispatcher or the sweep scheduled: the
  // fence, the worker's passes, every scheduled workflow run, every slot reaped. A minute passes
  // between passes, so the sweep's wake bucket turns over as it would.
  await setFence('worker')
  for (let round = 0; round < 12; round += 1) {
    log.push(`drain: ${await dispatch()}`)
    log.push(`drain: ${await events.sweep()}`)
    for (const workflow of await scheduledInOrder()) {
      log.push(`drain: ${await runWorkflow(workflow, 'run', false)}`)
    }
    log.push(`drain: ${await events.reap()}`)
    await check()
    if (await oracleComplete(fixture)) {
      if (TRACE) {
        process.stdout.write(`seed ${seed}:\n  ${log.join('\n  ')}\n`)
      }
      return
    }
    clock.advance(60_000)
  }
  fail('the drain did not complete')
}

for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
  test(`drain sequence, seed ${seed}`, { timeout: 300_000 }, async (t) => {
    await sequence(t, seed)
  })
}
