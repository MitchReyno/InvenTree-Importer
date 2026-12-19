import { readFile, rename, writeFile } from 'node:fs/promises'

/**
 * The synthetic lead's persisted state (`synthetic-lead.json`) and its one transition function.
 * A field this module does not read is written back as it was read.
 */

/** An item read on a photo; a `×N` suffix the quantity contract takes is its printed count. */
export interface LeadItem {
  marking: string
  quantity?: string
}

/** An observation as the lead recorded it. */
export interface RecordedObservation {
  id: string
  /** The marking as it was read. */
  marking: string
  /** The normalised marking that groups observations into one lot. */
  key: string
  quantity?: string
  /** The batch revision it was recorded at. */
  revision: string
  evidenceId: string
  /** The note text its item was read from; a reading under a note edited since is not cited. */
  readFrom?: string
  /** Whether that text was the photo's note rather than its label; unset in older checkpoints. */
  fromNote?: boolean
}

/**
 * Where an observation stands: `recorded`, not yet in a lot; `placed` in a lot whose identity has
 * not cited it; `unformed`, its lot refused outright, so it joins none; `settled`, cited by its
 * lot's identity or left for the operator, still in its lot.
 */
export type ObservationStatus =
  | { kind: 'recorded' }
  | { kind: 'placed'; lotId: string }
  | { kind: 'unformed' }
  | { kind: 'settled'; lotId: string }

export interface LeadObservation extends RecordedObservation {
  status: ObservationStatus
  /** A read showed the operator edited it. An edit is permanent, so this never clears. */
  operatorEdited: boolean
}

export interface LeadState {
  /** The batch revision the session last saw. */
  revision: string
  /** Lots by normalised marking, so later evidence of the same item extends its lot. */
  lots: Record<string, string>
  /**
   * Each item read, by photo version and position (`version#index`); `null` where recording it
   * was refused outright. An entry is never removed, so a retried turn never records it twice.
   */
  observations: Record<string, LeadObservation | null>
  /** Photo versions examined in full: every item recorded and placed, or the photo unreadable. */
  examined: string[]
  /** Lots whose identity is still to publish. */
  pending: string[]
  /**
   * The identity last stated for each lot, one key per lot, as `lot@set version@cited ids@note
   * sources`; an earlier release's key has the set version only. Kept after the lot settles.
   */
  identityPublished: string[]
  /** Each photo version's items as first read, so a note edited meanwhile cannot shift them. */
  items: Record<string, LeadItem[]>
  /** The text each photo version's items were read from. */
  itemTexts: Record<string, string>
  /** Whether each photo version's items were read from its note rather than its label. */
  itemFromNote: Record<string, boolean>
  /**
   * The lot's current estimate, until a removal makes it stale: the reading whose count it uses
   * and what it relies on, keyed as `identityPublished` is. A `/7` facts record also keeps its
   * proposal, so a stale notice naming it withdraws the estimate.
   */
  estimateSent: Record<string, { from: string; key: string; proposalId?: string }>
  /** The readings each lot's stated identity was selected from, so the selection can be kept. */
  selectedFrom: Record<string, string>
  /** The lot each of the lead's proposals is for, so a stale notice can name the lot. */
  proposalLots: Record<string, string>
  /** Fields this release does not read, kept as they were written. */
  other: Record<string, unknown>
}

/** A change to the lead's state. Each is saved at once or with the next save (`savedAtOnce`). */
export type LeadEvent =
  | { kind: 'revisionSeen'; revision: string }
  | { kind: 'itemsRead'; versionId: string; items: LeadItem[]; text: string; fromNote: boolean }
  | { kind: 'observationRefused'; at: string }
  | { kind: 'observationRecorded'; at: string; observation: RecordedObservation }
  | { kind: 'operatorEditSeen'; ats: string[] }
  | { kind: 'groupPlaced'; key: string; lotId: string; ats: string[] }
  | { kind: 'groupUnformed'; ats: string[] }
  /** A fresh read shows the marking's cached lot gone or retired. */
  | { kind: 'lotForgotten'; key: string }
  | { kind: 'photosExamined'; versionIds: string[] }
  | { kind: 'lotRequeued'; lotId: string }
  /** A notice marked the lot's identity proposal stale: its identity is forgotten and requeued. */
  | { kind: 'proposalStale'; lotId: string }
  /** The turn's notices are applied; saved even when they changed nothing. */
  | { kind: 'noticesApplied' }
  /** `hidden` readings, on a removed photo, stay new for Undo; `held` keeps the lot pending. */
  | { kind: 'lotSettled'; lotId: string; hidden: string[]; held: boolean }
  /** The lot has gone, is retired or can never take an identity. */
  | { kind: 'lotDropped'; lotId: string }
  | { kind: 'identityForgotten'; lotId: string }
  | { kind: 'estimateWithdrawn'; lotId: string }
  | { kind: 'proposalOwned'; lotId: string; proposalId?: string }
  /** `/6`: the lot's identity is stated; its estimate may follow. */
  | { kind: 'identityStated'; lotId: string; key: string; selectedFrom: string }
  /** `/7`: a successful identity proposal, which also settles the lot; `held` keeps it pending
   * until its facts record is sent. */
  | {
      kind: 'identityPublished'
      lotId: string
      proposalId?: string
      key: string
      selectedFrom: string
      hidden: string[]
      held: boolean
    }
  | { kind: 'estimateSent'; lotId: string; from: string; key: string; proposalId?: string }

/**
 * Whether an event is written as soon as it is applied. The rest are written by the next save,
 * as today: an estimate is followed by its lot settling, ownership by the identity it is for.
 */
export function savedAtOnce(kind: LeadEvent['kind']): boolean {
  switch (kind) {
    case 'revisionSeen':
    case 'lotForgotten':
    case 'lotRequeued':
    case 'proposalStale':
    case 'proposalOwned':
    case 'estimateSent':
      return false
    case 'itemsRead':
    case 'observationRefused':
    case 'observationRecorded':
    case 'operatorEditSeen':
    case 'groupPlaced':
    case 'groupUnformed':
    case 'photosExamined':
    case 'noticesApplied':
    case 'lotSettled':
    case 'lotDropped':
    case 'identityForgotten':
    case 'estimateWithdrawn':
    case 'identityStated':
    case 'identityPublished':
      return true
  }
}

/** The lot an observation is in, placed or settled. */
export function lotOf(observation: { status: ObservationStatus }): string | undefined {
  const { status } = observation
  return status.kind === 'placed' || status.kind === 'settled' ? status.lotId : undefined
}

function requeue(state: LeadState, lotId: string) {
  if (!state.pending.includes(lotId)) {
    state.pending.push(lotId)
  }
}

function forgetStated(state: LeadState, lotId: string) {
  state.identityPublished = state.identityPublished.filter((key) => !key.startsWith(`${lotId}@`))
}

/** Only the lot's current identity is mapped, so a notice about one it replaced changes nothing. */
function ownIdentity(state: LeadState, lotId: string, proposalId: string | undefined) {
  for (const [id, lot] of Object.entries(state.proposalLots)) {
    if (lot === lotId) {
      delete state.proposalLots[id]
    }
  }
  if (proposalId) {
    state.proposalLots[proposalId] = lotId
  }
}

/** The lot's placed readings settle, except `hidden` ones; the lot leaves pending unless held. */
function settle(state: LeadState, lotId: string, hidden: readonly string[], held: boolean) {
  for (const [at, observation] of Object.entries(state.observations)) {
    const placedHere = observation?.status.kind === 'placed' && observation.status.lotId === lotId
    if (placedHere && !hidden.includes(at)) {
      observation.status = { kind: 'settled', lotId }
    }
  }
  if (!hidden.length && !held) {
    state.pending = state.pending.filter((id) => id !== lotId)
  }
}

function setStatus(state: LeadState, ats: readonly string[], status: ObservationStatus) {
  for (const at of ats) {
    const observation = state.observations[at]
    if (observation) {
      observation.status = status
    }
  }
}

/** Applies one event to `state` in place: the only place the lead's persisted state changes. */
export function applyLeadEvent(state: LeadState, event: LeadEvent): void {
  switch (event.kind) {
    case 'revisionSeen':
      state.revision = event.revision
      return
    case 'itemsRead':
      state.items[event.versionId] = event.items
      state.itemTexts[event.versionId] = event.text
      state.itemFromNote[event.versionId] = event.fromNote
      return
    case 'observationRefused':
      state.observations[event.at] = null
      return
    case 'observationRecorded':
      state.observations[event.at] = {
        ...event.observation,
        status: { kind: 'recorded' },
        operatorEdited: false,
      }
      return
    case 'operatorEditSeen':
      for (const at of event.ats) {
        const observation = state.observations[at]
        if (observation) {
          observation.operatorEdited = true
        }
      }
      return
    case 'groupPlaced':
      state.lots[event.key] = event.lotId
      setStatus(state, event.ats, { kind: 'placed', lotId: event.lotId })
      requeue(state, event.lotId)
      return
    case 'groupUnformed':
      setStatus(state, event.ats, { kind: 'unformed' })
      return
    case 'lotForgotten':
      delete state.lots[event.key]
      return
    case 'photosExamined':
      state.examined = [...event.versionIds]
      return
    case 'lotRequeued':
      requeue(state, event.lotId)
      return
    case 'proposalStale':
      forgetStated(state, event.lotId)
      requeue(state, event.lotId)
      return
    case 'noticesApplied':
      return
    case 'lotSettled':
      settle(state, event.lotId, event.hidden, event.held)
      return
    case 'lotDropped':
      forgetStated(state, event.lotId)
      ownIdentity(state, event.lotId, undefined)
      delete state.estimateSent[event.lotId]
      delete state.selectedFrom[event.lotId]
      settle(state, event.lotId, [], false)
      return
    case 'identityForgotten':
      forgetStated(state, event.lotId)
      return
    case 'estimateWithdrawn':
      delete state.estimateSent[event.lotId]
      return
    case 'proposalOwned':
      ownIdentity(state, event.lotId, event.proposalId)
      return
    case 'identityStated':
      forgetStated(state, event.lotId)
      state.identityPublished.push(event.key)
      state.selectedFrom[event.lotId] = event.selectedFrom
      return
    case 'identityPublished':
      ownIdentity(state, event.lotId, event.proposalId)
      forgetStated(state, event.lotId)
      state.identityPublished.push(event.key)
      state.selectedFrom[event.lotId] = event.selectedFrom
      settle(state, event.lotId, event.hidden, event.held)
      return
    case 'estimateSent':
      state.estimateSent[event.lotId] = {
        from: event.from,
        key: event.key,
        ...(event.proposalId ? { proposalId: event.proposalId } : {}),
      }
      return
  }
}

/** What a turn knows before reading the checkpoint: its opening revision. */
export interface LeadOpening {
  revision: string
}

type StoredObservation = RecordedObservation & {
  lotId?: string
  unformed?: boolean
  published?: boolean
  operatorEdited?: boolean
}

/**
 * The status an observation's flags give. No release sets `published` without `lotId`, or
 * `unformed` with it, so each flag combination a release writes has one status.
 */
function decodeObservation(stored: StoredObservation): LeadObservation {
  const { lotId, unformed, published, operatorEdited, ...recorded } = stored
  let status: ObservationStatus = { kind: 'recorded' }
  if (lotId) {
    status = published ? { kind: 'settled', lotId } : { kind: 'placed', lotId }
  } else if (unformed) {
    status = { kind: 'unformed' }
  }
  return { ...recorded, status, operatorEdited: operatorEdited === true }
}

function encodeObservation(observation: LeadObservation): StoredObservation {
  const { status, operatorEdited, ...recorded } = observation
  return {
    ...recorded,
    ...(status.kind === 'placed' ? { lotId: status.lotId } : {}),
    ...(status.kind === 'settled' ? { lotId: status.lotId, published: true } : {}),
    ...(status.kind === 'unformed' ? { unformed: true } : {}),
    ...(operatorEdited ? { operatorEdited: true } : {}),
  }
}

const KNOWN_FIELDS = [
  'revision',
  'lots',
  'observations',
  'examined',
  'pending',
  'identityPublished',
  'items',
  'itemTexts',
  'itemFromNote',
  'estimateSent',
  'selectedFrom',
  'proposalLots',
] as const

/** The checkpoint file as `encodeCheckpoint` writes it. */
type StoredCheckpoint = Omit<LeadState, 'observations' | 'other'> & {
  observations: Record<string, StoredObservation | null>
}

/**
 * Today's state from a checkpoint, or from none (`undefined`) for a session's first turn. A
 * checkpoint without one of today's fields is unreadable. The file is otherwise trusted as the
 * lead wrote it.
 */
export function decodeCheckpoint(
  stored: Record<string, unknown> | undefined,
  opening: LeadOpening,
): LeadState {
  if (stored === undefined) {
    return {
      revision: opening.revision,
      lots: {},
      observations: {},
      examined: [],
      pending: [],
      identityPublished: [],
      items: {},
      itemTexts: {},
      itemFromNote: {},
      estimateSent: {},
      selectedFrom: {},
      proposalLots: {},
      other: {},
    }
  }
  if (KNOWN_FIELDS.some((field) => stored[field] === undefined)) {
    throw new Error('synthetic_checkpoint_unreadable')
  }
  const { observations, ...fields } = Object.fromEntries(
    KNOWN_FIELDS.map((field) => [field, stored[field]]),
  ) as StoredCheckpoint
  const other = Object.fromEntries(
    Object.entries(stored).filter(
      ([field]) => !(KNOWN_FIELDS as readonly string[]).includes(field),
    ),
  )
  return {
    ...fields,
    observations: Object.fromEntries(
      Object.entries(observations).map(([at, observation]) => [
        at,
        observation ? decodeObservation(observation) : null,
      ]),
    ),
    other,
  }
}

/** The checkpoint file for `state`. */
export function encodeCheckpoint(state: LeadState): Record<string, unknown> {
  const { other, observations, ...fields } = state
  return {
    ...other,
    ...fields,
    observations: Object.fromEntries(
      Object.entries(observations).map(([at, observation]) => [
        at,
        observation ? encodeObservation(observation) : null,
      ]),
    ),
  }
}

type DeepReadonly<T> = T extends (infer E)[]
  ? readonly DeepReadonly<E>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T

/** The lead's state as the turn reads it; only `LeadCheckpoint.apply` changes it. */
export type LeadView = DeepReadonly<LeadState>

/** A recorded observation as the turn reads it. */
export type LeadReading = DeepReadonly<LeadObservation>

/**
 * The lead's checkpoint file and the state it holds. Each `apply` runs its events in order and,
 * when any is saved at once, writes the file once: beside and renamed over, so an interrupted
 * write never leaves a partial checkpoint.
 */
export class LeadCheckpoint {
  private constructor(
    private readonly path: string,
    private readonly current: LeadState,
  ) {}

  /** Only a missing checkpoint starts afresh; an unreadable one fails rather than replaying. */
  static async load(path: string, opening: LeadOpening): Promise<LeadCheckpoint> {
    let stored: unknown
    try {
      stored = JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
    const missing = stored === undefined
    if (!missing && (typeof stored !== 'object' || stored === null)) {
      throw new Error('synthetic_checkpoint_unreadable')
    }
    return new LeadCheckpoint(
      path,
      decodeCheckpoint(stored as Record<string, unknown> | undefined, opening),
    )
  }

  get state(): LeadView {
    return this.current
  }

  async apply(...events: LeadEvent[]) {
    for (const event of events) {
      applyLeadEvent(this.current, event)
    }
    if (events.some((event) => savedAtOnce(event.kind))) {
      await writeFile(`${this.path}.tmp`, JSON.stringify(encodeCheckpoint(this.current)), {
        mode: 0o600,
      })
      await rename(`${this.path}.tmp`, this.path)
    }
  }
}
