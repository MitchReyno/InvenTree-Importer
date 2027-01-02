import { isBriefDatabaseFailure } from '#/db/brief-failures.ts'

/**
 * A wait on the writer check, which reads the server's version and then the token's user. The
 * queued dispatch records it and its round shows it.
 */
export type WriterWait =
  | 'server_version_unsupported'
  | 'server_version_unreadable'
  | 'writer_identity_changed'
  | 'writer_identity_unreadable'

/**
 * Why a dispatch is left unsettled for now. Each can pass by itself or be put right by the
 * operator, so the dispatch stays deliverable and is tried again. A lost database can't be
 * recorded in that database, so only a writer wait is; one lost after the claim leaves the
 * dispatch claimed, and the next attempt only inspects it. An attempt that sees the runner's stop
 * before its claim claims nothing; the runner that starts next tries again. A host claim another
 * runner left behind stays until the operator clears it, and nothing can be applied meanwhile.
 */
export type DispatchWait =
  WriterWait | 'database_unavailable' | 'runner_stopping' | 'writer_claim_held'

/** One attempt's outcome: wait and try again, or the dispatch's final result. */
export type DispatchAttempt<T> =
  { kind: 'waiting'; reason: DispatchWait } | { kind: 'decided'; result: T }

const WRITER_WAITS = new Set<string>([
  'server_version_unsupported',
  'server_version_unreadable',
  'writer_identity_changed',
  'writer_identity_unreadable',
] satisfies WriterWait[])

/** Whether `value` is a writer wait, the only reason a queued dispatch records. */
export function isWriterWait(value: unknown): value is WriterWait {
  return typeof value === 'string' && WRITER_WAITS.has(value)
}

/**
 * A refused login (class 28), which a runner restarted with corrected configuration resumes. It
 * waits as a brief database failure does. Anything else, such as a dropped database (57P04), an
 * unknown commit (40003), a system or I/O error (class 58) or an internal error (class XX), needs
 * inspection and fails the dispatch.
 */
const REFUSED_LOGIN = /^28[0-9A-Z]{3}$/

/**
 * Sorts an attempt's failure: a wait, or `null` for one that won't pass by waiting. Only these
 * known cases wait; anything else is not assumed to pass.
 */
export function waitReason(error: unknown): DispatchWait | null {
  if (!(error instanceof Error)) {
    return null
  }
  if (isWriterWait(error.message)) {
    return error.message
  }
  const code = (error as { code?: unknown }).code
  const lostDatabase =
    isBriefDatabaseFailure(error) || (typeof code === 'string' && REFUSED_LOGIN.test(code))
  return lostDatabase ? 'database_unavailable' : null
}

const FIRST_RETRY_MS = 2_000
export const LONGEST_RETRY_MS = 60_000

/** The pause after the given number of earlier waits: doubling from two seconds to a minute. */
export function retryDelayMs(waits: number) {
  const doublings = Math.min(waits, 5)
  return Math.min(FIRST_RETRY_MS * 2 ** doublings, LONGEST_RETRY_MS)
}
