import assert from 'node:assert/strict'
import {
  conforms,
  validationIssues,
  type BriefEntryDto,
  type ProcessingInputV7Dto,
} from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { estimateEvidenceMoved } from '#/agents/tools/estimate-evidence.ts'
import { scopeMediaInputs, BATCH_MEDIA_SCOPE } from '#/media/inputs.service.ts'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead/synthetic-lead.ts'

/**
 * A batch the synthetic Examine lead works on, answering its tools and filling its inbox as the
 * intake server does. Every argument the lead sends and every reply and notice this returns is
 * checked against `@invimport/contracts`, so the batch can only reach states the server can.
 *
 * Each behaviour names the `intake-server/src` code it follows:
 *
 * - Arguments that do not match the tool's schema are refused as `validation_failed`
 *   (`agents/tools/session-envelope.service.ts` `validated`; a proposal's in
 *   `agents/tools/handlers.service.ts` `publishedProposal`).
 * - Every reply carries the pending inbox count (`agents/tools/session-envelope.service.ts` `ok`,
 *   `withLeadSession`).
 * - `record_observation` adds an observation at the next batch revision
 *   (`capture/evidence-observations.service.ts` `recordObservation`).
 * - `propose_lot` answers `stale`, with one conflict per cited observation that is missing, on a
 *   removed photo or newer than the base revision and for a named lot that is missing or changed, and changes
 *   nothing (`proposeLot`, `conflictsFor`; the reply's shape and message from
 *   `withLeadSession`). Otherwise the call takes the next revision. An observation the operator
 *   edited is only suggested for the lot (`editedObservation`, `suggestMembership`); any other
 *   leaves the lot it was in and joins this one, bumping both lots' observation sets and changed
 *   revisions (`setActiveLot`, `bumpObservationSet`). Moving one leaves its own revision. What cited a
 *   moved observation is stale, and the lead is told of each, though it made the move
 *   (`observationRemoved`). What relied on either set is then stale with no notice (`lotRegrouped`,
 *   `lotRegroupedNotices`).
 * - `read_batch` gives one brief page with the lots, the observations, the photos and each one's note
 *   (`agents/tools/brief-read.service.ts` `readBriefPage`). A removed photo's observations and note are
 *   not listed, nor counted as members (`processing/brief/brief-removal.service.ts` `withoutRemovedMedia`).
 * - `fetch_evidence` refuses a removed photo (`agents/tools/image-tools.service.ts`), as `record_observation`
 *   does (`withLeadSession`, `requirePresentVersion`).
 * - `propose` refuses as `stale` a proposal relying on an observation at another revision, a set at
 *   another version or a replaced note, then one relying on a removed photo's evidence
 *   (`agents/tools/handlers.service.ts` `requireCurrentReliance`, `refuseRemovedSources`). A count is
 *   `stale` too when what it could rest on differs from the last `read_batch`
 *   (`agents/tools/brief-read.service.ts` `requireEstimateEvidenceRead`, whose own comparison runs here).
 * - Review saving a photo's note gives it a new id, makes nothing stale and tells the lead nothing
 *   (`media/edit.service.ts`, `evidence_note`).
 * - Review correcting an observation's region marks it operator-edited at the next revision
 *   (`applyOneObservationEdit`). The lead is told, in a `revision/2` item naming the region
 *   before and after and the proposals made stale (`processing/currentness.service.ts`
 *   `observationCorrected`, `notifyRevision`).
 * - A facts record carrying a quantity sets its lot's estimate and basis at the next revision,
 *   unless they are unchanged (`agents/tools/handlers.service.ts` `leadEstimate`; `capture/evidence-observations.service.ts`
 *   `recordLotEstimate`). It makes the lot's earlier facts record stale, with no notice
 *   (`processing/stable-identity.service.ts` `supersedeEarlierFacts`). An identity does the same to the
 *   lot's earlier ones (`retireEarlierIdentities`).
 * - Review removing a photo, or undoing that, advances the media revision and leaves the Capture
 *   revision the lead reads (`media/edit.service.ts`, `media/batches.service.ts` `advanceMediaRevision`). It
 *   tells the lead with the evidence removed and the proposals made stale, naming the Capture
 *   revision as the brief's (`processing/currentness.service.ts` `evidenceRemoved`, `notifyRevision`).
 *   Undo tells the lead of the restored evidence (`evidenceRestored`).
 * - A photo ready after the lead's input was sealed reaches it as an `evidence` notice
 *   (`processing/examine-trigger.service.ts` `triggerExamine`).
 * - A turn reads its pending inbox and acknowledges it once the turn completes
 *   (`agents/session/synthetic-turn.ts` `syntheticTurn`).
 */

export type Reply = Record<string, unknown>
export type Call = (name: string, args: Record<string, unknown>) => Promise<Reply>

/** Pinned ids, so lots form and observations sort in the same order on every run. */
export const pinnedId = (prefix: string, n: number) =>
  `${prefix.padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`

export const BATCH_ID = pinnedId('ba', 1)
const ACTOR_ID = pinnedId('ac', 1)
const ATTEMPT_ID = pinnedId('ad', 1)
const CREATED_AT = '2026-12-04T00:00:00.000Z'

export interface Photo {
  name: string
  evidenceId: string
  versionId: string
  noteId: string
  /** Empty for a photo the operator left unannotated. */
  note: string
  /** What an unannotated photo's label says. */
  label?: string
}

export const photo = (n: number, note: string): Photo => ({
  name: `photo${n}`,
  evidenceId: pinnedId('e', n),
  versionId: pinnedId('f', n),
  noteId: pinnedId('a', n),
  note,
})

/** A photo with no note, whose items the lead reads from its label. */
export const labelled = (n: number, label: string): Photo => ({ ...photo(n, ''), label })

/** One more character than a marking may hold (`EvidenceReadings`), so recording it is refused. */
export const OVERLONG_MARKING = `Bad part ${'x'.repeat(256)}`

/**
 * The reference batch: two photos of one marking with a printed count, and an item on the first
 * photo whose marking is too long to record.
 */
export const REFERENCE = [
  photo(1, `LED 0603 red ×5; ${OVERLONG_MARKING}`),
  photo(2, 'LED 0603 red ×5'),
]

export function leadInput(photos: readonly Photo[]): ProcessingInputV7Dto {
  const media = scopeMediaInputs(
    {
      batch_id: BATCH_ID,
      revision: '1',
      groups: [],
      derivations: [],
      attachments: [],
      evidence: photos.map((each, index) => ({
        id: each.evidenceId,
        label: `Photo ${index + 1}`,
        group_id: null,
        linked_subject_ids: [],
        note: each.note
          ? {
              id: each.noteId,
              version: '1',
              text: each.note,
              actor_id: ACTOR_ID,
              created_at: CREATED_AT,
            }
          : null,
        versions: [
          {
            id: each.versionId,
            evidence_id: each.evidenceId,
            kind: 'original',
            digest: 'a'.repeat(64),
            byte_size: '10',
            media_type: 'image/png',
            state: 'ready',
            decoder_build: 'test',
            recipe: null,
            pages: [],
          },
        ],
      })),
    } as unknown as Parameters<typeof scopeMediaInputs>[0],
    BATCH_MEDIA_SCOPE,
  )
  return {
    schema_version: 'bench-intake-input/7',
    capture_revision: '1',
    media: { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
  } as unknown as ProcessingInputV7Dto
}

interface Row {
  id: string
  photo: Photo
  page: number
  region: Record<string, unknown>
  readings: { markings: string[] } & Record<string, unknown>
  visibleCount: number | null
  revision: number
  operatorEdited: boolean
}

interface Lot {
  id: string
  name: string
  label: string
  version: number
  changedRevision: number
  members: string[]
  suggested: string[]
  estimate: string | null
  basis: string | null
}

interface Proposal {
  id: string
  kind: 'identity' | 'estimate'
  schema: string
  /** The lot's name, as transcripts show it, and its id. */
  lot: string
  subject: string
  value?: string
  cites: string
  /** What it says it relies on (`relies_on.fields`). */
  fields: string[]
  observations: string[]
  notes: string[]
  sets: string[]
  stale: boolean
}

export interface InboxItem {
  id: string
  seq: string
  created_at: string
  kind: string
  payload: Record<string, unknown>
}

const ARGS: Record<string, SchemaName> = {
  read_batch: 'SessionReadBriefBatchArgs',
  fetch_evidence: 'SessionFetchEvidenceArgs',
  record_observation: 'RecordObservationArgs',
  propose_lot: 'ProposeLotArgs',
  propose: 'SessionStageProposeArgs',
}

type SchemaName = Parameters<typeof conforms>[0]

function assertConforms(name: SchemaName, value: unknown, what: string) {
  assert.ok(
    conforms(name, value),
    `${what} does not match ${name}: ${JSON.stringify(validationIssues(name, value))}`,
  )
}

export interface BatchOptions {
  /** Review corrects the first observation the lead's first `propose_lot` cites, just before it. */
  reviewCorrectsBeforeFirstLot?: boolean
}

type When = (name: string, args: Record<string, unknown>) => boolean

const proposes =
  (schema: string): When =>
  (name, args) =>
    name === 'propose' && (args.proposal as { schema_version: string }).schema_version === schema

/** A fetch of one photo. */
export const fetches =
  (at: Photo): When =>
  (name, args) =>
    name === 'fetch_evidence' && args.version_id === at.versionId
export const readsBatch: When = (name) => name === 'read_batch'
export const proposesLot: When = (name) => name === 'propose_lot'
export const proposesIdentity = proposes('examine-identity/2')
export const proposesFacts = proposes('examine-facts/1')

export function leadBatch(sealed: readonly Photo[], options: BatchOptions = {}) {
  /** The photos sealed with the lead's input, then each one delivered since. */
  const photos = [...sealed]
  /** The Capture revision, which `read_batch` reports and the lead's writes advance. */
  let revision = 1
  /** The media revision, which Review's removal and Undo advance. */
  let mediaRevision = 1
  let ids = 0
  let seq = 0
  let acknowledged = 0
  let correctBeforeLot = options.reviewCorrectsBeforeFirstLot ?? false
  /** Calls the server fails, as on a transient error. */
  let failing: { when: When; error: string } | undefined
  /** Each photo's current note, by evidence id, and the photo each note was ever on. */
  const notes = new Map<string, { id: string; text: string }>()
  const noteEvidence = new Map<string, string>()
  const removed = new Set<string>()
  const rows: Row[] = []
  const lots: Lot[] = []
  const proposals: Proposal[] = []
  /** Each accepted proposal as the lead sent it. */
  const accepted: Record<string, unknown>[] = []
  const inbox: InboxItem[] = []
  const writes: string[] = []
  /** Each `propose_lot` call's base revision and whether it was stale. */
  const lotCalls: { base: number; stale: boolean }[] = []

  const nextId = (prefix = 'd') => {
    ids += 1
    return pinnedId(prefix, ids)
  }

  const saveNote = (evidenceId: string, id: string, text: string) => {
    notes.set(evidenceId, { id, text })
    noteEvidence.set(id, evidenceId)
  }
  for (const each of sealed) {
    saveNote(each.evidenceId, each.noteId, each.note)
  }

  const nextRevision = () => {
    revision += 1
    return revision
  }

  /** The entries the last `read_batch` gave. */
  let lastRead: BriefEntryDto[] = []

  const live = (row: Row) => !removed.has(row.photo.evidenceId)
  const rowOf = (id: string) => rows.find((row) => row.id === id)
  const lotHolding = (id: string) => lots.find((lot) => lot.members.includes(id))
  const photoOf = (versionId: unknown) => photos.find((each) => each.versionId === versionId)
  const liveMembers = (lot: Lot) => lot.members.filter((id) => live(rowOf(id)!))
  const pending = () => inbox.filter((item) => Number(item.seq) > acknowledged).length

  const ok = (extra: Reply = {}): Reply => ({ ok: true, pending_inbox: pending(), ...extra })
  const refused = (error: string, message: string, extra: Reply = {}): Reply => ({
    ok: false,
    error,
    message,
    pending_inbox: pending(),
    ...extra,
  })

  const notify = (kind: string, payload: Record<string, unknown>) => {
    seq += 1
    const item = { id: nextId('c'), seq: String(seq), created_at: CREATED_AT, kind, payload }
    assertConforms('SessionInboxItem', item, `the ${kind} notice`)
    inbox.push(item)
  }

  const observationOf = (row: Row) => ({
    id: row.id,
    evidence_version_id: row.photo.versionId,
    page: row.page,
    region: row.region,
    readings: row.readings,
    visible_count: row.visibleCount,
    status: 'active',
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: pinnedId('5e', 1),
    operator_edited: row.operatorEdited,
    revision: String(row.revision),
    lot_id: lotHolding(row.id)?.id ?? null,
    suggested_lot_ids: lots.filter((lot) => lot.suggested.includes(row.id)).map((lot) => lot.id),
  })

  const lotFields = (lot: Lot) => ({
    label: lot.label,
    origin: 'agent',
    operator_edited: false,
    reexamine: false,
    retired: false,
    part_subject_id: null,
    estimated_quantity: lot.estimate,
    observation_ids: liveMembers(lot),
    suggested_observation_ids: lot.suggested.filter((id) => live(rowOf(id)!)),
  })

  const briefEntries = () => {
    const present = photos.filter((each) => !removed.has(each.evidenceId))
    return [
      ...present.map((each) => ({
        kind: 'evidence',
        evidence_id: each.evidenceId,
        version_id: each.versionId,
        sha256: 'a'.repeat(64),
        media_type: 'image/png',
        label: each.name,
        regions: rows
          .filter((row) => row.photo === each)
          .map((row) => ({
            observation_id: row.id,
            page: row.page,
            region: row.region,
            lot_id: lotHolding(row.id)?.id ?? null,
          })),
      })),
      ...present.flatMap((each) => {
        const note = notes.get(each.evidenceId)!
        return note.text
          ? [
              {
                kind: 'note',
                source: 'human',
                note_id: note.id,
                subject_id: null,
                evidence_id: each.evidenceId,
                group_id: null,
                text: note.text,
                text_sha256: sha256Hex(note.text),
                actor_id: ACTOR_ID,
                created_at: CREATED_AT,
              },
            ]
          : []
      }),
      ...rows.filter(live).map((row) => ({ kind: 'observation', observation: observationOf(row) })),
      ...lots.map((lot) => ({
        kind: 'lot',
        lot_id: lot.id,
        ...lotFields(lot),
        excluded: null,
        reexamine_reasons: [],
        reexamine_reasons_omitted: 0,
        quantity_basis: lot.basis,
        observation_set_version: lot.version ? String(lot.version) : null,
      })),
    ]
  }

  const readBrief = (): Reply => {
    const entries = briefEntries()
    lastRead = entries as BriefEntryDto[]
    const count = (kind: string) => entries.filter((entry) => entry.kind === kind).length
    const brief = {
      view: 'current',
      stage: 'examine',
      lot_id: null,
      revision: String(revision),
      sha256: sha256Hex(JSON.stringify(entries)),
      sections: [
        { name: 'human', count: count('note') },
        { name: 'evidence', count: count('evidence') },
        { name: 'observations', count: count('observation') },
        { name: 'lots', count: count('lot') },
      ],
      page: 1,
      page_count: 1,
      entries,
      next_page_token: null,
      newer: null,
    }
    assertConforms('SessionBriefPage', brief, 'the brief page')
    return ok({ revision: String(revision), brief })
  }

  const recordObservation = (args: Record<string, unknown>): Reply => {
    const at = photoOf(args.evidence_version_id)
    if (!at) {
      return refused('source_not_delivered', 'That evidence was not delivered to this session.')
    }
    if (removed.has(at.evidenceId)) {
      return refused('media_evidence_removed', 'That evidence was deleted by the operator.')
    }
    const readings = args.readings as Row['readings']
    const row: Row = {
      id: nextId(),
      photo: at,
      page: (args.page as number | undefined) ?? 1,
      region: args.region as Row['region'],
      readings,
      visibleCount: (args.visible_count as number | undefined) ?? null,
      revision: nextRevision(),
      operatorEdited: false,
    }
    rows.push(row)
    writes.push(`record ${at.name}#${readings.markings[0]}`)
    return ok({ revision: String(row.revision), id: row.id, suggested: false })
  }

  const conflictsFor = (base: number, cited: string[], lotId: unknown) => {
    const conflicts: Reply[] = []
    for (const id of cited) {
      const row = rowOf(id)
      if (!row) {
        conflicts.push({ kind: 'observation', id, reason: 'missing', revision: null })
      } else if (!live(row)) {
        const at = String(row.revision)
        conflicts.push({ kind: 'observation', id, reason: 'missing', revision: at })
      } else if (row.revision > base) {
        conflicts.push({
          kind: 'observation',
          id,
          reason: row.operatorEdited ? 'operator_edited' : 'changed',
          revision: String(row.revision),
          lot_id: lotHolding(id)?.id ?? null,
          operator_edited: row.operatorEdited,
        })
      }
    }
    if (typeof lotId === 'string') {
      const lot = lots.find((each) => each.id === lotId)
      if (!lot) {
        conflicts.push({ kind: 'lot', id: lotId, reason: 'missing', revision: null })
      } else if (lot.changedRevision > base) {
        conflicts.push({
          kind: 'lot',
          id: lotId,
          reason: 'changed',
          revision: String(lot.changedRevision),
          operator_edited: false,
        })
      }
    }
    return conflicts
  }

  const proposeLot = (args: Record<string, unknown>): Reply => {
    const cited = args.observation_ids as string[]
    if (correctBeforeLot) {
      correctBeforeLot = false
      correct(cited[0])
    }
    const base = Number(args.base_revision)
    const conflicts = conflictsFor(base, cited, args.lot_id)
    lotCalls.push({ base, stale: conflicts.length > 0 })
    if (conflicts.length) {
      writes.push('stale lot')
      return refused('stale', 'Rows changed after base_revision; re-read and re-plan.', {
        revision: String(revision),
        conflicts,
      })
    }
    const next = nextRevision()
    let lot = lots.find((each) => each.id === args.lot_id)
    if (!lot) {
      lot = {
        id: nextId(),
        name: `L${lots.length + 1}`,
        label: String(args.label),
        version: 0,
        changedRevision: next,
        members: [],
        suggested: [],
        estimate: null,
        basis: null,
      }
      lots.push(lot)
    }
    const target = lot
    let suggested = false
    const joined: string[] = []
    for (const id of cited.filter((each) => !target.members.includes(each))) {
      if (rowOf(id)!.operatorEdited) {
        suggested = true
        if (!target.suggested.includes(id)) {
          target.suggested.push(id)
        }
        continue
      }
      const from = lotHolding(id)
      if (from) {
        from.members = from.members.filter((member) => member !== id)
        from.version += 1
        from.changedRevision = next
        leftLot(id, from, target)
      }
      target.members.push(id)
      target.version += 1
      target.changedRevision = next
      joined.push(id)
      staleChanges(relying([], [], [target.id]), 'lot_regrouped')
    }
    const suggestion = suggested ? ' (suggested)' : ''
    writes.push(`lot ${target.name} +${joined.length}${suggestion}`)
    return ok({ revision: String(next), id: target.id, suggested })
  }

  /** The sources a proposal relies on or cites, anywhere in it. */
  const sourcesOf = (proposal: unknown) => {
    const found = { observations: [] as Reply[], notes: [] as string[], sets: [] as Reply[] }
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        value.forEach(visit)
      } else if (value && typeof value === 'object') {
        const source = value as Reply
        if (source.kind === 'evidence_observation') {
          found.observations.push(source)
        } else if (source.kind === 'observation_set') {
          found.sets.push(source)
        } else if (source.kind === 'note') {
          found.notes.push(String(source.note_id))
        } else if (typeof source.observation_id === 'string' && 'text' in source) {
          found.observations.push({ evidence_observation_id: source.observation_id })
        }
        Object.values(source).forEach(visit)
      }
    }
    visit(proposal)
    return found
  }

  const propose = (args: Record<string, unknown>): Reply => {
    const proposal = args.proposal as {
      schema_version: string
      subject_id: string
      quantity?: { value: string }
    } & Record<string, unknown>
    const sources = sourcesOf(proposal)
    const observationIds = [
      ...new Set(sources.observations.map((each) => String(each.evidence_observation_id))),
    ]
    const observationsCurrent = sources.observations.every((source) => {
      const row = rowOf(String(source.evidence_observation_id))
      return (
        source.revision === undefined ||
        (row !== undefined && String(row.revision) === String(source.revision))
      )
    })
    // TODO(#1393): the server also refuses facts, or an identity saying what the item is, that
    // cite no set of their lot (`requireOwnObservationSet`, agents/tools/handlers.service.ts).
    const setsCurrent = sources.sets.every((source) => {
      const lot = lots.find((each) => each.id === source.lot_id)
      return lot !== undefined && String(lot.version) === String(source.version)
    })
    const notesCurrent = sources.notes.every(
      (id) => notes.get(noteEvidence.get(id) ?? '')?.id === id,
    )
    if (!observationsCurrent || !setsCurrent || !notesCurrent) {
      writes.push('refused stale proposal')
      return refused(
        'stale',
        observationsCurrent && setsCurrent
          ? 'A relied-on note was replaced; read your brief again and cite the current note.'
          : 'A relied-on observation is not active at the revision cited; read your brief again and cite its current revision.',
      )
    }
    if (
      observationIds.some((id) => !live(rowOf(id)!)) ||
      sources.notes.some((id) => removed.has(noteEvidence.get(id)!))
    ) {
      writes.push('refused removed proposal')
      return refused(
        'media_evidence_removed',
        'A cited source was deleted by the operator; cite current evidence.',
      )
    }
    const identity = proposal.schema_version === 'examine-identity/2'
    const lot = lots.find((each) => each.id === proposal.subject_id)
    const listed = briefEntries() as BriefEntryDto[]
    if (!identity && lot && estimateEvidenceMoved(lastRead, listed, lot.id)) {
      writes.push('refused unread count')
      return refused(
        'stale',
        'The lot’s photos, notes, answers or observations changed since you last read your brief; read your brief again and count the lot from it.',
      )
    }
    const name = lot?.name ?? 'unknown lot'
    const value = proposal.quantity?.value
    const set = sources.sets[0]
    const read = observationIds
      .map((id) => {
        const row = rowOf(id)
        const at = sources.observations.find((each) => each.evidence_observation_id === id)
        return `${row?.photo.name ?? 'unknown'}${at?.revision ? `@${String(at.revision)}` : ''}`
      })
      .sort()
    const cites = `set ${set ? String(set.version) : '-'} [${[...new Set(read)].join(' ')}]`
    const id = nextId('b')
    for (const earlier of proposals) {
      if (earlier.schema === proposal.schema_version && earlier.subject === proposal.subject_id) {
        earlier.stale = true
      }
    }
    accepted.push(proposal)
    proposals.push({
      id,
      kind: identity ? 'identity' : 'estimate',
      schema: proposal.schema_version,
      lot: name,
      subject: proposal.subject_id,
      value,
      cites,
      fields: (proposal.relies_on as { fields: string[] }).fields,
      observations: observationIds,
      notes: sources.notes,
      sets: sources.sets.map((each) => String(each.lot_id)),
      stale: false,
    })
    const quantity = proposal.quantity as { value: string; basis: string } | undefined
    if (
      !identity &&
      quantity &&
      lot &&
      (lot.estimate !== quantity.value || lot.basis !== quantity.basis)
    ) {
      lot.estimate = quantity.value
      lot.basis = quantity.basis
      lot.changedRevision = nextRevision()
    }
    writes.push(identity ? `identity ${name}` : `estimate ${name} ${value}`)
    return ok({ id })
  }

  const fetchEvidence = (args: Record<string, unknown>): Reply => {
    const at = photos.find(
      (each) => each.evidenceId === args.evidence_id || each.versionId === args.version_id,
    )
    if (!at) {
      return refused('source_not_delivered', 'That evidence was not delivered to this session.')
    }
    if (removed.has(at.evidenceId)) {
      return refused('media_evidence_removed', 'That evidence was deleted by the operator.')
    }
    const note = notes.get(at.evidenceId)!.text
    return ok({
      pages: [{ page: 1, width: 100, height: 100 }],
      evidence_label: `${at.name}: ${note || (at.label ?? '')}`.slice(0, 256),
      ...(note ? { evidence_note: note } : {}),
    })
  }

  const answer = (name: string, args: Record<string, unknown>): Reply => {
    const schema = ARGS[name]
    assert.ok(schema, `unexpected tool ${name}`)
    if (!conforms(schema, args)) {
      writes.push(`refused ${name}`)
      return refused('validation_failed', `Arguments do not match ${schema}.`)
    }
    if (failing?.when(name, args)) {
      return refused(failing.error, 'The tool failed; retry later.')
    }
    switch (name) {
      case 'read_batch':
        return readBrief()
      case 'fetch_evidence':
        return fetchEvidence(args)
      case 'record_observation':
        return recordObservation(args)
      case 'propose_lot':
        return proposeLot(args)
      default:
        return propose(args)
    }
  }

  /** Review's action due just before a call that `when` matches, once. */
  let reviewing: { when: When; act: () => void } | undefined

  const call: Call = (name, args) => {
    if (reviewing?.when(name, args)) {
      const { act } = reviewing
      reviewing = undefined
      act()
    }
    const reply = answer(name, args)
    assertConforms('SessionToolResult', reply, `the ${name} reply`)
    return Promise.resolve(reply)
  }

  /** Proposals not yet stale that rely on any of `observationIds`, `noteIds` or `lotIds`. */
  const relying = (observationIds: string[], noteIds: string[], lotIds: string[]) =>
    proposals.filter(
      (proposal) =>
        !proposal.stale &&
        (proposal.observations.some((id) => observationIds.includes(id)) ||
          proposal.notes.some((id) => noteIds.includes(id)) ||
          proposal.sets.some((id) => lotIds.includes(id))),
    )

  const staleChanges = (stale: Proposal[], reason: string) =>
    stale
      .map((proposal) => {
        proposal.stale = true
        return {
          kind: 'proposal',
          proposal_id: proposal.id,
          proposal_kind: proposal.schema,
          state: 'stale',
          reason,
        }
      })
      .sort((a, b) => a.proposal_id.localeCompare(b.proposal_id))

  const tellLead = (
    fields: string[],
    reason: string,
    changes: Reply[],
    source: Reply = { kind: 'operator', actor_id: ACTOR_ID },
  ) => {
    notify('revision', {
      schema_version: 'bench-intake-revision/2',
      fields,
      reason,
      changes,
      source,
      brief_revision: String(revision),
    })
  }

  /** The lead moved an observation out of a lot, at the revision its call took. */
  const leftLot = (observationId: string, from: Lot, to: Lot) => {
    for (const proposal of relying([observationId], [], [])) {
      tellLead(
        proposal.fields,
        'An observation a proposal cited left the lot; revise the proposal.',
        [
          { kind: 'observation', observation_id: observationId, lot_from: from.id, lot_to: to.id },
          ...staleChanges([proposal], 'evidence_removed'),
        ],
        { kind: 'session', stage: 'examine', attempt_id: ATTEMPT_ID },
      )
    }
    staleChanges(relying([], [], [from.id]), 'lot_regrouped')
  }

  /** Review corrects the observation's region: it is the operator's from now on. */
  const correct = (observationId: string) => {
    const row = rowOf(observationId)!
    const before = row.region
    const after = {
      kind: 'pixels',
      x: 1,
      y: 1,
      width: 10,
      height: 10,
      source_width: 100,
      source_height: 100,
    }
    row.region = after
    row.operatorEdited = true
    row.revision = nextRevision()
    writes.push(`review corrects ${row.photo.name}#${row.readings.markings[0]}`)
    const stale = relying([observationId], [], [])
    tellLead(
      ['markings', 'identity'],
      'The operator corrected an observation’s reading; look at its lot again.',
      [
        { kind: 'region', observation_id: observationId, region_from: before, region_to: after },
        ...staleChanges(stale, 'operator_correction'),
      ],
    )
  }

  const removeEvidence = (evidenceId: string) => {
    removed.add(evidenceId)
    mediaRevision += 1
    const gone = rows.filter((row) => row.photo.evidenceId === evidenceId).map((row) => row.id)
    const noteIds = [...noteEvidence].filter(([, on]) => on === evidenceId).map(([id]) => id)
    const lotIds = lots
      .filter((lot) => lot.members.some((id) => gone.includes(id)))
      .map((lot) => lot.id)
    writes.push(`review removes ${photos.find((each) => each.evidenceId === evidenceId)!.name}`)
    tellLead(
      ['identity'],
      'The operator deleted evidence from this batch; observations on it no longer count. Revise the lots that relied on them.',
      [
        { kind: 'evidence', evidence_id: evidenceId, removed: true },
        ...staleChanges(relying(gone, noteIds, lotIds), 'evidence_removed'),
      ],
    )
  }

  const sendEvidence = (at: Photo) => {
    notify('evidence', { evidence_id: at.evidenceId, version_id: at.versionId })
  }

  /** A photo the lead's input did not seal becomes ready. */
  const deliver = (at: Photo) => {
    photos.push(at)
    saveNote(at.evidenceId, at.noteId, at.note)
    sendEvidence(at)
  }

  const restoreEvidence = (evidenceId: string) => {
    removed.delete(evidenceId)
    mediaRevision += 1
    const at = photos.find((each) => each.evidenceId === evidenceId)!
    writes.push(`review restores ${at.name}`)
    sendEvidence(at)
  }

  const observationOn = (at: Photo) => rows.find((row) => row.photo === at)!.id

  const summary = () => ({
    observations: rows.map((row) => `${row.photo.name}#${row.readings.markings[0]}`),
    lots: lots.map((lot) => {
      const members = lot.members.map((id) => rowOf(id)!.photo.name)
      const suggested = lot.suggested.map((id) => rowOf(id)!.photo.name)
      return `${lot.name}: [${members.join(' ')}]${suggested.length ? ` suggested [${suggested.join(' ')}]` : ''} at set ${lot.version}`
    }),
    proposals: proposals.map(
      (each) =>
        `${each.kind} ${each.lot}${each.value ? ` ${each.value}` : ''} ${each.cites}${each.stale ? ' stale' : ''}`,
    ),
  })

  return {
    call,
    writes,
    accepted,
    lotCalls,
    summary,
    /** The inbox items a turn would read now: at most 20, as `read_inbox` returns. */
    pendingInbox: () => inbox.filter((item) => Number(item.seq) > acknowledged).slice(0, 20),
    acknowledge: (upTo: string) => {
      acknowledged = Math.max(acknowledged, Number(upTo))
    },
    deliver,
    removeEvidence,
    restoreEvidence,
    /** Review corrects the region of the first reading on a photo, which makes it the operator's. */
    correct: (at: Photo) => correct(observationOn(at)),
    /** Review saves a photo's note. */
    editNote: (at: Photo, text: string) => {
      writes.push(`review edits the note of ${at.name}`)
      saveNote(at.evidenceId, nextId('ae'), text)
    },
    /** Each identity and estimate accepted, in order, as `writes` shows them. */
    published: () => writes.filter((write) => /^(identity|estimate) /.test(write)),
    /** The count of each estimate accepted, in order. */
    estimates: () => proposals.flatMap((each) => (each.kind === 'estimate' ? [each.value] : [])),
    /** Fails every call `when` matches until it is called again with none. */
    failWhile: (when: When | undefined, error = 'tool_failed') => {
      failing = when && { when, error }
    },
    /** Review acts once, just before the next call `when` matches reaches the server. */
    reviewBefore: (when: When, act: () => void) => {
      reviewing = { when, act }
    },
  }
}

export type LeadBatch = ReturnType<typeof leadBatch>

/** One lead turn as the runtime runs it: read the pending inbox, turn, then acknowledge it. */
export async function leadTurn<Inbox>(
  batch: LeadBatch,
  input: ProcessingInputV7Dto,
  cwd: string,
  turn: (call: Call, input: ProcessingInputV7Dto, cwd: string, inbox: Inbox) => Promise<unknown>,
  call: Call = batch.call,
) {
  const items = batch.pendingInbox()
  await turn(call, input, cwd, items as unknown as Inbox)
  const last = items.at(-1)
  if (last) {
    batch.acknowledge(last.seq)
  }
}

/** A lead working on a batch sealed with `sealed`; `turn` runs its next turn. */
export function leadOn(sealed: readonly Photo[], cwd: string) {
  const batch = leadBatch(sealed)
  const input = leadInput(sealed)
  return { batch, turn: () => leadTurn(batch, input, cwd, syntheticLeadTurn) }
}
