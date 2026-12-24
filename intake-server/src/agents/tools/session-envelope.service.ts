import type { PoolClient } from 'pg'
import { Id, conforms, type validate, validationIssues } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import {
  lockCaptureForAgentWrite,
  lockCaptureForInputSettlement,
} from '#/capture/capture.service.ts'
import { CaptureError } from '#/capture/model.ts'
import type { LotFormingResult } from '#/capture/evidence-observations.service.ts'
import { lockProcessingAttempt } from '#/processing/state.service.ts'
import {
  capabilityDigest,
  principalForLot,
  resolveSessionCapability,
  type SessionPrincipal,
} from './capability.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { retainBriefView, type BriefRead } from './brief-read.service.ts'
import { lockInboxBatch, pendingSessionInbox } from './inbox.service.ts'
import { groupPendingInbox } from '#/agents/session/lot-delivery.service.ts'
import {
  batchStream as captureBatchStream,
  lockBatchStreamShared,
} from '#/capture/reads.service.ts'
import { runningCurrentAttempt, currentMember } from '#/processing/reads.service.ts'
import { lockRunningSession, selectRunningSession } from '#/agents/session/sessions.repository.ts'
import type {
  SessionToolContext,
  SessionToolOutput,
  LockedCapture,
} from './session-tool-context.ts'
import { deliverableVersions } from './evidence-scope.service.ts'

/**
 * Listing the issues can compile a large validator, so it waits until the transaction ends.
 * `unavailable` names what the contract allows and this session cannot use, so no issue offers it.
 */
export function validated<T>(
  name: Parameters<typeof validate>[0],
  value: unknown,
  unavailable: readonly string[] = [],
): T {
  if (!conforms(name, value)) {
    throw new ToolRefusal(
      'validation_failed',
      `Arguments do not match ${name}. Correct the listed fields and retry.`,
      () => validationIssues(name, value, unavailable),
    )
  }
  return value as T
}

export async function batchStream(client: PoolClient, batchId: string) {
  const rows = await captureBatchStream(client, batchId)
  return rows[0].streamId
}

/** Takes the batch row's share lock, first in the global lock order, and returns its stream. */
export async function shareBatchStream(client: PoolClient, batchId: string) {
  const rows = await lockBatchStreamShared(client, batchId)
  return rows[0].streamId
}

const subjectIdPattern = new RegExp(Id.pattern!)

/** Resolve a grouped publication's subject, retaining schema diagnostics for malformed arguments. */
export function publicationLot(
  principal: SessionPrincipal,
  args: unknown,
  tool: 'propose' | 'propose_images' | 'ask',
) {
  if (!principal.group) {
    return undefined
  }
  const envelope = args as { subject_id?: unknown; proposal?: { subject_id?: unknown } } | null
  const subject = tool === 'ask' ? envelope?.subject_id : envelope?.proposal?.subject_id
  if (typeof subject !== 'string' || !subjectIdPattern.test(subject)) {
    throw new ToolRefusal('validation_failed', 'Choose the lot this call is about.', [
      {
        path: tool === 'ask' ? '/subject_id' : '/proposal/subject_id',
        rule: subject === undefined ? 'required' : 'schema',
        reason: 'Name one lot from this session’s brief.',
      },
    ])
  }
  return subject
}

/** Validate the media request once, after authenticating and before resolving its lot. */
export function withMediaSession<T extends { lot_id?: string }>(
  context: SessionToolContext,
  token: string,
  schema: Parameters<typeof validate>[0],
  args: unknown,
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
    request: T,
  ) => Promise<SessionToolOutput['result']>,
) {
  let request: T
  return withSession(
    context,
    token,
    {
      capture: false,
      lot: (principal, client) => {
        request = validated<T>(schema, args)
        return lotForEvidence(client, principal, request)
      },
    },
    (client, principal) => work(client, principal, request),
  )
}

/**
 * The group lot whose sealed media holds every evidence version an evidence or image tool's
 * arguments name. Shared media requires an explicit lot. A call naming versions of no one lot
 * is refused, since a lot's tools read only its own scope.
 */
async function lotForEvidence(
  client: PoolClient,
  principal: SessionPrincipal,
  args: { lot_id?: string },
) {
  const evidence = new Set<string>()
  const versions = new Set<string>()

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (key === 'evidence_id' && typeof inner === 'string') {
          evidence.add(inner)
        } else if (
          (key === 'version_id' || key === 'source_version_id') &&
          typeof inner === 'string'
        ) {
          versions.add(inner)
        } else {
          visit(inner)
        }
      }
    }
  }

  const requested = args.lot_id
  if (!principal.group) {
    if (requested !== undefined && requested !== principal.subjectId) {
      refuse('validation_failed', 'That lot is outside this session’s scope.')
    }
    return undefined
  }
  if (requested !== undefined && !principal.lots?.some((lot) => lot.lotId === requested)) {
    refuse('validation_failed', 'That lot is no longer served by this session.')
  }
  visit(args)
  let selected: string | undefined
  for (const lot of principal.lots ?? []) {
    if (requested !== undefined && requested !== lot.lotId) {
      continue
    }
    const scope = await deliverableVersions(client, principalForLot(principal, lot.lotId)!)
    if (
      [...versions].every((id) => scope.some((item) => item.version_id === id)) &&
      [...evidence].every((id) => scope.some((item) => item.evidence_id === id))
    ) {
      if (selected !== undefined) {
        refuse('validation_failed', 'Several lots share this media. Pass lot_id to choose one.')
      }
      selected = lot.lotId
    }
  }
  return (
    selected ?? refuse('source_not_delivered', 'No selected lot holds all the requested media.')
  )
}

/**
 * Runs one tool call in its own transaction, under the same locks as session lifecycle changes:
 * capture (when publishing), then job and attempt, then the session row. The capability and the
 * running state are checked again under those locks, so a call racing a revoke, cancel or
 * settlement is refused with no change.
 */
export async function withSession(
  context: SessionToolContext,
  token: string,
  options: {
    capture: boolean
    leadWriter?: boolean
    batchShare?: boolean
    /** The lot a call is about, for a lot group's session, which then acts as that lot. */
    lot?: (
      principal: SessionPrincipal,
      client: PoolClient,
    ) => string | null | undefined | Promise<string | undefined>
  },
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
    capture: LockedCapture | undefined,
    writer: boolean,
  ) => Promise<SessionToolOutput['result'] | SessionToolOutput>,
): Promise<SessionToolOutput> {
  try {
    // The Examine lead session's results can queue its lots' successors, which only the
    // agent_writer role may create; every other session writes as the runner.
    let writer = false
    if (options.leadWriter && context.writerPool) {
      const found = await resolveSessionCapability(context.pool, token)
      writer = found !== undefined && found !== null && found.subjectId === null
    }
    return await transaction(writer ? context.writerPool! : context.pool, async (client) => {
      const resolved =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      // A lot group's session acts as the lot a call names; one it doesn't serve is refused.
      const found =
        (options.lot ? principalForLot(resolved, await options.lot(resolved, client)) : resolved) ??
        refuse(
          'validation_failed',
          'That lot isn’t one this session serves now; work only on the lots in your brief.',
        )
      const capture = options.capture
        ? await lockCaptureForInputSettlement(client, context.config, found.batchId)
        : undefined
      // Before the job, as everywhere: orders a read against an ungroup's withdrawal.
      if (options.batchShare && !capture) {
        await lockInboxBatch(client, found.lineageId!)
      }
      await requireRunningSession(client, token, found)
      if (capture?.snapshot.archived) {
        refuse('session_not_running', 'This session can no longer publish results.')
      }
      const output = await work(client, found, capture, writer)
      return 'result' in output ? output : { result: output }
    })
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

/**
 * Locks the job, attempt and session rows, after any capture or batch lock, and refuses unless
 * the capability is still the running session's and its attempt is running and current.
 */
export async function requireRunningSession(
  client: PoolClient,
  token: string,
  found: SessionPrincipal,
) {
  const { job, attempt } = await lockProcessingAttempt(client, found.jobId, found.attemptId)
  // A lot group's session: as a lot, that lot must still be its active member; as the group, any.
  const current = found.group
    ? await groupLotCurrent(client, found.attemptId, 'lotScoped' in found ? found.jobId : null)
    : job.current_attempt_id === attempt.id
  const live = await lockRunningSession(client, found.attemptId, capabilityDigest(token))
  if (!live.length || attempt.state !== 'running' || !current) {
    refuse('capability_refused', 'This session capability is not valid.')
  }
}

/** Pending items for a session: its lineage's, or for a lot group every lot it can work on. */
export async function principalPending(client: PoolClient, principal: SessionPrincipal) {
  return principal.group
    ? groupPendingInbox(client, principal.group, true)
    : pendingSessionInbox(client, principal.lineageId!, principal.attemptId)
}

/** Whether a group's attempt still holds the lot (or, with none named, any lot) as current. */
async function groupLotCurrent(client: PoolClient, attemptId: string, jobId: string | null) {
  const rows = await currentMember(client, attemptId, jobId)
  return (rows.rowCount ?? 0) > 0
}

/** A refused call's typed result, with the pending inbox read after its rollback. */
export async function refusalOutput(
  context: SessionToolContext,
  token: string,
  error: ToolRefusal,
): Promise<SessionToolOutput> {
  const issues = error.listIssues()
  const pending = await transaction(context.pool, async (client) => {
    const principal = await resolveSessionCapability(client, token)
    return principal ? principalPending(client, principal) : 0
  })
  return {
    result: {
      ok: false,
      error: error.code,
      message: error.message,
      pending_inbox: pending,
      ...(issues ? { issues } : {}),
    },
  }
}

/** Whether a capability names a running `/7` session, which reads a brief. */
export async function hasBrief(context: SessionToolContext, token: string) {
  const found = await resolveSessionCapability(context.pool, token)
  return found?.manifest.schema_version === 'bench-intake-input/7'
}

/**
 * A brief read in one repeatable-read snapshot, so a current view never mixes two revisions. It
 * takes no row locks, which a repeatable-read transaction could fail on, and writes nothing; it
 * checks that the capability names a running session whose attempt is running and current. A
 * read that starts a current view keeps it afterwards, in its own transaction.
 */
export async function withBriefRead(
  context: SessionToolContext,
  token: string,
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
  ) => Promise<{ result: SessionToolOutput['result']; read: BriefRead }>,
): Promise<SessionToolOutput> {
  try {
    const read = await transaction(context.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      const found =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      const current = await runningCurrentAttempt(client, found.attemptId)
      if (!current.rowCount) {
        refuse('capability_refused', 'This session capability is not valid.')
      }
      return { ...(await work(client, found)), attemptId: found.attemptId }
    })
    // Kept after the snapshot commits, so the page's token names a view that is kept.
    await retainBriefView(context.pool, read.attemptId, read.read)
    return { result: read.result }
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

/**
 * Lot-forming tools: Examine lead session only, on the `agent_writer` pool. Capture is locked
 * first, then job and attempt; every session change locks those too, so a plain read of the
 * session row under them is current.
 */
export async function withLeadSession(
  context: SessionToolContext,
  token: string,
  work: (client: PoolClient, principal: SessionPrincipal) => Promise<LotFormingResult>,
): Promise<SessionToolOutput> {
  try {
    const found =
      (await resolveSessionCapability(context.pool, token)) ??
      refuse('capability_refused', 'This session capability is not valid.')
    // The column's TypeScript type predates the Examine stage.
    if ((found.stage as string) !== 'examine' || found.subjectId !== null) {
      refuse('tool_not_allowed', 'Only the batch Examine lead session can form lots.')
    }
    const pool =
      context.writerPool ?? refuse('tool_not_allowed', 'This worker cannot write capture state.')
    return await transaction(pool, async (client) => {
      try {
        await lockCaptureForAgentWrite(client, context.config, found.batchId)
      } catch (error) {
        if (error instanceof CaptureError && error.code === 'batch_archived') {
          refuse('session_not_running', 'This session can no longer publish results.')
        }
        throw error
      }
      const { job, attempt } = await lockProcessingAttempt(client, found.jobId, found.attemptId)
      const live = await selectRunningSession(client, found.attemptId, capabilityDigest(token))
      if (!live.length || attempt.state !== 'running' || job.current_attempt_id !== attempt.id) {
        refuse('capability_refused', 'This session capability is not valid.')
      }
      let result: LotFormingResult
      try {
        result = await work(client, found)
      } catch (error) {
        if (error instanceof CaptureError) {
          if (error.code === 'media_evidence_removed') {
            refuse('media_evidence_removed', 'That evidence was deleted by the operator.')
          }
          if (error.code === 'capture_capacity') {
            refuse('capacity_reached', 'This batch has reached its limit of lots or observations.')
          }
          refuse('validation_failed', `The capture change was refused: ${error.code}.`)
        }
        throw error
      }
      const pending = await principalPending(client, found)
      if (!result.ok) {
        return {
          result: {
            ok: false,
            error: 'stale',
            message: 'Rows changed after base_revision; re-read and re-plan.',
            pending_inbox: pending,
            revision: result.revision,
            conflicts: result.conflicts,
          },
        }
      }
      return {
        result: {
          ok: true,
          pending_inbox: pending,
          revision: result.revision,
          id: result.id,
          suggested: result.suggested,
          ...(result.partSubjectId ? { part_subject_id: result.partSubjectId } : {}),
        },
      }
    })
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

export async function ok(client: PoolClient, principal: SessionPrincipal, extra: object = {}) {
  return {
    ok: true as const,
    pending_inbox: await principalPending(client, principal),
    ...extra,
  }
}
