import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  CRASHED_TURN_LIMIT,
  READ_LEVEL,
  READ_LEVEL_HEADER,
  type CaptureSnapshotDto,
  type SessionContinuationWait,
} from '@invimport/contracts'
import { formedBatch, type Fixture } from './lot-pipeline.ts'
import { recordingScheduler, sendItem, scriptedRunner, setArchived } from './continuation.ts'
import { forHeaderReadLevel } from '#/api/read-level.ts'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerHeader } from '#/header/routes.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { syntheticSessionDriver, type SessionDriver } from '#/agents/session/session-runner.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'

// Lot groups' sessions arranged through the runner and the real routes, for the PG tests of their
// continuations (`src/agents/session-continuation-groups.integration.test.ts`, `session-lot-standing.integration.test.ts`).

export type GroupBatch = Awaited<ReturnType<typeof formedBatch>>

/** The research lots of a group batch and the attempt holding them, in job order. */
export async function researchMembers(fixture: Fixture, batchId: string) {
  const rows = await fixture.db.pool.query<{
    job_id: string
    lot_id: string
    attempt_id: string | null
  }>(
    `SELECT j.id AS job_id, j.subject_id AS lot_id, j.current_attempt_id AS attempt_id
       FROM processing_job j WHERE j.batch_id=$1 AND j.stage='research' ORDER BY j.id`,
    [batchId],
  )
  return rows.rows
}

/** How a group's turn ends: the synthetic agent's own turn (finished or asking), or a crash. */
export type GroupOutcome =
  'idle' | 'asking' | 'interrupted' | 'failed' | 'queued' | 'resume_unavailable'

export type GroupCase = {
  outcome: GroupOutcome
  /** Lots, by position, whose observations a Capture edit changes after the turn. */
  edited: readonly number[]
  /** Lots, by position, Match holds after the turn (`/match/checks`). */
  held: readonly number[]
  /** A lot that left through the cancellation route, by position; never the anchor. */
  left: number | null
  viewer: number
  paused: boolean
  archived: boolean
}

/** Changes a lot's evidence count through a Capture edit, which breaks the identity it was pinned to. */
export async function editLotEvidence(fixture: Fixture, batchId: string, lotId: string) {
  const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  const lot = snapshot.lots.find((item) => item.id === lotId)!
  const observation = snapshot.evidence_observations!.find(
    (item) => item.id === lot.evidence_observation_ids![0],
  )!
  const edited = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: snapshot.revision,
    change: {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      visible_count: (observation.visible_count ?? 0) + 10,
    },
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.value))
}

/** The driver a group's turn ends with each outcome. */
/** How the group's turn ends; a queued one is submitted from `sender`, pinned so copies agree. */
export function groupEnding(
  fixture: Fixture,
  outcome: GroupOutcome,
  batchId: string,
  sender: string,
): SessionDriver {
  switch (outcome) {
    case 'idle':
      return syntheticSessionDriver
    // The synthetic turn with its lots in label order, not the claim's tie on random job IDs, so
    // a fixture's reads repeat; it asks about each lot, so the session waits for input.
    case 'asking':
      return async (turn, context) => {
        const labels = await lotLabels(fixture, batchId)
        const label = (lotId: string) => labels.get(lotId) ?? ''
        const lots = context.lots
          ? [...context.lots].sort((left, right) =>
              label(left.lotId).localeCompare(label(right.lotId)),
            )
          : undefined
        await syntheticSessionDriver(turn, { ...context, ...(lots ? { lots } : {}) })
      }
    case 'interrupted':
      return async () => {
        throw new NativeSessionError('agent_process_failed')
      }
    case 'failed':
      return async () => {
        throw new NativeSessionError('agent_input_invalid')
      }
    case 'resume_unavailable':
      return async () => {
        throw new SessionResumeUnavailable()
      }
    case 'queued':
      return async (turn, context) => {
        await syntheticSessionDriver(turn, context)
        await submitSessionInbox(fixture.db.pool, {
          binding: fixture.config,
          batchId,
          lineageId: sender,
          actorId: fixture.config.actorId,
          idempotencyKey: `chat:${randomUUID()}`,
          kind: 'chat',
          payload: { text: 'One more thing' },
        })
      }
  }
}

/** Each lot's label, by its ID. */
export async function lotLabels(fixture: Fixture, batchId: string) {
  const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  return new Map(snapshot.lots.map((lot) => [lot.id, lot.label]))
}

/** A fixed time `rank` seconds after a base, for pinning an ordering key. */
const pinnedTime = (rank: number) => new Date(Date.UTC(2026, 0, 1) + rank * 1000).toISOString()

/**
 * Pins the order the claim takes the queued lots in, by label: Match queues them in one
 * transaction, so their `unclaimed_since` ties and the claim would order them by random job ID.
 */
async function pinClaimOrder(fixture: Fixture, batchId: string) {
  const labels = await lotLabels(fixture, batchId)
  const jobs = await fixture.db.pool.query<{ id: string; subject_id: string; stage: string }>(
    "SELECT id, subject_id, stage FROM processing_job WHERE batch_id=$1 AND state='unclaimed'",
    [batchId],
  )
  const ranked = [...jobs.rows].sort((left, right) =>
    `${left.stage}:${labels.get(left.subject_id)}`.localeCompare(
      `${right.stage}:${labels.get(right.subject_id)}`,
    ),
  )
  for (const [rank, job] of ranked.entries()) {
    await fixture.db.pool.query('UPDATE processing_job SET unclaimed_since=$2 WHERE id=$1', [
      job.id,
      pinnedTime(rank),
    ])
  }
}

/** A three-lot research group, its turn settled through the runner, then the case's facts. */
export async function arrangeGroup(
  t: Parameters<typeof formedBatch>[0],
  facts: GroupCase,
  { pinned = false }: { pinned?: boolean } = {},
) {
  const batch: GroupBatch = await formedBatch(t, {
    stageInputs: true,
    note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
    lotsPerSession: { research: 3, images: 3 },
    // A fixture's group is anchored on the same lot every run, so its captures compare.
    ...(pinned ? { beforeClaim: pinClaimOrder } : {}),
  })
  const { fixture, batchId } = batch
  const members = await researchMembers(fixture, batchId)
  if (pinned) {
    // By label, so the case's positions (held, sender, viewer) name the same lots every run.
    const labels = await lotLabels(fixture, batchId)
    members.sort((left, right) =>
      (labels.get(left.lot_id) ?? '').localeCompare(labels.get(right.lot_id) ?? ''),
    )
  }
  const attemptId = members[0].attempt_id!
  assert.ok(
    members.every((member) => member.attempt_id === attemptId),
    'one group holds the lots',
  )
  const runner = await scriptedRunner(batch.deps)
  t.after(() => runner.dispose())
  const settled = await runner.claim(
    attemptId,
    groupEnding(fixture, facts.outcome, batchId, members[0].job_id),
  )
  const expected = {
    idle: ['finished', 'waiting_input'],
    asking: ['waiting_input'],
    interrupted: ['interrupted'],
    failed: ['failed'],
    queued: ['queued'],
    resume_unavailable: ['resume_unavailable'],
  }[facts.outcome]
  assert.ok(expected.includes(settled), `the group's turn settled ${settled}`)
  for (const position of facts.edited) {
    await editLotEvidence(fixture, batchId, members[position].lot_id)
  }
  if (facts.left !== null) {
    const leaving = members[facts.left]
    // An evidence edit may have requeued this job since the original group settled.
    const snapshot = await fixture.db.pool.query<{
      revision: string
      current_attempt_id: string | null
    }>('SELECT revision::text, current_attempt_id FROM processing_job WHERE id=$1', [
      leaving.job_id,
    ])
    const { revision, current_attempt_id } = snapshot.rows[0]
    const cancelled = await fixture.http(
      `/batches/${batchId}/processing/${leaving.job_id}/cancellation`,
      { expected_revision: revision, attempt_id: current_attempt_id ?? undefined },
    )
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
    assert.deepEqual(
      (cancelled.value as { attempt_ids: string[] }).attempt_ids,
      current_attempt_id ? [current_attempt_id] : [],
    )
  }
  // A lot that left is no longer Match's to check.
  const held = facts.held.filter((position) => position !== facts.left)
  let refusedHold = false
  if (held.length) {
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: held.map((position) => members[position].lot_id),
    })
    // Match refuses a failed group's lot whose evidence changed after it ran: no hold is reachable.
    const refused =
      checked.status === 409 &&
      (checked.value as { code?: string }).code === 'match_not_searchable' &&
      facts.outcome === 'failed' &&
      held.some((position) => facts.edited.includes(position))
    assert.ok(checked.status === 202 || refused, JSON.stringify(checked.value))
    refusedHold = refused
  }
  if (facts.paused) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }
  if (facts.archived) {
    await setArchived(fixture, batchId, true)
  }
  const causes: SessionContinuationWait[] = []
  if (held.length && !refusedHold) {
    causes.push('match')
  }
  if (facts.edited.length) {
    causes.push('identity')
  }
  return { batch, runner, members, attemptId, causes }
}

export const ITEM_ID = /Inbox item ([0-9a-f-]{36})/g

/** A group turn that takes its pending items, reports their delivery, then crashes. */
export function crashAfterReading(offered: string[][]): SessionDriver {
  return async (turn) => {
    const ids: string[] = []
    for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
      ids.push(...[...item.text.matchAll(ITEM_ID)].map((match) => match[1]))
      turn.onDelivered(item.seq)
    }
    offered.push(ids)
    throw new NativeSessionError('agent_process_failed')
  }
}

/** Crashes the group's turns on a message from `sender` until it is crash-limited. */
export async function crashGroupToLimit(
  batch: GroupBatch,
  runner: Awaited<ReturnType<typeof scriptedRunner>>,
  attemptId: string,
  sender: string,
) {
  const { fixture, batchId } = batch
  const sent = await sendItem(fixture, batchId, sender, attemptId, 'Check the marking again')
  assert.equal(sent.answer, 'accepted')
  const offered: string[][] = []
  const rounds: string[] = []
  for (let round = 1; round <= CRASHED_TURN_LIMIT; round += 1) {
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    rounds.push(
      enqueued.includes(attemptId)
        ? await runner.claim(attemptId, crashAfterReading(offered))
        : 'not woken',
    )
  }
  // The arranged turn crashed first, so the limit is reached one round early.
  assert.deepEqual(rounds, [
    ...Array.from({ length: CRASHED_TURN_LIMIT - 1 }, () => 'interrupted'),
    'not woken',
  ])
  assert.deepEqual(
    offered,
    Array.from({ length: CRASHED_TURN_LIMIT - 1 }, () => [sent.itemId]),
    'each crashed turn took the same message',
  )
  return sent.itemId!
}

/** A dev server's configuration, for the header route a test serves on its own. */
export const routeConfig = devConfig({
  INTAKE_ORIGIN: 'http://127.0.0.1:4333',
  INTAKE_CREDENTIAL_REF: 'continuation-groups',
  INTAKE_DEV_API_KEY: 'synthetic-only',
})

/** The reads a browser makes of a group's session, captured as the frontend's fixtures read them. */
export async function captureReads(
  fixture: Fixture,
  batchId: string,
  attemptId: string,
  viewJob: string,
  extra: Record<string, string> = {},
) {
  const read = async (path: string) => {
    const response = await fixture.http(path)
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(response.value)}`)
    return response.value
  }
  const capture = (await read(`/batches/${batchId}`)) as CaptureSnapshotDto
  const header = await headerWork(
    fixture.db.pool,
    fixture.config as unknown as HeaderReadConfig,
    batchId,
  )
  // Each group's sort keys as the database holds them (`group-members.ts` orders members by them:
  // the anchor, then join time, then job ID), so every view's order is checked against the rule.
  const members = await fixture.db.pool.query<{
    attempt: string
    anchor: string
    members: { job_id: string; joined_at: string }[]
  }>(
    `SELECT m.attempt_id AS attempt, a.job_id AS anchor,
            json_agg(json_build_object('job_id', m.job_id, 'joined_at', m.joined_at)
                     ORDER BY m.job_id) AS members
       FROM processing_attempt_lot m
       JOIN processing_attempt a ON a.id = m.attempt_id
       JOIN processing_job j ON j.id = m.job_id
      WHERE j.batch_id = $1
      GROUP BY m.attempt_id, a.job_id
      ORDER BY m.attempt_id`,
    [batchId],
  )
  return {
    ids: { batch: batchId, attempt: attemptId, view: viewJob, ...extra },
    groups: members.rows,
    // The batch's lots, as Processing labels them.
    batch: {
      id: capture.id,
      archived: capture.archived,
      lots: capture.lots.map((lot) => ({
        id: lot.id,
        label: lot.label,
        part_subject_id: lot.part_subject_id ?? null,
      })),
      parts: [],
    },
    processing: await read(`/batches/${batchId}/processing`),
    list: await read(`/agent-sessions?batch_id=${batchId}`),
    history: await read(
      `/batches/${batchId}/processing/${viewJob}/history?attempt_id=${attemptId}`,
    ),
    header: forHeaderReadLevel({ [READ_LEVEL_HEADER]: String(READ_LEVEL) }, header),
  }
}

/** The header route on an app of its own, reading the fixture's database; closed after the test. */
export function headerApp(t: { after: (fn: () => unknown) => void }, fixture: Fixture) {
  const app = createServer(routeConfig)
  registerHeader(
    app,
    routeConfig,
    Object.assign(async () => Promise.reject(new Error('not read')), {
      check: async () => Promise.reject(new Error('not read')),
      reset: () => undefined,
    }),
    (open) => headerWork(fixture.db.pool, fixture.config as unknown as HeaderReadConfig, open),
  )
  t.after(() => app.close())
  return app
}
