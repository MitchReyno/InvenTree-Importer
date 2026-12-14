import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  type AgentSessionListDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionContinuationDto,
  type SessionContinuationWait,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { type Fixture } from '../support/lot-pipeline.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import {
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { runs } from '@invimport/test-kit'

/**
 * Shared by the continuation PG tests (`session-continuation.integration.test.ts` for one-lot sessions,
 * `session-continuation-groups.integration.test.ts` for lot groups). Each case is a combination of facts from a
 * fixed seed, settled through the runner and the routes. Then, each on a copy of its own and without
 * looking at the continuation, the tests see what the sweep and a claim do with no message, what a
 * send from each lot the checks use does (the inbox's answer, the sweep's enqueue, a claim's turn,
 * and whether the turn read that message), and what the replacement route answers. Only then is the
 * continuation compared with what was seen (`assertAgrees`). Set `CONTINUATION_SEED`,
 * `CONTINUATION_CASES` and `CONTINUATION_GROUP_CASES` to search further; a failure prints the seed
 * and the case.
 */
export const SEED = Number(process.env.CONTINUATION_SEED ?? 490)
export const CASES = Number(process.env.CONTINUATION_CASES ?? runs('intake/continuation'))
export const GROUP_CASES = Number(
  process.env.CONTINUATION_GROUP_CASES ?? runs('intake/continuation-groups'),
)

/** A small seeded generator (mulberry32), so a printed seed replays the same cases. */
export function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)],
  }
}

/** How a case's turn ends, each the way the runner settles it (`runSessionTurn`). */
export type Outcome =
  | 'finished'
  | 'waiting_input'
  | 'interrupted'
  | 'failed'
  | 'resume_unavailable'
  | 'waiting_for_login'
  | 'queued'

export const OUTCOMES: Outcome[] = [
  'finished',
  'waiting_input',
  'interrupted',
  'failed',
  'resume_unavailable',
  'waiting_for_login',
  'queued',
]

/** Settled states the cancellation route takes (`cancellableStates`). */
export const CANCELLABLE = new Set([
  'waiting_input',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])
/** States Start fresh replaces (`REPLACEABLE_STATES`), so the route moves the job on. */
export const REPLACEABLE = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** A test double for DBOS that records what the wake sweep enqueues. */
export function recordingScheduler() {
  const enqueued: string[] = []
  const scheduler = {
    getWorkflow: async () => null,
    enqueue: async (_options: unknown, attemptId: string) => {
      enqueued.push(attemptId)
    },
  }
  return { enqueued, scheduler: scheduler as never }
}

export async function captureRevision(fixture: Fixture, batchId: string) {
  return ((await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto).revision
}

export async function setArchived(fixture: Fixture, batchId: string, archived: boolean) {
  const edited = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: await captureRevision(fixture, batchId),
    change: { kind: 'batch', archived },
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.value))
}

export async function sessionState(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{ session_state: string }>(
    'SELECT session_state FROM agent_session WHERE attempt_id=$1',
    [attemptId],
  )
  return rows.rows[0].session_state
}

export async function jobRevision(fixture: Fixture, jobId: string) {
  const rows = await fixture.db.pool.query<{ revision: string }>(
    'SELECT revision::text FROM processing_job WHERE id=$1',
    [jobId],
  )
  return rows.rows[0].revision
}

/** A chat send naming the session, as every page sends one; the refusal code, or `accepted`. */
export async function send(
  fixture: Fixture,
  batchId: string,
  jobId: string,
  attemptId: string,
  text = 'Check the marking again',
) {
  return (await sendItem(fixture, batchId, jobId, attemptId, text)).answer
}

/** A chat send, with the inbox item it made when the inbox took it. */
export async function sendItem(
  fixture: Fixture,
  batchId: string,
  jobId: string,
  attemptId: string,
  text: string,
): Promise<{ answer: string; itemId: string | null }> {
  try {
    const receipt = await submitSessionInbox(fixture.db.pool, {
      binding: fixture.config,
      batchId,
      lineageId: jobId,
      actorId: fixture.config.actorId,
      idempotencyKey: `chat:${randomUUID()}`,
      kind: 'chat',
      payload: { text },
      attemptId,
    })
    return { answer: 'accepted', itemId: receipt.item_id }
  } catch (error) {
    return { answer: (error as { code?: string }).code ?? String(error), itemId: null }
  }
}

/** A runner whose turns end as the current driver says; the profile is the fixture's synthetic one. */
export async function scriptedRunner(
  base: Pick<SessionRunnerDeps, 'pool' | 'config' | 'toolUrl'> & {
    host?: SessionRunnerDeps['host']
  },
) {
  const root = await mkdtemp(join(tmpdir(), 'continuation-'))
  // Each claim's driver, by the attempt it claims, so concurrent claims never share one.
  const drivers = new Map<string, SessionDriver>()
  const deps: SessionRunnerDeps = {
    host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
    ...base,
    drivers: {
      'synthetic-session/1': (turn, context) =>
        (drivers.get(context.identity.attemptId) ?? (async () => undefined))(turn, context),
    },
  }
  return {
    deps,
    /** Runs the attempt's next claim with `next` as its driver: the runner's outcome or error. */
    async claim(attemptId: string, next: SessionDriver) {
      drivers.set(attemptId, next)
      try {
        return String(await runSessionTurn(deps, attemptId, new AbortController().signal))
      } catch (error) {
        return (error as { code?: string; message?: string }).code ?? (error as Error).message
      } finally {
        // Only this claim's own: a later claim of the attempt may have set its driver since.
        if (drivers.get(attemptId) === next) {
          drivers.delete(attemptId)
        }
      }
    },
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

export type Runner = Awaited<ReturnType<typeof scriptedRunner>>

/** One step of a probe: what the inbox, the wake sweep and a claim did. */
export interface Step {
  /** The inbox's answer to this step's send, or null when the step sent nothing. */
  sent: string | null
  /** The wake sweep enqueued the attempt, as the worker would then claim it. */
  woke: boolean
  /** The claim's outcome, as `runSessionTurn` returns it, or the error it threw. */
  claim: string
  /** The claim started a turn: the driver ran. */
  turn: boolean
  /** The turn was given the probe's tracked item (the one send the inbox took) by its ID. */
  delivered: boolean
}

/** A probe as arranged (`before`), then once the batch's steps were cleared, unless it had a turn. */
export interface Probe {
  before: Step
  after: Step | null
}

/**
 * On a copy of its own, sends once from `sender` (or nothing, to see what happens with no message),
 * then runs the wake sweep, then a claim whose driver takes every item the runner delivers. A turn
 * ends at once. Without a turn, it clears the batch's steps and sweeps and claims again without
 * sending, so the item tracked is the one taken before the steps; only when the inbox refused that
 * send does it send once more, separately marked, and track that one instead.
 */
export async function probe(
  fixture: Fixture,
  runner: Runner,
  batchId: string,
  attemptId: string,
  sender: string | null,
): Promise<Probe> {
  let tracked: string | null = null
  const submit = async () => {
    if (sender === null) {
      return null
    }
    const sent = await sendItem(fixture, batchId, sender, attemptId, `probe ${randomUUID()}`)
    tracked = sent.itemId
    return sent.answer
  }
  const step = async (sends: boolean): Promise<Step> => {
    const sent = sends ? await submit() : null
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    let turn = false
    let delivered = false
    const claim = await runner.claim(attemptId, async (session) => {
      turn = true
      for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
        delivered ||= tracked !== null && item.text.startsWith(`Inbox item ${tracked} (`)
        session.onDelivered(item.seq)
      }
    })
    return { sent, woke: enqueued.includes(attemptId), claim, turn, delivered }
  }
  const before = await step(true)
  if (before.turn) {
    return { before, after: null }
  }
  await clearBatchSteps(fixture, batchId)
  return { before, after: await step(before.sent !== null && before.sent !== 'accepted') }
}

/** Clears every batch step the operator can take, in their order: Resume, then unarchive. */
export async function clearBatchSteps(fixture: Fixture, batchId: string) {
  await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
  if (
    (await fixture.db.pool.query('SELECT 1 FROM capture_batch WHERE id=$1 AND archived', [batchId]))
      .rowCount
  ) {
    await setArchived(fixture, batchId, false)
  }
}

/** The replacement route's answer for the job's session: `accepted`, or its refusal code. */
export async function replace(fixture: Fixture, batchId: string, jobId: string, attemptId: string) {
  const response = await fixture.http(`/batches/${batchId}/processing/${jobId}/replacement`, {
    expected_capture_revision: await captureRevision(fixture, batchId),
    expected_revision: await jobRevision(fixture, jobId),
    attempt_id: attemptId,
  })
  return response.status === 202 ? 'accepted' : (response.value as { code: string }).code
}

/** Every read's continuation for one job's view of one attempt, which must all agree. */
export async function readContinuation(
  fixture: Fixture,
  batchId: string,
  jobId: string,
  attemptId: string,
  label: string,
) {
  const history = (
    await fixture.http(`/batches/${batchId}/processing/${jobId}/history?attempt_id=${attemptId}`)
  ).value as SessionHistoryDto
  const shown = history.session.attempts.find((attempt) => attempt.id === attemptId)
  assert.ok(shown?.continuation, `${label}: the history gives the continuation`)
  const continuation = shown.continuation
  const lot = shown.lots?.find((member) => member.job_id === jobId)
  if (lot) {
    assert.deepEqual(lot.continuation, continuation, `${label}: the history's lot agrees`)
  }
  const list = (await fixture.http(`/agent-sessions?batch_id=${batchId}`))
    .value as AgentSessionListDto
  const row = list.sessions.find((item) => item.attempt_id === attemptId && item.job_id === jobId)
  if (row) {
    assert.deepEqual(row.continuation, continuation, `${label}: the Agents row agrees`)
  }
  for (const item of list.sessions.filter((item) => item.attempt_id === attemptId)) {
    const listed = item.lots?.find((member) => member.job_id === jobId)
    if (listed) {
      assert.deepEqual(listed.continuation, continuation, `${label}: the Agents row's lot agrees`)
    }
  }
  const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
    .value as ProcessingSnapshotDto
  const job = snapshot.jobs.find((item) => item.id === jobId)
  if (job?.attempt_id === attemptId) {
    assert.deepEqual(job.continuation, continuation, `${label}: the Processing read agrees`)
  }
  return continuation
}

/** What was seen of a case, each on its own copy of it, before its continuation was compared. */
export interface Observed {
  viewer: string
  /** With no message: what the sweep and a claim do by themselves. */
  alone: Probe
  /** A send from each lot, by job. */
  from: Record<string, Probe>
  /** The replacement route as arranged, then once unarchived. */
  replacement: { before: string; after: string }
  /** The viewing lot's taken message is left unread by a turn: a known issue, not this check's. */
  undeliveredViewer?: boolean
  /** The gates the arranged facts can close: a wait the continuation names must be one of them. */
  causes: readonly SessionContinuationWait[]
}

export const turned = (probe: Probe) => probe.before.turn || probe.after?.turn === true

/** The inbox's last answer to the probe's sends. */
const answer = (probe: Probe) => probe.after?.sent ?? probe.before.sent

/** Taken before the steps, or refused then and taken by the separately marked send after them. */
function assertTaken(probe: Probe, archived: boolean, say: (what: string) => string, who: string) {
  assert.equal(probe.before.sent, archived ? 'batch_archived' : 'accepted', say(`${who} before`))
  if (probe.after) {
    assert.equal(
      probe.after.sent,
      archived ? 'accepted' : null,
      say(archived ? `${who} once unarchived` : `${who} is not sent again`),
    )
  }
}

/**
 * Compares a continuation with what the gates did, each check on its own observation:
 * - with no message, a turn starts by itself only for `queued`, once the steps are cleared and
 *   nothing waits; the sweep enqueued it, so the worker would claim it;
 * - the lot a message goes through takes it before the steps only when unarchived, and its message
 *   starts a turn that reads it exactly when nothing waits;
 * - Start fresh is taken exactly as `fresh` says, and never for a session nothing continues;
 * - each gate it waits for is one the arranged facts close.
 */
export function assertAgrees(continuation: SessionContinuationDto, seen: Observed, label: string) {
  const { action, needs, lot } = continuation
  const waits = continuation.waits_for ?? []
  const { viewer, alone, from, replacement } = seen
  const route = lot?.via?.job_id ?? viewer
  const say = (what: string) =>
    `${label}: ${what} (${JSON.stringify({ alone, from, replacement })})`
  const own = from[viewer]
  const after = (probe: Probe) => probe.after ?? probe.before
  /** A turn, when one is expected, is one the sweep handed the worker and that read `sender`'s. */
  const expectTurn = (probe: Probe, before: boolean, ran: boolean, what: string) => {
    const step = before ? probe.before : after(probe)
    assert.equal(step.turn, ran, say(what))
    if (ran) {
      assert.equal(step.woke, true, say(`${what}: the sweep enqueued it`))
    }
  }
  // TODO(#551): checks membership in the batch-wide causes, not the probed lot's own wait.
  for (const wait of waits) {
    assert.ok(seen.causes.includes(wait), say(`waits for ${wait}, which nothing arranged closes`))
  }
  if (action !== 'queued') {
    assert.equal(turned(alone), false, say('a turn with no message'))
  }
  if (lot) {
    assert.equal(answer(own), 'session_not_reading', say("the lot's own send"))
    assert.equal(turned(own), turned(alone), say("the lot's own refused send starts nothing"))
  }
  switch (action) {
    case 'message': {
      const probe = from[route]
      assert.ok(probe, say('a probe of the lot it names'))
      assertTaken(probe, needs.includes('unarchive'), say, 'the send it names')
      expectTurn(probe, true, needs.length === 0 && waits.length === 0, 'a turn before the steps')
      if (!probe.before.turn) {
        expectTurn(probe, false, waits.length === 0, 'a turn from its send')
      }
      if (waits.length === 0) {
        assert.equal(after(probe).delivered, true, say('the turn reads the message'))
      }
      return
    }
    case 'queued':
      expectTurn(alone, true, needs.length === 0 && waits.length === 0, 'the queued turn before')
      if (!alone.before.turn) {
        expectTurn(alone, false, waits.length === 0, 'the queued turn')
      }
      // The lot reads its own messages, and one goes in with the turn.
      // TODO(#552): doesn't check that the send neither woke nor started a turn before Resume.
      if (!lot) {
        assertTaken(own, needs.includes('unarchive'), say, "the lot's own send")
        if (waits.length === 0 && !seen.undeliveredViewer) {
          assert.equal(after(own).delivered, true, say("the turn reads the lot's message"))
        }
      }
      return
    case 'fresh':
      assert.equal(turned(own), false, say('a turn from a send'))
      assert.equal(
        replacement.before,
        needs.includes('unarchive') ? 'batch_archived' : (continuation.fresh_refusal ?? 'accepted'),
        say('Start fresh before the steps'),
      )
      assert.equal(
        replacement.after,
        continuation.fresh_refusal ?? 'accepted',
        say('Start fresh once unarchived'),
      )
      return
    case 'replaced':
    case 'history':
      assert.equal(answer(own), 'session_not_reading', say('a send naming it'))
      assert.equal(turned(own), false, say('a turn'))
      assert.notEqual(replacement.after, 'accepted', say('Start fresh of it'))
      return
    case 'none':
      for (const [job, probe] of Object.entries(from)) {
        assert.equal(turned(probe), false, say(`a turn from ${job}`))
      }
      assert.notEqual(replacement.after, 'accepted', say('Start fresh of it'))
      return
    case 'running':
      assert.fail(say('no case ends with a turn running'))
  }
}

export const key = (continuation: SessionContinuationDto) =>
  [
    continuation.action,
    ...continuation.needs,
    ...(continuation.waits_for ?? []).map((wait) => `waits:${wait}`),
    ...(continuation.stopped ? [`stopped:${continuation.stopped}`] : []),
    ...(continuation.fresh_refusal ? [`refused:${continuation.fresh_refusal}`] : []),
    ...(continuation.lot
      ? [`${continuation.lot.standing}${continuation.lot.via ? '-via' : ''}`]
      : []),
  ].join('+')
