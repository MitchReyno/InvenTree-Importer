import type {
  SessionHistoryAttemptDto,
  SessionHistoryBriefRefDto,
  SessionHistoryDto,
  SessionHistoryEntryDto,
  SessionHistoryLinkDto,
} from '@invimport/contracts'
import { attemptFailed } from '#/agents/failed-session'
import type { EarlierAttempt } from '#/agents/session-list'

type Entry = SessionHistoryEntryDto

/** The entries a session page holds, newest first, and the cursor for the next older page. */
export type HeldHistory = {
  session: SessionHistoryDto['session']
  entries: Entry[]
  /** Where the briefs of attempts the held pages carried sit, newest first. */
  briefs?: SessionHistoryBriefRefDto[]
  before?: string
  /** Where to look below the oldest page held (`belowPage`), if anything can be there. */
  below?: string
  /** The newest page's place in the history read order (`nextHistoryOrder`). */
  readOrder?: number
  /** The batch stream position the newest page was read at; an older page never replaces it. */
  stream_cursor: SessionHistoryDto['stream_cursor']
}

/** One row of a history list: an entry, entries grouped into one, or the drawer's folded line. */
export type HistoryItem =
  | { kind: 'entry'; id: string; summary: string; entry: Entry }
  | { kind: 'group'; id: string; summary: string; entries: Entry[] }
  | { kind: 'elided'; id: string; summary: string }

/** An entry or a group: every row except the drawer's folded line. */
type EntryRow = Exclude<HistoryItem, { kind: 'elided' }>

/**
 * A row of the session page's conversation: the history's rows plus a divider per attempt, and
 * after an attempt's divider the brief it started from.
 */
export type ConversationItem =
  | HistoryItem
  | { kind: 'attempt'; id: string; attempt: SessionHistoryAttemptDto }
  | { kind: 'brief'; id: string; summary: string; ref: SessionHistoryBriefRefDto }

export type ConversationFilter = 'all' | 'messages' | 'inputs' | 'photos' | 'web'

/** Web reads are derived from their proposal and aren't rows of the page the cursor counts. */
function isStoredRow(entry: Entry) {
  return entry.details.kind !== 'web_read'
}

/**
 * Where to read on below a page: its next page, or its own end when it is full or empty. A page
 * with room shows a row saved late itself, so nothing can lie below it.
 */
export function belowPage(page: SessionHistoryDto) {
  const mayHide = page.page_full === true || page.entries.length === 0

  return page.before ?? (mayHide ? page.bottom_cursor : undefined)
}

/** Every brief of both lists once, the first list's copy first, newest first. */
export function joinBriefs(
  first: readonly SessionHistoryBriefRefDto[] | undefined,
  second: readonly SessionHistoryBriefRefDto[] | undefined,
) {
  const seen = new Set((first ?? []).map((item) => item.attempt_id))
  const briefs = [...(first ?? []), ...(second ?? []).filter((item) => !seen.has(item.attempt_id))]
  briefs.sort((a, b) => b.at.localeCompare(a.at))
  return briefs.length > 0 ? { briefs } : {}
}

/**
 * The deepest held row the page also holds, or -1: held rows below it are older than the page, since
 * the page holds every row from its own oldest up, a late commit included.
 */
function deepestShared(held: Pick<HeldHistory, 'entries'>, page: SessionHistoryDto) {
  const storedOnPage = new Set(page.entries.filter(isStoredRow).map((entry) => entry.id))

  return held.entries.findLastIndex((entry) => storedOnPage.has(entry.id))
}

/** Whether a page meets held entries, so the two join with no gap. */
export const sharesRow = (held: Pick<HeldHistory, 'entries'>, page: SessionHistoryDto) =>
  deepestShared(held, page) !== -1

/**
 * Replaces the held newest page with a fresh read of it. Held entries older than the new page
 * stay, with the briefs held pages carried, so one new entry never pushes another out of view;
 * when the new page shares no stored row with the held entries, they are dropped so no gap is
 * left, and Load older continues from it.
 */
export function mergeNewestPage(
  held: HeldHistory | undefined,
  page: SessionHistoryDto,
): HeldHistory {
  const fresh: HeldHistory = {
    session: page.session,
    entries: page.entries,
    ...joinBriefs(page.briefs, undefined),
    ...(page.before ? { before: page.before } : {}),
    ...(belowPage(page) ? { below: belowPage(page) } : {}),
    stream_cursor: page.stream_cursor,
  }
  if (!held || !page.before) {
    return fresh
  }
  const overlapAt = deepestShared(held, page)
  if (overlapAt === -1) {
    return fresh
  }
  const onPage = new Set(page.entries.map((entry) => entry.id))
  const olderHeld = held.entries.slice(overlapAt + 1).filter((entry) => !onPage.has(entry.id))
  // With nothing kept below it, the page's own end is where the history goes on.
  if (olderHeld.length === 0) {
    return fresh
  }

  return {
    session: page.session,
    entries: [...page.entries, ...olderHeld],
    ...joinBriefs(page.briefs, held.briefs),
    ...(held.before ? { before: held.before } : {}),
    ...(held.below ? { below: held.below } : {}),
    stream_cursor: page.stream_cursor,
  }
}

function evidenceLink(entry: Entry) {
  return entry.links.find(
    (link): link is Extract<SessionHistoryLinkDto, { kind: 'capture_evidence' }> =>
      link.kind === 'capture_evidence',
  )
}

const isFolded = (entry: Entry) =>
  entry.details.kind === 'photo_view' || entry.details.kind === 'web_read'

const isChat = (entry: Entry) => entry.details.kind === 'chat' || entry.details.kind === 'reply'

const GROUPED_KINDS: ReadonlySet<Entry['details']['kind']> = new Set([
  'observation',
  'lot',
  'photo_view',
  'web_read',
])

/** What an agent's routine entry did; entries that did the same thing share one row. */
function groupKey(entry: Entry): string | null {
  if (entry.who !== 'agent') {
    return null
  }
  const { details } = entry
  if (details.kind === 'proposal') {
    return details.proposal.schema_version
  }
  return GROUPED_KINDS.has(details.kind) ? details.kind : null
}

/** Whether a row ends the groups before it: what people said, and a change to earlier lots. */
function endsGroups(entry: Entry) {
  return entry.who !== 'agent' || isChat(entry) || entry.details.kind === 'regroup'
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

const countOf = (values: readonly (string | undefined)[]) =>
  new Set(values.filter((value) => value !== undefined)).size

/** A group of one lot's entries keeps the lot's name; the newest proposal is the one in force. */
function lotsSummary(entries: Entry[], lots: number, words: string) {
  if (lots > 1) {
    return `${words} ${lots} lots`
  }
  const isProposal = entries[0].details.kind === 'proposal'
  return isProposal
    ? `${entries[entries.length - 1].summary} · ${plural(entries.length - 1, 'earlier version')}`
    : `${entries[0].summary} · ${plural(entries.length - 1, 'later change')}`
}

const PROPOSAL_WORDS = {
  'examine-identity/2': 'Identified',
  'examine-facts/1': 'Checked details of',
  'research-identity/1': 'Checked the identity of',
  'research/1': 'Researched',
  'images/1': 'Chose images for',
}

function observationsSummary(entries: Entry[]) {
  const photos = countOf(
    entries.map(({ details }) =>
      details.kind === 'observation' ? details.current?.evidence_version_id : undefined,
    ),
  )
  const recorded = `Recorded ${entries.length} observations`
  if (photos === 0) {
    return recorded
  }
  const label = entries.map(evidenceLink).find((link) => link !== undefined)?.label
  return `${recorded} in ${photos === 1 && label ? label : plural(photos, 'photo')}`
}

function viewsSummary(entries: Entry[]) {
  const photos = photosIn(entries)
  return photos === 1
    ? `Prepared ${entries.length} views of ${evidenceLink(entries[0])?.label ?? 'one photo'} for the agent`
    : `Prepared ${photos} photos for the agent`
}

const LOT_WORDS = {
  formed: 'Formed',
  extended: 'Extended',
  suggested: 'Suggested changes to',
  unchanged: 'Proposed no change to',
}

/** What became of the lots when it was the same for all, or that each is listed inside. */
function lotWords(entries: Entry[]) {
  const outcomes = new Set(
    entries.flatMap(({ details }) => (details.kind === 'lot' ? [details.outcome] : [])),
  )
  const [outcome] = outcomes
  if (outcomes.size > 1) {
    return 'Worked on'
  }
  return outcome ? LOT_WORDS[outcome] : 'Proposed'
}

/** How many photos these entries' views are of. */
function photosIn(entries: Entry[]) {
  return countOf(
    entries.map(({ details }) =>
      details.kind === 'photo_view' ? details.view.version_id : undefined,
    ),
  )
}

type ProposalDetails = Extract<Entry['details'], { kind: 'proposal' }>

/** Whether every identity among these gave a name it was more than guessing at. */
function allIdentified(proposals: readonly ProposalDetails[]) {
  return proposals.every(({ proposal }) => {
    if (proposal.schema_version !== 'examine-identity/2') {
      return true
    }
    const [likeliest] = proposal.candidates
    const name = likeliest?.mpn ?? likeliest?.type ?? likeliest?.description
    return name !== undefined && likeliest?.confidence !== 'low'
  })
}

/** Several lots' proposals of one kind, saying how many wait on a question. */
function proposalsSummary(entries: Entry[], words: string) {
  const proposals = entries.flatMap(({ details }) => (details.kind === 'proposal' ? [details] : []))
  const lots = countOf(proposals.map((details) => details.proposal.subject_id))
  const summary = lotsSummary(entries, lots, allIdentified(proposals) ? words : 'Examined')
  const provisional = countOf(
    proposals
      .filter((details) => details.currentness.state === 'provisional')
      .map((details) => details.proposal.subject_id),
  )
  return lots > 1 && provisional > 0 ? `${summary} · ${provisional} provisional` : summary
}

function groupSummary(entries: Entry[]) {
  const [{ details: first }] = entries
  if (first.kind === 'observation') {
    return observationsSummary(entries)
  }
  if (first.kind === 'photo_view') {
    return viewsSummary(entries)
  }
  if (first.kind === 'web_read') {
    return `Read ${entries.length} web pages`
  }
  if (first.kind === 'proposal') {
    return proposalsSummary(entries, PROPOSAL_WORDS[first.proposal.schema_version])
  }
  // An entry whose lot is gone has no ID left to match, so it counts as its own lot.
  const lots = countOf(
    entries.map(({ id, details }) => (details.kind === 'lot' ? (details.lot?.id ?? id) : id)),
  )
  return lotsSummary(entries, lots, lotWords(entries))
}

function entryItem(entry: Entry): EntryRow {
  return { kind: 'entry', id: entry.id, summary: entry.summary, entry }
}

function runItem(run: Entry[]): EntryRow {
  return run.length > 1
    ? { kind: 'group', id: run[0].id, summary: groupSummary(run), entries: run }
    : entryItem(run[0])
}

/**
 * The oldest-first entries as rows, one for each thing the agent did however its actions
 * alternate. A row sits where its latest entry was, which is the time it shows. Questions and
 * status lines keep rows of their own without ending a group.
 */
function rowsOf<Row>(
  entries: readonly Entry[],
  keyOf: (entry: Entry) => string | null,
  toRow: (run: Entry[]) => Row,
): Row[] {
  const rows: Row[] = []
  let runs = new Map<string, Entry[]>()

  const flush = () => {
    rows.push(...[...runs.values()].map(toRow))
    runs = new Map()
  }

  for (const entry of entries) {
    if (endsGroups(entry)) {
      flush()
      rows.push(toRow([entry]))
      continue
    }
    const key = keyOf(entry) ?? entry.id
    const run = runs.get(key) ?? []
    // Deleting first moves the run to the end, where its latest entry belongs.
    runs.delete(key)
    runs.set(key, [...run, entry])
  }
  flush()
  return rows
}

/** The session page's rows: every entry, alone or in its group. */
export function groupEntries(entries: readonly Entry[]): EntryRow[] {
  return rowsOf(entries, groupKey, runItem)
}

function foldedSummary(run: Entry[]) {
  const photos = photosIn(run)
  const pages = run.filter((entry) => entry.details.kind === 'web_read').length
  const parts = [
    { count: pages, text: `read ${plural(pages, 'web page')}` },
    { count: photos, text: `viewed ${plural(photos, 'photo')}` },
  ]
  const text = parts
    .filter((part) => part.count > 0)
    .map((part) => part.text)
    .join(' · ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * The drawer's history, oldest first: the session page's rows, with photo views and web reads
 * folded together into one line the session page spells out.
 */
export function drawerItems(entries: readonly Entry[]): HistoryItem[] {
  return rowsOf<HistoryItem>(
    [...entries].reverse(),
    (entry) => (isFolded(entry) ? 'folded' : groupKey(entry)),
    (run) =>
      isFolded(run[0])
        ? { kind: 'elided', id: `elided:${run[0].id}`, summary: foldedSummary(run) }
        : runItem(run),
  )
}

const FILTERS: Record<Exclude<ConversationFilter, 'all'>, (entry: Entry) => boolean> = {
  messages: isChat,
  // The operator's answers, instructions and chat, and the app's notices of their corrections.
  inputs: (entry) => entry.who !== 'agent',
  photos: (entry) => entry.details.kind === 'photo_view',
  web: (entry) => entry.details.kind === 'web_read',
}

/** How many loaded entries a filter shows. */
export function filterCount(entries: readonly Entry[], filter: ConversationFilter) {
  return filter === 'all' ? entries.length : entries.filter(FILTERS[filter]).length
}

/** Whether a conversation row shows under a filter; attempt dividers always show, briefs only under All. */
export function shownUnder(item: ConversationItem, filter: ConversationFilter) {
  if (filter === 'all' || item.kind === 'attempt' || item.kind === 'elided') {
    return true
  }
  if (item.kind === 'brief') {
    return false
  }
  const entries = item.kind === 'group' ? item.entries : [item.entry]
  return entries.some(FILTERS[filter])
}

/**
 * The session page's conversation, oldest first: grouped actions, chat, questions and inputs,
 * with a divider where each attempt was queued, and the attempt's brief straight after it.
 * Entries are grouped only between dividers, so an attempt's actions never sit above its own
 * divider. While older entries remain to load, an attempt gets its divider only when it was
 * queued within the loaded entries or owns one of them.
 */
export function conversation(held: HeldHistory): ConversationItem[] {
  const briefOf = new Map((held.briefs ?? []).map((item) => [item.attempt_id, item]))

  // A session's only attempt is the whole conversation, and the header says how it stands. A failed
  // one keeps its divider, which holds the failure, and a later one its number and reason.
  const [only, ...others] = held.session.attempts
  const lone = others.length === 0 && only.number === 1 && !attemptFailed(only)

  const divider = (attempt: SessionHistoryAttemptDto) => {
    const brief = briefOf.get(attempt.id)
    return [...(lone ? [] : [dividerItem(attempt)]), ...(brief ? [briefItem(brief)] : [])]
  }

  const oldestFirst = [...held.entries].reverse()
  const oldestLoaded = oldestFirst[0]?.at
  const owning = new Set(
    held.entries.flatMap((entry) => (entry.who === 'agent' ? [entry.attempt] : [])),
  )
  const dividers = attemptsOldestFirst(held.session.attempts).filter((attempt) => {
    const queuedWithin = oldestLoaded !== undefined && attempt.queued_at >= oldestLoaded
    return held.before === undefined || queuedWithin || owning.has(attempt.number)
  })
  const items: ConversationItem[] = []
  let segment: Entry[] = []
  let next = 0
  for (const entry of oldestFirst) {
    if (next < dividers.length && dividers[next].queued_at <= entry.at) {
      items.push(...groupEntries(segment))
      segment = []
    }
    while (next < dividers.length && dividers[next].queued_at <= entry.at) {
      items.push(...divider(dividers[next]))
      next += 1
    }
    segment.push(entry)
  }
  items.push(...groupEntries(segment))
  for (; next < dividers.length; next += 1) {
    items.push(...divider(dividers[next]))
  }
  return items
}

/** When a conversation row happened: a group at its latest entry, as it shows. */
export function itemTime(item: ConversationItem) {
  switch (item.kind) {
    case 'entry':
      return item.entry.at
    case 'group':
      return item.entries[item.entries.length - 1].at
    case 'attempt':
      return item.attempt.queued_at
    case 'brief':
      return item.ref.at
    case 'elided':
      return null
  }
}

/** The rows that start a new local day, by index, so each day is shown once. */
export function dayStarts(items: readonly ConversationItem[]) {
  const starts = new Map<number, string>()
  let day = ''
  items.forEach((item, index) => {
    const at = itemTime(item)
    const next = at === null ? day : new Date(at).toDateString()
    if (at !== null && next !== day) {
      starts.set(index, at)
      day = next
    }
  })
  return starts
}

/** The read lists attempts newest first; the conversation needs them by queue time. */
export function attemptsOldestFirst(attempts: readonly SessionHistoryAttemptDto[]) {
  return [...attempts].sort((a, b) => a.queued_at.localeCompare(b.queued_at) || a.number - b.number)
}

function dividerItem(attempt: SessionHistoryAttemptDto): ConversationItem {
  return { kind: 'attempt', id: `attempt:${attempt.id}`, attempt }
}

function briefItem(ref: SessionHistoryBriefRefDto): ConversationItem {
  return {
    kind: 'brief',
    id: `brief:${ref.attempt_id}`,
    summary: 'The brief the attempt started from',
    ref,
  }
}

/** Each photo the loaded entries show the agent was sent, with how many views it had. */
export function viewedPhotos(entries: readonly Entry[]) {
  const photos = new Map<string, { link: SessionHistoryLinkDto; label: string; views: number }>()
  for (const entry of entries) {
    if (entry.details.kind !== 'photo_view') {
      continue
    }
    const link: SessionHistoryLinkDto = evidenceLink(entry) ??
      entry.links[0] ?? { kind: 'gone', target: 'evidence', label: 'Photo removed' }
    const key = entry.details.view.version_id
    const known = photos.get(key)
    if (known) {
      known.views += 1
    } else {
      photos.set(key, { link, label: 'label' in link ? link.label : 'Photo', views: 1 })
    }
  }
  return [...photos.values()]
}

/** The photos, notes and web pages the loaded proposals cite, once each. */
export function citedSources(entries: readonly Entry[]) {
  const sources = new Map<string, { link: SessionHistoryLinkDto; label: string }>()
  for (const entry of entries) {
    if (entry.details.kind !== 'proposal') {
      continue
    }
    for (const link of entry.links) {
      const key = sourceKey(link)
      if (key && !sources.has(key)) {
        sources.set(key, { link, label: 'label' in link ? link.label : key })
      }
    }
  }
  return [...sources.values()]
}

function sourceKey(link: SessionHistoryLinkDto) {
  if (link.kind === 'capture_evidence') {
    return `evidence:${link.version_id}`
  }
  if (link.kind === 'note') {
    return `note:${link.note_id}`
  }
  if (link.kind === 'external_url') {
    return `url:${link.url}`
  }
  // Lots, questions and the rest aren't sources.
  return null
}

/** How a row sits on the action rail: a dot for an agent's action, none for anything else. */
export type RailMark = {
  action: boolean
  /** The line below this row: solid to an adjacent action, dashed across rows between. */
  line: 'solid' | 'dashed' | null
  /** The latest action of a working session. */
  now: boolean
}

function isAction(item: ConversationItem) {
  if (item.kind === 'elided' || item.kind === 'group') {
    return item.kind === 'elided' || item.entries[0].who === 'agent'
  }
  if (item.kind === 'attempt' || item.kind === 'brief') {
    return false
  }
  return item.entry.who === 'agent' && !isChat(item.entry)
}

/** Each row's place on the rail, given whether the session is working now. */
export function railMarks(items: readonly ConversationItem[], working: boolean): RailMark[] {
  const actions = items.flatMap((item, index) => (isAction(item) ? [index] : []))
  const first = actions[0] ?? -1
  const last = actions.at(-1) ?? -1

  return items.map((_item, index) => {
    const action = actions.includes(index)
    let line: RailMark['line'] = null
    if (index >= first && index < last) {
      line = action && actions.includes(index + 1) ? 'solid' : 'dashed'
    }
    return { action, line, now: working && index === last }
  })
}

/**
 * The attempts before the one shown (the read's current one unless named), newest first. With
 * none shown, as after a switch to a profile without sessions, the newest retained one is.
 */
export function earlierAttemptsOf(
  session: SessionHistoryDto['session'],
  shownId = session.current_attempt_id,
): EarlierAttempt[] {
  const ordered = attemptsOldestFirst(session.attempts)
  const shown = ordered.findIndex((attempt) => attempt.id === shownId)
  return ordered
    .slice(0, shown === -1 ? -1 : shown)
    .reverse()
    .map((attempt) => ({
      id: attempt.id,
      number: attempt.number,
      state: attempt.state,
      sessionState: attempt.session_state,
      at: attempt.ended?.at ?? attempt.queued_at,
      failure: attempt.failure,
    }))
}

export const SESSION_NOT_READING = 'This session isn’t reading this lot’s messages.'

/** A drawer's session: its job's attempt as the history lists it, or the history's current one. */
export function drawerAttemptOf(
  session: SessionHistoryDto['session'],
  job: { attempt_id?: string },
) {
  return (
    session.attempts.find((attempt) => attempt.id === job.attempt_id) ??
    session.attempts.find((attempt) => attempt.id === session.current_attempt_id)
  )
}
