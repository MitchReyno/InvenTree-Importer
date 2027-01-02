import { batchVersionDigests, evidenceNotes, versionLabels } from '#/media/reads.service.ts'
import type { PoolClient } from 'pg'
import { keptFields } from '#/processing/kept-outputs.service.ts'
import { questionClosures } from '#/processing/questions/question-closures.service.ts'
import {
  type CategoryCheckDto,
  questionView,
  type CaptureSnapshotDto,
  type ProcessingInputV7Dto,
  type ProcessingQuestionDto,
  type SessionAnswerPayloadDto,
  type SessionAskArgsV2Dto,
  type SessionHistoryDetailsDto,
  type SessionHistoryEntryDto,
  type SessionHistoryLinkDto,
  type SessionInboxItemDto,
  type SessionOutboxItemDto,
  type StageProposalDto,
  type RegroupMoveDto,
} from '@invimport/contracts'
import { failDamaged } from '#/processing/model.ts'
import { answerEffects } from '#/processing/questions/answer-summary.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { retainedSessionProposal, retainedSessionQuestion } from '#/processing/retained.service.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { removedEvidenceIds } from '#/media/removal/removal.service.ts'
import {
  proposalCitations,
  valueSourceEntries,
  type ProposalCitation,
} from '#/processing/provenance.ts'
import { instructionTimes, observationsWithLot } from '#/capture/reads.service.ts'
import { batchQuestionsById } from '#/processing/reads.service.ts'
import { selectAttemptProposals } from './history.repository.ts'
import { selectGivenItems } from './handover.repository.ts'
import { namedDeliveries } from './handover.service.ts'
import { proposalTitle } from './proposal-title.ts'
import type { HistoryJob } from '#/agents/model.ts'

/** One stored row of the page, validated against its stream's contract, with its job. */
export type HistoryRow =
  | { stream: 'outbox'; jobId: string; item: SessionOutboxItemDto; attemptNumber: number }
  | {
      stream: 'inbox'
      jobId: string
      item: SessionInboxItemDto
      actorId: string | null
      idempotencyKey: string
    }

/** The batch's jobs whose rows are resolved together, each with its inbox cursor. */
export interface HistoryContext {
  batchId: string
  jobs: ReadonlyMap<string, HistoryJob>
  /** Lots whose proposals resolve, when more than `jobs`: every lot of a session read whole. */
  members?: ReadonlyMap<string, Pick<HistoryJob, 'subjectId'>>
  capture: CaptureSnapshotDto
  ackedSeq: ReadonlyMap<string, bigint>
  /** The session read whole; null for a job's history across its sessions. */
  viewer: string | null
}

type OutboxOf<K extends SessionOutboxItemDto['kind']> = Extract<SessionOutboxItemDto, { kind: K }>
type InboxOf<K extends SessionInboxItemDto['kind']> = Extract<SessionInboxItemDto, { kind: K }>
type CurrentObservation = NonNullable<
  Extract<SessionHistoryDetailsDto, { kind: 'observation' }>['current']
>
type Currentness = Extract<SessionHistoryDetailsDto, { kind: 'proposal' }>['currentness']

const SUMMARY_MAX_CHARACTERS = 300
const LABEL_MAX_CHARACTERS = 256

/** One line of at most `max` code points, as the contract counts them. */
function oneLine(text: string, max = SUMMARY_MAX_CHARACTERS) {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const characters = [...flat]
  if (characters.length <= max) {
    return flat || '…'
  }
  return `${characters.slice(0, max - 1).join('')}…`
}

function outboxEntryId(item: SessionOutboxItemDto) {
  return `outbox:${item.session_id}:${item.seq}`
}

/**
 * An inbox row's entry ID. A row of another lot's lineage than the read's own jobs names that
 * lineage, since each lineage numbers its rows from 1.
 */
function inboxEntryId(item: SessionInboxItemDto, lineageId: string, own: boolean) {
  return own ? `inbox:${item.seq}` : `inbox:${lineageId}:${item.seq}`
}

/** IDs each kind on the page refers to, gathered before one query per kind. */
function referencedIds(rows: readonly HistoryRow[], capture: CaptureSnapshotDto) {
  const ids = {
    observations: new Set<string>(),
    proposalAttempts: new Set<string>(),
    questions: new Set<string>(),
    instructions: new Set<string>(),
  }
  const lots = new Map(capture.lots.map((lot) => [lot.id, lot]))
  for (const row of rows) {
    const { item } = row
    if (item.kind === 'observation') {
      ids.observations.add(item.payload.evidence_observation_id)
    } else if (item.kind === 'lot') {
      for (const id of lots.get(item.payload.lot_id)?.evidence_observation_ids ?? []) {
        ids.observations.add(id)
      }
    } else if (item.kind === 'regroup') {
      for (const move of item.payload.moves ?? []) {
        ids.observations.add(move.observation_id)
      }
    } else if (item.kind === 'proposal' && row.stream === 'outbox') {
      ids.proposalAttempts.add(row.item.session_id)
    } else if (item.kind === 'question') {
      ids.questions.add(item.payload.question_id)
    } else if (item.kind === 'answer') {
      ids.questions.add(item.payload.question_id)
    } else if (item.kind === 'instruction') {
      ids.instructions.add(item.payload.instruction_id)
    }
  }
  return ids
}

/** Observations by ID with their current values and active lot, removed versions included. */
async function observationsById(client: PoolClient, batchId: string, ids: Set<string>) {
  if (!ids.size) {
    return new Map<string, Omit<CurrentObservation, 'evidence_id'>>()
  }
  const rows = await observationsWithLot(client, batchId, ids)
  return new Map(
    rows.rows.map(({ origin, operator_edited, ...row }) => [
      row.id,
      { ...row, authorship: { origin, operator_edited } },
    ]),
  )
}

/** Every evidence version of the batch with its item's label and whether the item is removed. */
async function evidenceDirectory(client: PoolClient, batchId: string) {
  const rows = await versionLabels(client, batchId)
  const removed = await removedEvidenceIds(client, batchId)
  return new Map(
    rows.rows.map((row) => [
      row.version_id,
      { evidenceId: row.evidence_id, label: row.label, removed: removed.has(row.evidence_id) },
    ]),
  )
}

type EvidenceDirectory = Awaited<ReturnType<typeof evidenceDirectory>>

interface RetainedProposal {
  id: string
  attemptId: string
  entryId: string
  value: StageProposalDto
  categoryCheck: CategoryCheckDto | null
  tagChecks: CategoryCheckDto[] | null
  kept: ReturnType<typeof keptFields>
}

/**
 * Every proposal of the attempts that have one on the page, in each attempt's outbox sequence
 * (not creation time, which is a transaction's start), so a web read is linked to the first
 * proposal of its attempt that cites it, even one on an older page.
 */
async function proposalsOfAttempts(
  client: PoolClient,
  context: HistoryContext,
  attemptIds: Set<string>,
) {
  const byId = new Map<string, RetainedProposal>()
  if (!attemptIds.size) {
    return byId
  }
  const rows = await selectAttemptProposals(
    client,
    (context.members ?? context.jobs).keys(),
    attemptIds,
  )
  const versions = await batchVersions(client, context.batchId)
  const lots = new Set(context.capture.lots.map((lot) => lot.id))
  const manifests = new Map<string, ProcessingInputV7Dto>()
  for (const row of rows.rows) {
    const manifest =
      manifests.get(row.input_id) ?? decodeSessionInput(row.manifest_bytes, row.manifest_digest)
    manifests.set(row.input_id, manifest)
    const value = retainedSessionProposal(
      {
        attemptId: row.attempt_id,
        jobId: row.job_id,
        commandId: row.command_id,
        manifestDigest: row.manifest_digest,
        envelopeBytes: row.envelope_bytes,
        envelopeDigest: row.envelope_digest,
        disposition: row.disposition,
        valueBytes: row.value_bytes,
        valueDigest: row.value_digest,
      },
      (
        (context.members ?? context.jobs).get(row.job_id) ??
        failDamaged('retained_proposal_binding_invalid')
      ).subjectId,
      manifest,
      lots,
      versions,
    )
    byId.set(row.id, {
      id: row.id,
      attemptId: row.attempt_id,
      entryId: `outbox:${row.attempt_id}:${row.seq}`,
      value,
      categoryCheck: row.category_check,
      tagChecks: row.tag_checks,
      kept: keptFields(row),
    })
  }
  return byId
}

/** The batch's versions a session may have been delivered after opening, as the snapshot reads. */
async function batchVersions(client: PoolClient, batchId: string) {
  const rows = await batchVersionDigests(client, batchId)
  return rows.rows
}

/** For each proposal, the web pages it is the first in its attempt to cite, by source index. */
function firstWebCitations(proposals: Map<string, RetainedProposal>) {
  const seen = new Set<string>()
  const first = new Map<string, number[]>()
  for (const proposal of proposals.values()) {
    const indexes: number[] = []
    proposal.value.sources.forEach((source, index) => {
      if (source.kind !== 'web_page') {
        return
      }
      const key = `${proposal.attemptId} ${source.url}`
      if (!seen.has(key)) {
        seen.add(key)
        indexes.push(index)
      }
    })
    first.set(proposal.id, indexes)
  }
  return first
}

/**
 * The notes the page's proposals cite: capture notes from the snapshot, evidence notes from one
 * read of their rows.
 */
async function notesById(
  client: PoolClient,
  context: HistoryContext,
  proposals: Map<string, RetainedProposal>,
) {
  const cited = new Set<string>()
  for (const proposal of proposals.values()) {
    for (const source of citedSources(proposal.value)) {
      if (source.kind === 'note') {
        cited.add(source.note_id)
      }
    }
  }
  const notes = new Map<string, { text: string; subjectId: string | null; evidenceId?: string }>()
  for (const note of context.capture.notes) {
    if (cited.has(note.id)) {
      notes.set(note.id, { text: note.text, subjectId: note.subject_id })
    }
  }
  const missing = [...cited].filter((id) => !notes.has(id))
  if (!missing.length) {
    return notes
  }
  const rows = await evidenceNotes(client, context.batchId, missing)
  for (const row of rows.rows) {
    notes.set(row.id, {
      text: row.text.trim() ? row.text : 'Evidence note',
      subjectId: null,
      evidenceId: row.evidence_id,
    })
  }
  return notes
}

interface RetainedQuestion {
  ask: SessionAskArgsV2Dto
  state: 'open' | 'answered' | 'superseded'
  jobSubjectId: string | null
  /** The identity revision it was asked under, and how its session closed it. */
  identity: Pick<ProcessingQuestionDto, 'identity_revision' | 'closure'>
}

/**
 * Questions by ID, from any job of the batch: a proposal can be provisional on another
 * session's question, such as the lead session's question about its lot.
 */
async function questionsById(client: PoolClient, context: HistoryContext, ids: Set<string>) {
  const byId = new Map<string, RetainedQuestion>()
  if (!ids.size) {
    return byId
  }
  const rows = await batchQuestionsById(client, context.batchId, ids)
  const subjects = new Set([
    ...context.capture.lots.map((lot) => lot.id),
    ...context.capture.parts.map((part) => part.id),
  ])
  const closures = await questionClosures(client, [...ids])
  for (const row of rows.rows) {
    const ask = retainedSessionQuestion(
      {
        attemptId: row.attempt_id,
        jobId: row.job_id,
        commandId: row.command_id,
        manifestDigest: row.manifest_digest,
        envelopeBytes: row.envelope_bytes,
        envelopeDigest: row.envelope_digest,
        disposition: row.disposition,
        specBytes: row.spec_bytes,
        specDigest: row.spec_digest,
      },
      row.job_subject_id,
      subjects,
    )
    // An open question of an earlier attempt can no longer be answered.
    const superseded = row.state === 'open' && row.attempt_id !== row.job_current_attempt_id
    const state = superseded ? 'superseded' : (row.state as RetainedQuestion['state'])
    const closure = closures.get(row.id)
    byId.set(row.id, {
      ask,
      state,
      jobSubjectId: row.job_subject_id,
      identity: {
        ...(row.identity_revision ? { identity_revision: row.identity_revision } : {}),
        ...(closure ? { closure } : {}),
      },
    })
  }
  return byId
}

/** When each instruction version was saved. */
async function instructionsSavedAt(client: PoolClient, batchId: string, ids: Set<string>) {
  if (!ids.size) {
    return new Map<string, string>()
  }
  const rows = await instructionTimes(client, batchId, ids)
  return new Map(rows.rows.map((row) => [row.id, row.created_at.toISOString()]))
}

/** What the question is about: its subject, or its job's lot when it names none. */
function questionSubject(question: RetainedQuestion) {
  return question.ask.subject_id ?? question.jobSubjectId
}

/** The resolved records a page's entries are built from, read once per kind. */
interface Resolved {
  context: HistoryContext
  lots: Map<string, CaptureSnapshotDto['lots'][number]>
  parts: Map<string, CaptureSnapshotDto['parts'][number]>
  observations: Awaited<ReturnType<typeof observationsById>>
  evidence: EvidenceDirectory
  notes: Awaited<ReturnType<typeof notesById>>
  proposals: Map<string, RetainedProposal>
  webCitations: Map<string, number[]>
  currentness: Awaited<ReturnType<typeof proposalCurrentnessFacts>>
  questions: Map<string, RetainedQuestion>
  instructions: Map<string, string>
}

function lotLink(resolved: Resolved, lotId: string): SessionHistoryLinkDto {
  const lot = resolved.lots.get(lotId)
  if (!lot) {
    return { kind: 'gone', target: 'lot', label: 'Lot no longer exists' }
  }
  if (lot.retired) {
    return { kind: 'gone', target: 'lot', label: 'Lot retired' }
  }
  return { kind: 'lot', lot_id: lot.id, label: oneLine(lot.label, LABEL_MAX_CHARACTERS) }
}

/** The lot's Review link and its place on the map, or one gone link. */
function lotLinks(resolved: Resolved, lotId: string): SessionHistoryLinkDto[] {
  const link = lotLink(resolved, lotId)
  return link.kind === 'lot' ? [link, { kind: 'map', lot_id: lotId }] : [link]
}

function evidenceLink(resolved: Resolved, versionId: string, page: number): SessionHistoryLinkDto {
  const found = resolved.evidence.get(versionId)
  if (!found) {
    return { kind: 'gone', target: 'evidence', label: 'Photo no longer exists' }
  }
  if (found.removed) {
    return { kind: 'gone', target: 'evidence', label: 'Photo removed' }
  }
  return {
    kind: 'capture_evidence',
    evidence_id: found.evidenceId,
    version_id: versionId,
    page,
    label: oneLine(found.label, LABEL_MAX_CHARACTERS),
  }
}

function evidenceLabel(resolved: Resolved, versionId: string) {
  return resolved.evidence.get(versionId)?.label ?? 'a photo'
}

function questionLink(resolved: Resolved, questionId: string): SessionHistoryLinkDto {
  const question = resolved.questions.get(questionId)
  if (!question) {
    return { kind: 'gone', target: 'question', label: 'Question no longer exists' }
  }
  return {
    kind: 'question',
    question_id: questionId,
    label: oneLine(questionView(question.ask).title, LABEL_MAX_CHARACTERS),
  }
}

function currentObservation(resolved: Resolved, id: string): CurrentObservation | null {
  const row = resolved.observations.get(id)
  if (!row) {
    return null
  }
  const evidence = resolved.evidence.get(row.evidence_version_id)
  if (!evidence) {
    return null
  }
  return { ...row, evidence_id: evidence.evidenceId }
}

type Built = Pick<SessionHistoryEntryDto, 'summary' | 'links' | 'details'>

function observationEntry(resolved: Resolved, item: OutboxOf<'observation'>): Built {
  const current = currentObservation(resolved, item.payload.evidence_observation_id)
  const links = observationLinks(resolved, item.payload.evidence_observation_id)
  const where = current ? ` in ${evidenceLabel(resolved, current.evidence_version_id)}` : ''
  return {
    summary: oneLine(`Recorded an observation${where}`),
    links,
    details: { kind: 'observation', current },
  }
}

const LOT_VERBS = {
  formed: 'Formed',
  extended: 'Extended',
  suggested: 'Suggested changes to',
  unchanged: 'Proposed no change to',
}

function lotEntry(resolved: Resolved, item: OutboxOf<'lot'>): Built {
  const lot = resolved.lots.get(item.payload.lot_id)
  const outcome = item.payload.outcome ?? null
  const separationReason = item.payload.separation_reason ?? null
  const observations = (lot?.evidence_observation_ids ?? []).flatMap((id) => {
    const current = currentObservation(resolved, id)
    return current ? [current] : []
  })
  const estimate =
    lot?.estimated_quantity && lot.quantity_basis
      ? { quantity: lot.estimated_quantity, basis: lot.quantity_basis }
      : null
  const label = lot ? lot.label : 'a lot'
  return {
    // An item recorded before outcomes were kept doesn't say whether it formed the lot.
    summary: oneLine(`${outcome ? LOT_VERBS[outcome] : 'Proposed'} ${label}`),
    links: lotLinks(resolved, item.payload.lot_id),
    details: {
      kind: 'lot',
      lot: lot
        ? {
            id: lot.id,
            label: oneLine(lot.label, LABEL_MAX_CHARACTERS),
            retired: lot.retired,
            operator_edited: lot.operator_edited,
            observations,
            selected_quantity: lot.quantity,
            estimate,
            part_subject_id: lot.part_subject_id,
          }
        : null,
      current: true,
      outcome,
      separation_reason: separationReason,
      // Items recorded before propose_lot took a reason, or calls that gave none.
      not_retained: separationReason ? [] : ['separation_reason'],
    },
  }
}

function regroupSummary(moves: readonly RegroupMoveDto[]) {
  const count = (outcome: RegroupMoveDto['outcome']) =>
    moves.filter((move) => move.outcome === outcome).length

  const observations = (n: number) => `${n} ${n === 1 ? 'observation' : 'observations'}`

  const parts = [
    count('applied') ? `moved ${observations(count('applied'))}` : '',
    count('suggested') ? `suggested moving ${observations(count('suggested'))}` : '',
    count('unchanged') ? `${count('unchanged')} already in place` : '',
  ].filter(Boolean)
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function regroupEntry(resolved: Resolved, item: OutboxOf<'regroup'>): Built {
  const { moves, lot_ids: lotIds } = item.payload
  const affected = moves
    ? [...new Set(moves.flatMap((move) => [move.from_lot_id, move.to_lot_id]))].filter(
        (id): id is string => id !== null,
      )
    : lotIds
  const links = affected.map((id) => lotLink(resolved, id))
  let summary: string
  if (moves) {
    summary = regroupSummary(moves)
  } else {
    const labels = lotIds.map((id) => resolved.lots.get(id)?.label ?? 'a lot')
    summary = `Regrouped observations into ${labels.join(', ')}`
  }
  return {
    summary: oneLine(summary),
    links,
    details: { kind: 'regroup', lot_ids: lotIds, ...(moves ? { moves } : {}) },
  }
}

function proposalCurrentnessOf(resolved: Resolved, proposalId: string): Currentness {
  const facts = resolved.currentness.get(proposalId)
  if (facts?.stale) {
    return { state: 'stale', reason: facts.stale }
  }
  if (facts?.provisionalQuestionIds.length) {
    return { state: 'provisional', question_ids: facts.provisionalQuestionIds }
  }
  return { state: 'current' }
}

function noteLink(resolved: Resolved, noteId: string): SessionHistoryLinkDto {
  const note = resolved.notes.get(noteId)
  if (!note) {
    return { kind: 'gone', target: 'note', label: 'Note no longer exists' }
  }
  return {
    kind: 'note',
    note_id: noteId,
    subject_id: note.subjectId,
    ...(note.evidenceId ? { evidence_id: note.evidenceId } : {}),
    label: oneLine(note.text, LABEL_MAX_CHARACTERS),
  }
}

/** A source's identity, so one cited in several places is linked once. */
function sourceKey(source: ProposalCitation) {
  switch (source.kind) {
    case 'media_version':
      return `media_version ${source.version_id}`
    case 'note':
      return `note ${source.note_id}`
    case 'web_page':
      return `web_page ${source.url}`
    default:
      return null
  }
}

/** The proposal's top-level sources and its values' sources that link somewhere, each once. */
function citedSources(proposal: StageProposalDto) {
  const seen = new Set<string>()
  return proposalCitations(proposal).filter((source) => {
    const key = sourceKey(source)
    if (key === null || seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** The observations an Examine output's values name as their sources, each once. */
function valueObservations(proposal: StageProposalDto) {
  return valueSourceEntries(proposal).flatMap((entry) =>
    entry.kind === 'evidence_observation' ? [entry.evidence_observation_id] : [],
  )
}

/** The observations a proposal relies on that the batch still has, as it holds them now. */
function citedObservations(resolved: Resolved, proposal: StageProposalDto) {
  const cited = new Set(
    proposal.relies_on.sources.flatMap((source) =>
      source.kind === 'evidence_observation' ? [source.evidence_observation_id] : [],
    ),
  )
  return resolved.context.capture.evidence_observations
    .filter((observation) => cited.has(observation.id))
    .map(({ id, revision, region, readings }) => ({ id, revision, region, readings }))
}

/** A value's observation: its photo page and its region on the map, or a gone link. */
function observationLinks(resolved: Resolved, id: string): SessionHistoryLinkDto[] {
  const current = currentObservation(resolved, id)
  if (!current) {
    return [{ kind: 'gone', target: 'observation', label: 'Observation no longer exists' }]
  }
  return [
    evidenceLink(resolved, current.evidence_version_id, current.page),
    { kind: 'map', observation_id: current.id },
  ]
}

/** The proposal's source links, each target once. */
function sourceLinks(resolved: Resolved, proposal: StageProposalDto): SessionHistoryLinkDto[] {
  const seen = new Set<string>()
  return [
    ...valueObservations(proposal).flatMap((id) => observationLinks(resolved, id)),
    ...citedLinks(resolved, proposal),
  ].filter((link) => {
    const key = JSON.stringify(link)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function citedLinks(resolved: Resolved, proposal: StageProposalDto): SessionHistoryLinkDto[] {
  return citedSources(proposal).flatMap((source): SessionHistoryLinkDto[] => {
    if (source.kind === 'media_version') {
      return [evidenceLink(resolved, source.version_id, 1)]
    }
    if (source.kind === 'note') {
      return [noteLink(resolved, source.note_id)]
    }
    if (source.kind === 'web_page') {
      return [
        {
          kind: 'external_url',
          url: source.url,
          label: oneLine(source.title ?? new URL(source.url).hostname, LABEL_MAX_CHARACTERS),
        },
      ]
    }
    return []
  })
}

function proposalEntry(resolved: Resolved, item: OutboxOf<'proposal'>): Built {
  const proposal =
    resolved.proposals.get(item.payload.proposal_id) ??
    failDamaged('retained_proposal_binding_invalid')
  const currentness = proposalCurrentnessOf(resolved, proposal.id)
  const questions =
    currentness.state === 'provisional'
      ? currentness.question_ids.map((id) => questionLink(resolved, id))
      : []
  const suffix = currentness.state === 'current' ? '' : ` · ${currentness.state}`
  return {
    summary:
      oneLine(
        proposalTitle(proposal.value, resolved.lots.get(proposal.value.subject_id)?.label),
        SUMMARY_MAX_CHARACTERS - suffix.length,
      ) + suffix,
    links: [
      ...lotLinks(resolved, proposal.value.subject_id),
      ...sourceLinks(resolved, proposal.value),
      ...questions,
    ],
    details: {
      kind: 'proposal',
      proposal_id: proposal.id,
      proposal: proposal.value,
      ...(proposal.categoryCheck ? { category_check: proposal.categoryCheck } : {}),
      ...(proposal.tagChecks ? { tag_checks: proposal.tagChecks } : {}),
      ...proposal.kept,
      currentness,
      cited_observations: citedObservations(resolved, proposal.value),
    },
  }
}

/** Web pages the proposal is the first in its attempt to cite, placed with it. */
function webReadEntries(
  resolved: Resolved,
  proposalEntry: SessionHistoryEntryDto,
  item: OutboxOf<'proposal'>,
): SessionHistoryEntryDto[] {
  const proposal = resolved.proposals.get(item.payload.proposal_id)
  if (!proposal) {
    return []
  }
  return (resolved.webCitations.get(proposal.id) ?? []).flatMap((index) => {
    const source = proposal.value.sources[index]
    if (source?.kind !== 'web_page') {
      return []
    }
    const name = source.title ?? new URL(source.url).hostname
    return [
      {
        ...proposalEntry,
        id: `${proposalEntry.id}:web:${index}`,
        summary: oneLine(`Read ${name}`),
        links: [
          {
            kind: 'external_url',
            url: source.url,
            label: oneLine(name, LABEL_MAX_CHARACTERS),
          },
        ],
        details: {
          kind: 'web_read',
          url: source.url,
          ...(source.title ? { title: source.title } : {}),
          ...(source.read_at ? { read_at: source.read_at } : {}),
          proposal_entry_id: proposalEntry.id,
        },
      } as SessionHistoryEntryDto,
    ]
  })
}

function questionEntry(resolved: Resolved, item: OutboxOf<'question'>): Built {
  const question =
    resolved.questions.get(item.payload.question_id) ??
    failDamaged('retained_question_binding_invalid')
  const subject = questionSubject(question)
  const lot = subject && resolved.lots.has(subject) ? lotLinks(resolved, subject) : []
  return {
    summary: oneLine(`Asked: ${questionView(question.ask).title}`),
    links: [questionLink(resolved, item.payload.question_id), ...lot],
    details: {
      kind: 'question',
      question_id: item.payload.question_id,
      question: question.ask,
      state: question.state,
      ...question.identity,
    },
  }
}

function photoViewEntry(resolved: Resolved, item: OutboxOf<'photo_view'>): Built {
  const view = item.payload
  const found = resolved.evidence.get(view.version_id)
  const where = evidenceLabel(resolved, view.version_id)
  const page = view.page > 1 ? `, page ${view.page}` : ''
  return {
    // A view records an image prepared for the agent, not that it was read.
    summary: oneLine(`Prepared ${view.region ? 'part of ' : ''}${where}${page} for the agent`),
    links: [evidenceLink(resolved, view.version_id, view.page)],
    details: {
      kind: 'photo_view',
      view,
      // A removed version can no longer be recut.
      crop: found && !found.removed ? { attempt_id: item.session_id, seq: item.seq } : null,
    },
  }
}

function answerValueText(value: SessionAnswerPayloadDto['steps'][number]['value']) {
  if (value.kind === 'number') {
    return `${value.value} ${value.basis}`
  }
  if (value.kind === 'text') {
    return value.text
  }
  return 'label' in value ? value.label : value.other
}

function answerEntry(resolved: Resolved, item: InboxOf<'answer'>): Built {
  const payload = item.payload
  const question = resolved.questions.get(payload.question_id)
  const subject = question ? questionSubject(question) : null
  const values = payload.steps.map((step) => step.value)
  const lot = subject && resolved.lots.has(subject) ? lotLinks(resolved, subject) : []
  return {
    summary: oneLine(`You answered: ${values.map(answerValueText).join(' · ')}`),
    links: [questionLink(resolved, payload.question_id), ...lot],
    details: { kind: 'answer', answer: payload, effects: answerEffects(values, subject) },
  }
}

function instructionEntry(
  resolved: Resolved,
  item: InboxOf<'instruction'>,
  idempotencyKey: string,
): Built {
  // A copy keyed by an attempt was sent again to that attempt after a Start fresh or restart.
  const relayed = idempotencyKey !== `instruction:${item.payload.instruction_id}`
  const text = item.payload.text.trim()
  let summary = text ? `Instruction: ${text}` : 'Instruction cleared'
  if (relayed) {
    summary = text ? `Instruction relayed: ${text}` : 'Instruction cleared, relayed'
  }
  return {
    summary: oneLine(summary),
    links: [],
    details: {
      kind: 'instruction',
      instruction_id: item.payload.instruction_id,
      text: item.payload.text,
      group_id: item.payload.group_id,
      saved_at: resolved.instructions.get(item.payload.instruction_id) ?? null,
      relayed,
    },
  }
}

function evidenceEntry(
  resolved: Resolved,
  item: InboxOf<'evidence'>,
  idempotencyKey: string,
): Built {
  const restored = idempotencyKey.startsWith('restored:')
  const label = evidenceLabel(resolved, item.payload.version_id)
  return {
    summary: oneLine(`${restored ? 'Photo restored' : 'New photo'}: ${label}`),
    links: [evidenceLink(resolved, item.payload.version_id, 1)],
    details: {
      kind: 'evidence',
      evidence_id: item.payload.evidence_id,
      version_id: item.payload.version_id,
      restored,
    },
  }
}

/** What a revision told the session. */
function revisionDetails(payload: InboxOf<'revision'>['payload']): SessionHistoryDetailsDto {
  return {
    kind: 'revision',
    fields: payload.fields,
    reason: payload.reason,
    revision_source: payload.source,
    change_kinds: [...new Set(payload.changes.map((change) => change.kind))],
  }
}

function outboxEntry(resolved: Resolved, item: SessionOutboxItemDto): Built {
  switch (item.kind) {
    case 'status':
      return {
        summary: oneLine(item.payload.text),
        links: [],
        details: { kind: 'status', text: item.payload.text },
      }
    case 'observation':
      return observationEntry(resolved, item)
    case 'lot':
      return lotEntry(resolved, item)
    case 'regroup':
      return regroupEntry(resolved, item)
    case 'proposal':
      return proposalEntry(resolved, item)
    case 'question':
      return questionEntry(resolved, item)
    case 'reply':
      return {
        summary: oneLine(`Replied: ${item.payload.text}`),
        links: [],
        details: {
          kind: 'reply',
          inbox_item_id: item.payload.inbox_item_id,
          text: item.payload.text,
        },
      }
    case 'photo_view':
      return photoViewEntry(resolved, item)
    case 'photo_release':
      // The history query leaves releases out; one here means that query changed.
      throw new Error('photo_release_not_in_history')
  }
}

function inboxEntry(
  resolved: Resolved,
  row: Extract<HistoryRow, { stream: 'inbox' }>,
): Built & Pick<Extract<SessionHistoryEntryDto, { who: 'operator' | 'app' }>, 'who'> {
  const { item } = row
  switch (item.kind) {
    case 'answer':
      return { who: 'operator', ...answerEntry(resolved, item) }
    case 'chat':
      return {
        who: 'operator',
        summary: oneLine(item.payload.text),
        links: [],
        details: { kind: 'chat', text: item.payload.text },
      }
    case 'instruction':
      return { who: 'operator', ...instructionEntry(resolved, item, row.idempotencyKey) }
    case 'evidence':
      return { who: 'app', ...evidenceEntry(resolved, item, row.idempotencyKey) }
    case 'revision':
      return {
        who: 'app',
        summary: oneLine(`Revision: ${item.payload.reason}`),
        links: [],
        details: revisionDetails(item.payload),
      }
  }
}

/**
 * Resolves a page's rows into entries with one query per kind, from the read's snapshot. Values
 * a record holds now are labelled current, and a retired or removed target becomes a gone link.
 */
export async function resolveHistoryEntries(
  client: PoolClient,
  context: HistoryContext,
  rows: readonly HistoryRow[],
): Promise<SessionHistoryEntryDto[]> {
  const ids = referencedIds(rows, context.capture)
  const proposals = await proposalsOfAttempts(client, context, ids.proposalAttempts)
  for (const proposal of proposals.values()) {
    for (const id of valueObservations(proposal.value)) {
      ids.observations.add(id)
    }
  }
  const resolved: Resolved = {
    context,
    lots: new Map(context.capture.lots.map((lot) => [lot.id, lot])),
    parts: new Map(context.capture.parts.map((part) => [part.id, part])),
    observations: await observationsById(client, context.batchId, ids.observations),
    evidence: await evidenceDirectory(client, context.batchId),
    proposals,
    notes: await notesById(client, context, proposals),
    webCitations: firstWebCitations(proposals),
    currentness: proposals.size
      ? await proposalCurrentnessFacts(client, context.batchId, [...proposals.keys()])
      : new Map(),
    questions: new Map(),
    instructions: await instructionsSavedAt(client, context.batchId, ids.instructions),
  }
  for (const [, fact] of resolved.currentness) {
    for (const questionId of fact.provisionalQuestionIds) {
      ids.questions.add(questionId)
    }
  }
  resolved.questions = await questionsById(client, context, ids.questions)

  const named = await namedDeliveries(
    client,
    rows.flatMap((row) =>
      row.stream === 'inbox' && row.item.kind === 'chat' ? [row.item.id] : [],
    ),
    context.viewer,
  )

  const isRead = (row: Extract<HistoryRow, { stream: 'inbox' }>) =>
    BigInt(row.item.seq) <= (context.ackedSeq.get(row.jobId) ?? 0n)

  const unread = rows.flatMap((row) =>
    row.stream === 'inbox' && !named.has(row.item.id) && !isRead(row) ? [row.item.id] : [],
  )
  const given = new Set(
    unread.length ? (await selectGivenItems(client, unread)).rows.map((row) => row.item_id) : [],
  )
  const entries: SessionHistoryEntryDto[] = []
  for (const row of rows) {
    if (row.stream === 'outbox') {
      const id = outboxEntryId(row.item)
      const entry: SessionHistoryEntryDto = {
        id,
        at: row.item.created_at,
        who: 'agent',
        attempt: row.attemptNumber,
        ...outboxEntry(resolved, row.item),
      }
      entries.push(entry)
      if (row.item.kind === 'proposal') {
        entries.push(...webReadEntries(resolved, entry, row.item))
      }
      continue
    }
    entries.push({
      id: inboxEntryId(row.item, row.jobId, context.jobs.has(row.jobId)),
      at: row.item.created_at,
      ...(named.get(row.item.id) ?? {
        read: isRead(row),
        ...(given.has(row.item.id) ? { delivered: true as const } : {}),
      }),
      ...inboxEntry(resolved, row),
    })
  }
  return entries
}
