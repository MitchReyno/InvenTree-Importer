import type { LiveTopicDto as LiveTopic } from '@invimport/contracts'
import type { QueryKey } from '@tanstack/react-query'

/**
 * Which live signals make a cached read stale, per query family. A frame yields two relevance
 * sets: command relevance moves the cutoffs commands wait on, and display relevance the cutoff
 * displays show as updating against. They differ only for `status`, which changes no command
 * input. For the display of reads that show status text (`SHOWS_STATUS`), a `status` topic counts as
 * `sessions`, unless the frame's progress already gave the page every line.
 */
export const QUERY_FAMILIES = [
  'agent-batch-names',
  'agent-readiness',
  'agent-session-failure',
  'agent-sessions',
  'agent-settings',
  'attention',
  'batch-defaults',
  'batches',
  'batches-identities',
  'bought-as',
  'capture',
  'catalogue-candidates',
  'category-mappings',
  'existing-part',
  'header-connection',
  'header-connection-recovery',
  'header-work',
  'manual',
  'media',
  'media-removal-impact',
  'model-catalog',
  'operator-review',
  'preparation-issues',
  'preparation-tree',
  'processing',
  'processing-images',
  'provider-check',
  'provider-sign-in-failures',
  'provider-status',
  'raw-output-list',
  'raw-output-turn',
  'readiness',
  'records',
  'records-existing-lookup',
] as const

export type QueryFamily = (typeof QUERY_FAMILIES)[number]

type RelevanceClass =
  | 'batch'
  | 'batch-sessions'
  | 'batch-status'
  | 'scope-summary'
  | 'target-catalogue'
  | 'scope-only'
  | 'effectful'
  | 'brief'

const FAMILY_CLASS: Record<QueryFamily, RelevanceClass> = {
  'agent-batch-names': 'batch-sessions',
  // On a VM it asks the guest for a key's status, so only its owner and the settings start it.
  'agent-readiness': 'effectful',
  'agent-session-failure': 'scope-summary',
  'agent-sessions': 'scope-summary',
  'agent-settings': 'scope-summary',
  attention: 'batch-sessions',
  'batch-defaults': 'scope-summary',
  batches: 'scope-summary',
  'batches-identities': 'scope-summary',
  'bought-as': 'target-catalogue',
  capture: 'batch',
  'catalogue-candidates': 'target-catalogue',
  'category-mappings': 'target-catalogue',
  'existing-part': 'target-catalogue',
  'header-connection': 'scope-only',
  // The forced connection probe, which the server treats as a command.
  'header-connection-recovery': 'effectful',
  // Its batch argument orders the actor-wide read; it doesn't filter it.
  'header-work': 'scope-summary',
  manual: 'batch',
  media: 'batch',
  'media-removal-impact': 'batch',
  'model-catalog': 'scope-only',
  'operator-review': 'batch',
  'preparation-issues': 'batch',
  'preparation-tree': 'scope-summary',
  // Refined per key below: transcripts and activity follow status traffic.
  processing: 'batch-sessions',
  'processing-images': 'batch-sessions',
  // A forced provider check.
  'provider-check': 'effectful',
  'provider-sign-in-failures': 'scope-summary',
  // Even a plain read can start a Codex account check on a cache miss.
  'provider-status': 'effectful',
  'raw-output-list': 'scope-summary',
  'raw-output-turn': 'scope-summary',
  readiness: 'scope-only',
  records: 'batch',
  'records-existing-lookup': 'target-catalogue',
}

/**
 * Families whose session-affected reads also show status lines (Processing's job rows, the session
 * list, the header pill). Status traffic makes them stale for display as a session change would,
 * unless its lines were pushed; it never moves their command cutoff.
 */
const SHOWS_STATUS: ReadonlySet<string> = new Set(['processing', 'agent-sessions', 'header-work'])

/** The topics that change what a batch read holds, as opposed to sessions or status lines. */
const BATCH_CONTENT: readonly LiveTopic[] = ['capture', 'media', 'processing', 'review']

/**
 * What a live signal says changed. `boundary` is a `ready`, a reset or a loss of coverage.
 * `agent_settings` names no batch, and any read may depend on the settings.
 */
export type LiveSignal =
  | {
      kind: 'changed'
      batchId: string
      topics: readonly LiveTopic[]
      /** The page has every status line the frame announces, so showing them needs no read. */
      statusPushed?: boolean
    }
  | { kind: 'agent_settings' }
  | { kind: 'boundary' }

export interface Relevance {
  /** The signal moves this key's command cutoff and fences its in-flight read. */
  command: boolean
  /** The signal makes this key's displayed read stale. */
  display: boolean
  /** Nothing says what the key depends on, so its established proof ends too. */
  unclassified?: true
}

/** A key's place in the classification, from its prefix-free resource segments. */
export interface ClassifiedKey {
  family: string
  relevanceClass: RelevanceClass | undefined
  /** The batch the read describes, if it is batch-scoped. */
  batchId: string | undefined
  /** A read that shows status lines without being status-affected (`SHOWS_STATUS`). */
  showsStatus: boolean
}

const SCOPE_PREFIX_LENGTH = 5

/** Classifies a query key; `undefined` for a key outside the server scope's families. */
export function classifyKey(queryKey: QueryKey): ClassifiedKey | undefined {
  if (queryKey[0] === 'session-brief') {
    // ['session-brief', origin, actor, target, context, batch, job, attempt, opening]
    return {
      family: 'session-brief',
      relevanceClass: 'brief',
      batchId: String(queryKey[5]),
      showsStatus: false,
    }
  }
  if (queryKey[0] !== 'intake') {
    return undefined
  }
  const [family, ...rest] = queryKey.slice(SCOPE_PREFIX_LENGTH).map(String)
  if (family === undefined) {
    return undefined
  }
  const relevanceClass = refinedClass(family, rest)
  // Processing's own snapshot and Capture's copy of it show job status lines; its other
  // sub-reads are classified apart.
  const showsStatus =
    SHOWS_STATUS.has(family) &&
    (family !== 'processing' || rest.length === 1 || rest[1] === 'status')
  return { family, relevanceClass, batchId: batchOf(family, relevanceClass, rest), showsStatus }
}

function refinedClass(family: string, rest: string[]): RelevanceClass | undefined {
  if (!(family in FAMILY_CLASS)) {
    return undefined
  }
  const base = FAMILY_CLASS[family as QueryFamily]
  // A list narrowed to one batch counts and totals only that batch's sessions.
  if (family === 'agent-sessions' && rest[1] !== undefined && rest[1] !== 'every-batch') {
    return 'batch-sessions'
  }
  if (family === 'processing') {
    const [, part, , view] = rest
    if (part === 'activity') {
      return 'batch-status'
    }
    // A job's mounted transcript pages; its earlier-attempts list is a session read.
    if (part === 'history' && view !== 'attempts') {
      return 'batch-status'
    }
  }
  return base
}

function batchOf(family: string, relevanceClass: RelevanceClass | undefined, rest: string[]) {
  const batchScoped =
    relevanceClass === 'batch' ||
    relevanceClass === 'batch-sessions' ||
    relevanceClass === 'batch-status' ||
    relevanceClass === 'target-catalogue'
  if (!batchScoped) {
    return undefined
  }
  // The session list's batch filter follows its status filter (`sessionListKey`).
  const batchId = family === 'agent-sessions' ? rest[1] : rest[0]
  // Settings' catalogue candidates belong to no batch.
  return batchId === undefined || batchId === 'settings' ? undefined : batchId
}

/** Whether a frame with these topics, for this batch or another, makes the class stale. */
function matches(
  relevanceClass: RelevanceClass,
  topics: ReadonlySet<LiveTopic>,
  sameBatch: boolean,
): boolean {
  const any = (wanted: readonly LiveTopic[]) => wanted.some((topic) => topics.has(topic))

  const nonStatus = [...topics].some((topic) => topic !== 'status')
  switch (relevanceClass) {
    case 'batch':
      return sameBatch && any(BATCH_CONTENT)
    case 'batch-sessions':
      return sameBatch && nonStatus
    case 'batch-status':
      return sameBatch && topics.size > 0
    case 'scope-summary':
      return nonStatus
    case 'target-catalogue':
      // A manual run on any batch can create target records.
      return (sameBatch && any(BATCH_CONTENT)) || topics.has('review')
    case 'brief':
      return sameBatch && topics.has('media')
    case 'scope-only':
    case 'effectful':
      return false
  }
}

/** The relevance of one signal to one cached key. */
export function relevanceOf(queryKey: QueryKey, signal: LiveSignal): Relevance {
  const key = classifyKey(queryKey)
  if (key?.relevanceClass === 'effectful') {
    return { command: false, display: false }
  }
  // An unclassified read is assumed affected by everything; whether it is refetched is separate.
  if (key?.relevanceClass === undefined) {
    return { command: true, display: true, unclassified: true }
  }
  if (signal.kind !== 'changed') {
    return { command: true, display: true }
  }
  const sameBatch = key.batchId === signal.batchId
  const commandTopics = new Set(signal.topics.filter((topic) => topic !== 'status'))
  // Status-affected reads match status itself; other reads that show status text count it as
  // sessions, and the rest ignore it.
  const displayTopics =
    key.relevanceClass === 'batch-status'
      ? new Set(signal.topics)
      : key.showsStatus && !signal.statusPushed
        ? new Set(
            signal.topics.map((topic): LiveTopic => (topic === 'status' ? 'sessions' : topic)),
          )
        : commandTopics
  return {
    command: matches(key.relevanceClass, commandTopics, sameBatch),
    display: matches(key.relevanceClass, displayTopics, sameBatch),
  }
}

/**
 * Whether reconciliation may refetch a key: classified reads are read-only by classification,
 * effectful ones never are, and an unclassified read only when its query registers
 * `meta.readOnly`.
 */
export function refetchable(queryKey: QueryKey, meta: Record<string, unknown> | undefined) {
  const key = classifyKey(queryKey)
  if (key?.relevanceClass === 'effectful') {
    return false
  }
  if (key === undefined || key.relevanceClass === undefined) {
    return meta?.readOnly === true
  }
  return true
}
