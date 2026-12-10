import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { InstructionDeliveryDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { appendEvent, inStreamOrder } from '#/db/authority.ts'
import { captureBatches, captureInstructions } from '#/capture/schema.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { fail } from '#/processing/model.ts'
import { appendSessionInboxItem } from './tools/inbox.ts'
import { activeMediaGroups } from '#/media/context.ts'
import { resumeOwed } from './session/lot-delivery.ts'
import { lotGroupOfLineage } from '#/processing/lot-groups.ts'

/** Each live session's instruction destinations. Group members keep their own inboxes. */
const liveInstructions = `SELECT s.attempt_id, s.session_state,
    w.batch_id,
    CASE WHEN w.group_lineage_id IS NULL THEN s.session_lineage_id ELSE w.job_id END AS lineage_id
  FROM public.processing_lot_work w JOIN public.agent_session s ON s.attempt_id=w.attempt_id
  WHERE s.session_lineage_id IS NOT NULL AND s.session_state NOT IN ('cancelling','cancelled','failed')
    AND (w.group_lineage_id IS NULL OR w.membership_state='active')`

/** Sessions the wake sweep resumes when an unread inbox item arrives, unless crash-limited. */
const WOKEN = new Set(['waiting_input', 'finished', 'interrupted'])

/**
 * Sends the batch's current instructions to each of its sessions' inboxes, once per saved version.
 * A running session reads them as it works, a queued one when it starts, and a waiting or finished
 * one is woken by the wake sweep to apply them. It runs after the instruction is saved, so a
 * failed delivery never undoes the instruction. `woken` counts the idle sessions due a wake as
 * the delivery commits; the wake itself is the sweep's, and each session's continuation says
 * whether it runs.
 */
export async function deliverInstructions(
  pool: Pool,
  config: Binding,
  batchId: string,
): Promise<InstructionDeliveryDto> {
  return transaction(pool, async (client) => {
    const db = queryDatabase(client)
    const batch = (
      await executeDatabaseQuery(
        db
          .select({ streamId: captureBatches.streamId, archived: captureBatches.archived })
          .from(captureBatches)
          .where(
            and(
              eq(captureBatches.id, batchId),
              eq(captureBatches.actorId, config.actorId),
              eq(captureBatches.targetId, config.targetId),
              eq(captureBatches.targetContextId, config.targetContextId),
            ),
          )
          .for('share'),
      )
    )[0]
    if (!batch) {
      fail('not_found', 404)
    }
    if (batch.archived) {
      fail('batch_archived', 409)
    }
    const instructions = await currentInstructions(client, batchId)
    const { rows: destinations } = await client.query<{
      attempt_id: string
      session_state: string
      lineage_id: string
    }>(`SELECT * FROM (${liveInstructions}) live WHERE batch_id=$1 ORDER BY lineage_id`, [batchId])
    // TODO(#585): a session whose turn fails after this selection is still counted and sent to.
    const sessions = new Set<string>()
    // Sessions this delivery gave a new item; a group's lots share one.
    const given = new Set<string>()
    for (const destination of destinations) {
      sessions.add(destination.attempt_id)
      const lineage = destination.lineage_id
      const saved = await instructionsFor(client, batchId, lineage, instructions)
      const earlier = await client.query<{ id: string }>(
        `SELECT payload->>'instruction_id' AS id FROM public.agent_session_inbox
         WHERE session_lineage_id=$1 AND kind='instruction'
           AND payload->>'instruction_id' = ANY($2::text[])`,
        [lineage, saved.map((instruction) => instruction.id)],
      )
      const delivered = new Set(earlier.rows.map((row) => row.id))
      const fresh = saved.filter((item) => !delivered.has(item.id))
      if (await appendInstructions(client, config, batchId, lineage, fresh)) {
        given.add(destination.attempt_id)
      }
    }
    if (sessions.size && instructions.length) {
      await appendEvent(client, batch.streamId, 'session_inbox_changed', { batch_id: batchId })
    }
    return { sessions: sessions.size, woken: await wakesDue(client, [...given].sort()) }
  })
}

type Binding = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId'>

/**
 * How many of the sessions this request inserted a new item for (never one it only replayed) the
 * wake sweep is due to wake, by the gate a wake itself asks (`resumeOwed`), read under the job
 * locks the appends took: idle, in a batch not paused, and owed a turn. A turn that settled
 * meanwhile, such as a crash reaching the limit, is counted as it now stands.
 */
async function wakesDue(client: PoolClient, attemptIds: string[]) {
  let due = 0
  for (const attemptId of attemptIds) {
    const { rows } = await client.query<{ lineage_id: string }>(
      `SELECT s.session_lineage_id AS lineage_id FROM public.agent_session s
       JOIN public.processing_attempt a ON a.id=s.attempt_id
       WHERE s.attempt_id=$1 AND s.session_state = ANY($2::text[])
         AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=a.batch_id)`,
      [attemptId, [...WOKEN]],
    )
    const lineageId = rows[0]?.lineage_id
    if (
      lineageId &&
      (await resumeOwed(client, attemptId, lineageId, await lotGroupOfLineage(client, lineageId)))
    ) {
      due += 1
    }
  }
  return due
}

/** The latest version of each instruction: the whole batch's and each evidence group's. */
/** The batch's latest saved instructions: the whole batch's and each evidence group's. */
export async function currentInstructions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureInstructions.groupId], {
        id: captureInstructions.id,
        groupId: captureInstructions.groupId,
        text: captureInstructions.text,
      })
      .from(captureInstructions)
      .where(eq(captureInstructions.batchId, batchId))
      .orderBy(
        asc(captureInstructions.groupId),
        desc(captureInstructions.version),
        desc(captureInstructions.createdAt),
      ),
  )
}

async function appendInstructions(
  client: PoolClient,
  binding: Binding,
  batchId: string,
  lineageId: string,
  instructions: Awaited<ReturnType<typeof currentInstructions>>,
  attemptId?: string,
) {
  // Whether this call inserted any item; a replay of one another request inserted is not ours.
  let inserted = false
  for (const instruction of instructions) {
    const appended = await appendSessionInboxItem(
      client,
      {
        binding,
        batchId,
        lineageId,
        // Relayed as a system notice, so the runner can give it to a session it starts.
        actorId: null,
        idempotencyKey: attemptId
          ? `instruction:${instruction.id}:${attemptId}`
          : `instruction:${instruction.id}`,
        kind: 'instruction',
        payload: {
          instruction_id: instruction.id,
          text: instruction.text,
          group_id: instruction.groupId,
        },
      },
      { publish: false },
    )
    inserted ||= appended.inserted
  }
  return inserted
}

/**
 * Gives a session the saved instructions in the transaction that creates its job or attempt, so it
 * reads them from its inbox at the start. A restarted or replaced attempt starts a new conversation
 * past the lineage's read cursor, so it gets its own copies, keyed by the attempt.
 */
export async function instructNewSession(
  client: PoolClient,
  binding: Binding,
  batchId: string,
  lineageId: string,
  restartedAttemptId?: string,
) {
  const saved = await instructionsFor(
    client,
    batchId,
    lineageId,
    await currentInstructions(client, batchId),
  )
  // A replacement inherits its job's inbox. Replay previously read instructions for the new
  // conversation, but let an unread copy be delivered in its original position.
  const pending = restartedAttemptId
    ? await client.query<{ id: string }>(
        `SELECT i.payload->>'instruction_id' AS id FROM public.agent_session_inbox i
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.session_lineage_id=$1 AND i.kind='instruction' AND i.seq>coalesce(c.acked_seq,0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)`,
        [lineageId],
      )
    : undefined
  const unread = new Set(pending?.rows.map((row) => row.id))
  await appendInstructions(
    client,
    binding,
    batchId,
    lineageId,
    saved.filter((instruction) => !unread.has(instruction.id)),
    restartedAttemptId,
  )
}

/**
 * SQL that holds when a session lineage's current attempt runs a `/7` input, whose sessions
 * aren't given a retired group's instructions. `lineage` is an SQL expression for its id.
 */
function stageLineageSql(lineage: string) {
  // A lot group's lineage, and a lot job waiting unclaimed for one, are `/7` only.
  return `(EXISTS (SELECT 1 FROM public.processing_lot_group sg WHERE sg.lineage_id=${lineage})
    OR EXISTS (SELECT 1 FROM public.processing_job uj WHERE uj.id=${lineage} AND uj.current_attempt_id IS NULL AND uj.queue_generation>0)
    OR EXISTS (SELECT 1 FROM public.processing_job sj
    JOIN public.processing_attempt sa ON sa.id=sj.current_attempt_id
    JOIN public.processing_input si ON si.id=sa.input_id
    WHERE sj.id=${lineage}
      AND convert_from(si.manifest_bytes,'UTF8')::jsonb->>'schema_version'='bench-intake-input/7'))`
}

/** SQL that holds when a group's latest history row retires it. `group` is an SQL expression. */
function retiredGroupSql(group: string) {
  return `EXISTS (SELECT 1 FROM public.media_group_history gh
    WHERE gh.group_id=${group} AND gh.retired
      AND gh.revision=(SELECT max(gx.revision) FROM public.media_group_history gx
        WHERE gx.group_id=${group}))`
}

/**
 * The instructions a session is given: every current one for an earlier input, and for a `/7`
 * input only the batch's and its live groups', as its brief lists them.
 */
async function instructionsFor(
  client: PoolClient,
  batchId: string,
  lineageId: string,
  instructions: Awaited<ReturnType<typeof currentInstructions>>,
) {
  const stage = await client.query(`SELECT ${stageLineageSql('$1::uuid')} AS stage`, [lineageId])
  if (stage.rows[0]?.stage !== true) {
    return instructions
  }
  const live = new Set((await activeMediaGroups(client, batchId)).map((group) => group.id))
  return instructions.filter(
    (instruction) => instruction.groupId === null || live.has(instruction.groupId),
  )
}

/**
 * Withdraws a lineage's unacknowledged instruction items of groups already retired, whenever it
 * queues a `/7` attempt: the new conversation inherits the lineage's inbox, so an item an earlier
 * attempt was given (or an earlier input kept) would reach it otherwise. A given item stays in
 * the history.
 */
export async function withdrawRetiredInstructions(client: PoolClient, lineageId: string) {
  await client.query(
    `INSERT INTO public.agent_session_inbox_withdrawal(item_id)
     SELECT i.id FROM public.agent_session_inbox i
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.session_lineage_id=$1 AND i.kind='instruction' AND i.payload->>'group_id' IS NOT NULL
       AND i.seq > coalesce(c.acked_seq,0)
       AND ${retiredGroupSql("(i.payload->>'group_id')::uuid")}
     ON CONFLICT (item_id) DO NOTHING`,
    [lineageId],
  )
}

/**
 * Withdraws an ungrouped group's instruction items not yet given to `/7` sessions of the batch, in
 * the ungroup's transaction. Read items stay as they were; earlier inputs keep theirs.
 */
export async function withdrawGroupInstructions(
  client: PoolClient,
  batchId: string,
  groupId: string,
) {
  // A deployment without Processing (media only) has no sessions to withdraw from.
  const access = await client.query<{ processing: boolean }>(
    `SELECT has_table_privilege('public.agent_session_inbox_withdrawal','INSERT')
       AND has_table_privilege('public.agent_session_inbox','SELECT') AS processing`,
  )
  if (access.rows[0]?.processing !== true) {
    return
  }
  await client.query(
    `INSERT INTO public.agent_session_inbox_withdrawal(item_id)
     SELECT i.id FROM public.agent_session_inbox i
     JOIN public.agent_session_lineage j ON j.id=i.session_lineage_id AND j.batch_id=$1
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.kind='instruction' AND i.payload->>'group_id'=$2::text
       AND i.seq > coalesce(c.acked_seq,0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id)
       AND ${stageLineageSql('i.session_lineage_id')}
     ON CONFLICT (item_id) DO NOTHING`,
    [batchId, groupId],
  )
}

/** How many missing instruction items one supervisor pass relays at most. */
const MAX_RELAYS_PER_PASS = 200

/**
 * Relays each live session's missing latest instructions, so an instruction saved while delivery
 * failed, such as Capture's autosave going out while the database was briefly unavailable,
 * still reaches the agents. The supervisor runs it every pass, before the wake sweep.
 */
export async function deliverMissingInstructions(pool: Pool, config: Binding) {
  return transaction(pool, async (client) => {
    // Lock the batches first, in id order like Pause all, so the latest instruction read below
    // cannot be overtaken by a save, and the two never wait on each other.
    const candidates = await client.query<{ id: string }>(
      `SELECT DISTINCT b.id FROM capture_batch b
         JOIN capture_instruction i ON i.batch_id=b.id
        WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
        ORDER BY b.id`,
      [config.actorId, config.targetId, config.targetContextId],
    )
    if (!candidates.rows.length) {
      return 0
    }
    const locked = await client.query<{ id: string }>(
      `SELECT id FROM capture_batch WHERE id = ANY($1::uuid[]) AND NOT archived ORDER BY id FOR SHARE`,
      [candidates.rows.map((row) => row.id)],
    )
    const missing = await client.query<{
      lineage_id: string
      batch_id: string
      stream_id: string
      id: string
      group_id: string | null
      text: string
    }>(
      `WITH latest AS (
         SELECT DISTINCT ON (i.batch_id, i.group_id) i.id, i.batch_id, i.group_id, i.text, b.stream_id
           FROM capture_instruction i JOIN capture_batch b ON b.id=i.batch_id
          WHERE b.id = ANY($1::uuid[])
          ORDER BY i.batch_id, i.group_id, i.version DESC, i.created_at DESC
       ), live AS (${liveInstructions})
       SELECT live.lineage_id, live.batch_id, latest.stream_id, latest.id, latest.group_id, latest.text
         FROM live JOIN latest ON latest.batch_id=live.batch_id
        WHERE NOT EXISTS (
          SELECT 1 FROM agent_session_inbox x
           WHERE x.session_lineage_id=live.lineage_id
             AND x.idempotency_key LIKE 'instruction:' || latest.id::text || '%')
          -- A stage (input /7) session isn't given a retired group's instruction.
          AND NOT (latest.group_id IS NOT NULL AND ${retiredGroupSql('latest.group_id')}
            AND ${stageLineageSql('live.lineage_id')})
        ORDER BY live.batch_id, live.lineage_id, latest.id
        LIMIT $2`,
      [locked.rows.map((row) => row.id), MAX_RELAYS_PER_PASS],
    )
    const streams = new Map<string, string>()
    for (const row of missing.rows) {
      await appendInstructions(client, config, row.batch_id, row.lineage_id, [
        { id: row.id, groupId: row.group_id, text: row.text },
      ])
      streams.set(row.batch_id, row.stream_id)
    }
    const publications = [...streams].map(([batchId, streamId]) => ({ batchId, streamId }))
    for (const { batchId, streamId } of inStreamOrder(publications)) {
      await appendEvent(client, streamId, 'session_inbox_changed', { batch_id: batchId })
    }
    return missing.rows.length
  })
}
