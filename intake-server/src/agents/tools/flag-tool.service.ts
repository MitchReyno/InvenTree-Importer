import type { PoolClient } from 'pg'
import {
  MAX_OPEN_LOT_FLAGS,
  type SessionBriefPageDto,
  type SessionFlagArgsDto,
  type SessionFlagDto,
} from '@invimport/contracts'
import { appendEvent } from '#/db/authority.ts'
import {
  addFlag,
  batchFlag,
  lineageFlags,
  openFlagCount,
  sameFlag,
  withdrawFlag,
  type StoredFlag,
} from '#/processing/flags/lot-flags.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { stagePrincipal } from './brief-read.service.ts'
import { flagCall, refuseFlag, type FlagCall } from './flag-call.ts'
import { refuse } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import { requireRoom } from './session-messages.service.ts'
import type {
  LockedCapture,
  SessionToolContext,
  SessionToolOutput,
} from './session-tool-context.ts'

type Raise = Exclude<FlagCall, { withdraw: string }>

function refuseNotOwn(): never {
  refuseFlag('/withdraw', 'not_allowed', 'Withdraw only a flag you raised, by its ID.')
}

/** The flag to withdraw, which must be open and raised by this session's lineage. */
function requireOwnOpen(flag: StoredFlag | undefined, jobId: string): StoredFlag {
  if (!flag || flag.job_id !== jobId) {
    return refuseNotOwn()
  }
  if (flag.state !== 'open') {
    const why = flag.state === 'resolved' ? 'The operator has settled' : 'You have withdrawn'
    return refuseFlag('/withdraw', 'not_allowed', `${why} that flag already.`)
  }
  return flag
}

/** The lead may flag any live lot of its batch; a lot session only its own. */
function requireFlagLot(
  principal: Pick<SessionPrincipal, 'subjectId'>,
  lots: readonly { id: string; retired?: boolean }[],
  lotId: string,
) {
  const live = lots.some((lot) => lot.id === lotId && !lot.retired)
  if (!live || (principal.subjectId !== null && principal.subjectId !== lotId)) {
    refuseFlag('/lot_id', 'not_allowed', 'Name a live lot this session works on.')
  }
}

/** Raises the flag, or returns the one its lineage already raised with the same content. */
async function raise(
  client: PoolClient,
  principal: SessionPrincipal,
  capture: LockedCapture,
  { kind, lotId, fields, text }: Raise,
) {
  requireFlagLot(principal, capture.snapshot.lots, lotId)
  const content = { batchId: principal.batchId, lotId, jobId: principal.jobId, kind, fields, text }
  const existing = await sameFlag(client, content)
  if (existing) {
    return { flag: existing, created: false }
  }
  if ((await openFlagCount(client, content)) >= MAX_OPEN_LOT_FLAGS) {
    refuse(
      'capacity_reached',
      `This lot already has ${MAX_OPEN_LOT_FLAGS} open flags of kind ${kind}. Withdraw one of yours that no longer holds.`,
    )
  }
  await requireRoom(client, principal, 'flags', Buffer.byteLength(text))
  const id = await addFlag(client, content, principal.attemptId)
  return { flag: { id, lot_id: lotId, kind, fields, text, state: 'open' as const }, created: true }
}

function flagResult(flag: Omit<StoredFlag, 'job_id'>, created: boolean): SessionFlagDto {
  const { id, kind, lot_id, fields, text, state } = flag
  return { id, kind, lot_id, fields, text, state, created }
}

/** Raises or withdraws the flag, telling the batch's readers when either changed something. */
export async function applyFlag(
  client: PoolClient,
  principal: SessionPrincipal,
  capture: LockedCapture,
  call: FlagCall,
): Promise<SessionFlagDto> {
  let changed: { flag: Omit<StoredFlag, 'job_id'>; created: boolean }
  if (call.withdraw === undefined) {
    changed = await raise(client, principal, capture, call)
    if (!changed.created) {
      return flagResult(changed.flag, false)
    }
  } else {
    const flag = requireOwnOpen(
      await batchFlag(client, principal.batchId, call.withdraw),
      principal.jobId,
    )
    await withdrawFlag(client, flag.id)
    changed = { flag: { ...flag, state: 'withdrawn' }, created: false }
  }
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: principal.batchId })
  return flagResult(changed.flag, changed.created)
}

/** The lot a group's session acts as: the one it names, or the one whose lineage raised the flag. */
export async function flagLot(client: PoolClient, principal: SessionPrincipal, call: FlagCall) {
  if (call.withdraw === undefined) {
    return call.lotId
  }
  // Any other session acts only as itself.
  if (!principal.group) {
    return undefined
  }
  const flag = await batchFlag(client, principal.batchId, call.withdraw)
  const lot = principal.lots?.find((member) => member.jobId === flag?.job_id)
  return lot ? lot.lotId : refuseNotOwn()
}

/** A brief page as its session reads it; the first also gives the flags its lineage has open. */
export async function briefWithFlags(
  client: PoolClient,
  principal: Pick<SessionPrincipal, 'batchId' | 'jobId'>,
  page: SessionBriefPageDto,
) {
  const flags =
    page.page === 1 ? await lineageFlags(client, principal.batchId, principal.jobId) : undefined
  return { revision: page.revision, brief: page, ...(flags ? { open_flags: flags } : {}) }
}

/** `flag`: a `/7` session raises a suggestion or a problem about a lot, or withdraws its own. */
export function flagTool(
  context: SessionToolContext,
  token: string,
  args: unknown,
): Promise<SessionToolOutput> {
  let call: FlagCall

  /** Reads the arguments once the session is known to be one that may flag. */
  const lot = (principal: SessionPrincipal, client: PoolClient) => {
    stagePrincipal(principal)
    call = flagCall(validated<SessionFlagArgsDto>('SessionFlagArgs', args))
    return flagLot(client, principal, call)
  }

  return withSession(context, token, { capture: true, lot }, async (client, principal, capture) => {
    const flag = await applyFlag(client, principal, capture!, call)
    return ok(client, principal, { id: flag.id, flag })
  })
}
