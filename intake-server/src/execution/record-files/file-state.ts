import type { RecordFileRequestKind } from '#/execution/schema.ts'

/** One request about a file, in the order they were made. */
export interface FileAttempt {
  sequence: bigint
  kind: RecordFileRequestKind
  /** Null when the app stopped before it kept an outcome. */
  outcome: 'response' | 'transport_loss' | 'proven_not_sent' | null
  status: number | null
}

export interface FileCheck {
  /** The sequence of the request that proved it. */
  sequence: bigint
  outcome: 'attached' | 'changed' | 'record_deleted'
}

/** Why a file isn't attached. */
export type FileReason =
  | 'not_sent'
  /** InvenTree answered 400, which it can do after keeping the file. */
  | 'refused'
  /** InvenTree wouldn't let the app's user read or write there. */
  | 'not_allowed'
  | 'not_known'
  /** InvenTree holds other bytes than were sent, or took the file away. */
  | 'changed'
  | 'record_deleted'

export interface FileState {
  /** Null once it is attached. */
  reason: FileReason | null
  /** InvenTree may hold it, so it is looked for before it is sent again. */
  maybeSent: boolean
  /** Nothing more can be done for it. */
  over: boolean
}

const mayHaveSent = ({ kind, outcome }: FileAttempt) =>
  kind === 'upload' && outcome !== 'proven_not_sent'

export function fileState(
  attempts: readonly FileAttempt[],
  checks: readonly FileCheck[],
): FileState {
  const upload = attempts.findLast(mayHaveSent)
  const maybeSent = upload !== undefined
  if (checks.some((check) => check.outcome === 'attached')) {
    return { reason: null, maybeSent, over: true }
  }
  if (checks.some((check) => check.outcome === 'record_deleted')) {
    return { reason: 'record_deleted', maybeSent, over: true }
  }
  return { reason: reasonOf(attempts, checks, upload), maybeSent, over: false }
}

function reasonOf(
  attempts: readonly FileAttempt[],
  checks: readonly FileCheck[],
  upload: FileAttempt | undefined,
): FileReason {
  const last = attempts.at(-1)
  if (last?.status === 401 || last?.status === 403) {
    return 'not_allowed'
  }
  if (!upload) {
    return 'not_sent'
  }
  if (checks.some((check) => check.outcome === 'changed' && check.sequence > upload.sequence)) {
    return 'changed'
  }
  return upload.status === 400 ? 'refused' : 'not_known'
}
