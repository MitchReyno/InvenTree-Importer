export type BatchTab = 'capture' | 'processing' | 'review' | 'changes'

/** `match` replaces `inventory` for a batch on `/7`'s pipeline. */
export type ProcessingStep = 'overview' | 'examine' | 'research' | 'images' | 'inventory' | 'match'

export type BatchRoute =
  | { tab: 'capture'; photoId?: string }
  | { tab: 'processing'; step: ProcessingStep; questionId?: string }
  | { tab: 'processing'; step: ProcessingStep; sessionJobId: string; sessionAttemptId?: string }
  | { tab: 'review'; view: 'lots'; lotId?: string }
  | { tab: 'review'; view: 'map' }
  | { tab: 'review'; view: 'records'; recordType?: string; recordId?: string }
  | { tab: 'changes'; view: 'ready'; preparationId?: string }
  | { tab: 'changes'; view: 'added'; runId?: string }

export type ParsedBatchRoute =
  | {
      kind: 'route'
      batchId: string
      route: BatchRoute
      /** The query string including its `?`, or empty. */
      query: string
      /** A former `#<batch>/<subject>` link, which the batch resolves once loaded. */
      legacySubject?: string
    }
  | { kind: 'redirect'; to: string }

const PROCESSING_STEPS: readonly ProcessingStep[] = [
  'overview',
  'examine',
  'research',
  'images',
  'inventory',
  'match',
]

/** Reading and Identifying became the Examine step. */
const LEGACY_EXAMINE_STEPS = new Set(['reading', 'identifying'])

const REVIEW_VIEWS = new Set(['lots', 'map', 'records'])

function split(hash: string) {
  const trimmed = hash.replace(/^#/, '')
  const queryStart = trimmed.indexOf('?')
  const path = queryStart === -1 ? trimmed : trimmed.slice(0, queryStart)
  const query = queryStart === -1 ? '' : trimmed.slice(queryStart)

  return { segments: path.split('/').filter(Boolean), query }
}

function join(segments: (string | undefined)[], query = '') {
  return `${segments.filter((segment) => segment !== undefined).join('/')}${query}`
}

/** Old links that now live elsewhere; the query string always travels with them. */
function legacyRedirect(segments: string[], query: string): string | null {
  const [batchId, tab, first] = segments
  // Whatever followed the old step, lot, preparation or run carries over unchanged.
  const rest = segments.slice(3)

  if (tab === 'approve') {
    return join([batchId, 'changes', 'ready', first, ...rest], query)
  }
  if (tab === 'results') {
    return join([batchId, 'changes', 'added', first, ...rest], query)
  }
  if (tab === 'review' && !first) {
    return join([batchId, 'review', 'lots'], query)
  }
  if (tab === 'review' && !REVIEW_VIEWS.has(first)) {
    return join([batchId, 'review', 'lots', first, ...rest], query)
  }
  if (tab === 'processing' && !first) {
    return join([batchId, 'processing', 'overview'], query)
  }
  if (tab === 'processing' && LEGACY_EXAMINE_STEPS.has(first)) {
    return join([batchId, 'processing', 'examine', ...rest], query)
  }

  return null
}

/** The path segment before a job id that names the session page rather than a question. */
const SESSIONS_SEGMENT = 'sessions'

function processingRoute(
  first?: string,
  second?: string,
  third?: string,
  fourth?: string,
): BatchRoute {
  const step = PROCESSING_STEPS.includes(first as ProcessingStep)
    ? (first as ProcessingStep)
    : 'overview'
  if (second === SESSIONS_SEGMENT) {
    if (!third) {
      return { tab: 'processing', step }
    }
    // A fourth segment names one session (attempt) of the job's.
    return fourth
      ? { tab: 'processing', step, sessionJobId: third, sessionAttemptId: fourth }
      : { tab: 'processing', step, sessionJobId: third }
  }

  return second ? { tab: 'processing', step, questionId: second } : { tab: 'processing', step }
}

/** Record ids are encoded in the hash, since a tag record's id can hold any character. */
function decodeSegment(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function reviewRoute(first?: string, second?: string, third?: string): BatchRoute {
  if (first === 'map') {
    return { tab: 'review', view: 'map' }
  }
  if (first === 'records') {
    return {
      tab: 'review',
      view: 'records',
      ...(second ? { recordType: second } : {}),
      ...(third ? { recordId: decodeSegment(third) } : {}),
    }
  }

  return second ? { tab: 'review', view: 'lots', lotId: second } : { tab: 'review', view: 'lots' }
}

function changesRoute(first?: string, second?: string): BatchRoute {
  if (first === 'added') {
    return second
      ? { tab: 'changes', view: 'added', runId: second }
      : { tab: 'changes', view: 'added' }
  }

  return second
    ? { tab: 'changes', view: 'ready', preparationId: second }
    : { tab: 'changes', view: 'ready' }
}

/** Parses a batch hash, or names the route an old link now redirects to. */
export function parseBatchRoute(hash: string): ParsedBatchRoute {
  const { segments, query } = split(hash)
  const redirect = legacyRedirect(segments, query)
  if (redirect !== null) {
    return { kind: 'redirect', to: redirect }
  }
  const [batchId, tab, first, second, third, fourth] = segments

  switch (tab) {
    case 'processing':
      return { kind: 'route', batchId, route: processingRoute(first, second, third, fourth), query }
    case 'review':
      return { kind: 'route', batchId, route: reviewRoute(first, second, third), query }
    case 'changes':
      return { kind: 'route', batchId, route: changesRoute(first, second), query }
    case undefined:
    case 'capture':
      return {
        kind: 'route',
        batchId,
        route: first ? { tab: 'capture', photoId: first } : { tab: 'capture' },
        query,
      }
    default:
      return { kind: 'route', batchId, route: { tab: 'capture' }, query, legacySubject: tab }
  }
}

function routeSegments(route: BatchRoute): (string | undefined)[] {
  switch (route.tab) {
    case 'capture':
      return ['capture', route.photoId]
    case 'processing':
      if ('sessionJobId' in route) {
        return [
          'processing',
          route.step,
          SESSIONS_SEGMENT,
          route.sessionJobId,
          route.sessionAttemptId,
        ]
      }
      return ['processing', route.step, route.questionId]
    case 'review':
      if (route.view === 'lots') {
        return ['review', 'lots', route.lotId]
      }
      if (route.view === 'records') {
        return [
          'review',
          'records',
          route.recordType,
          route.recordId === undefined ? undefined : encodeURIComponent(route.recordId),
        ]
      }
      return ['review', 'map']
    case 'changes':
      return route.view === 'ready'
        ? ['changes', 'ready', route.preparationId]
        : ['changes', 'added', route.runId]
  }
}

/** The hash for a route, without its leading `#`. */
export function batchRouteHash(batchId: string, route: BatchRoute, query = '') {
  return join([batchId, ...routeSegments(route)], query)
}

/** A link to a batch route. */
export function batchHref(batchId: string, route: BatchRoute, query = '') {
  return `#${batchRouteHash(batchId, route, query)}`
}

/** A link that opens a job's session drawer on its Processing step. */
export function sessionHref(batchId: string, step: ProcessingStep, jobId: string) {
  return batchHref(batchId, { tab: 'processing', step }, `?session=${encodeURIComponent(jobId)}`)
}

/** A link to a job's session page, inside its Processing step. */
/**
 * A job's session page: of `attemptId`'s session only, or, given null, of every session that held
 * the job. A link from a view of one session names that session.
 */
export function sessionPageHref(
  batchId: string,
  step: ProcessingStep,
  jobId: string,
  attemptId: string | null,
) {
  return batchHref(batchId, {
    tab: 'processing',
    step,
    sessionJobId: jobId,
    ...(attemptId ? { sessionAttemptId: attemptId } : {}),
  })
}

/** The session a Processing link asks to open, from the route's query. */
export function sessionFromQuery(query: string) {
  return new URLSearchParams(query).get('session')
}

/** A link that opens a Processing step with one lot's output in focus. */
export function lotFocusHref(batchId: string, step: ProcessingStep, lotId: string) {
  return batchHref(batchId, { tab: 'processing', step }, `?lot=${encodeURIComponent(lotId)}`)
}

/** The lot a Processing link asks to focus, from the route's query. */
export function lotFromQuery(query: string) {
  return new URLSearchParams(query).get('lot')
}

/** The steps that show jobs; Match has none. */
type JobStep = Exclude<ProcessingStep, 'match'>

const JOB_STEPS: readonly JobStep[] = ['overview', 'examine', 'research', 'images', 'inventory']

/** The Processing step that shows a job of the given stage. */
export function processingStepFor(stage: string): JobStep {
  if (LEGACY_EXAMINE_STEPS.has(stage)) {
    return 'examine'
  }

  return JOB_STEPS.includes(stage as JobStep) ? (stage as JobStep) : 'overview'
}

/** Review's views use the wider review width; every other page uses the content width. */
export function pageWidthFor(hash: string): 'content' | 'review' {
  const parsed = parseBatchRoute(hash)
  const settled = parsed.kind === 'redirect' ? parseBatchRoute(parsed.to) : parsed
  return settled.kind === 'route' && settled.route.tab === 'review' ? 'review' : 'content'
}
