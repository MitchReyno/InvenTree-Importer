import { evidencePreviews, evidenceVersion } from '#/media/reads.service.ts'
import { lotRegrouped } from '#/processing/regroup.service.ts'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type {
  CaptureEditDto,
  EvidenceRegionDto,
  LotFormingConflictDto,
  ProposeLotArgsDto,
  RecordObservationArgsDto,
  RegroupArgsDto,
  RegroupMoveDto,
  LotFormingOutcomeDto,
  EvidenceReadingsDto,
  ShownRegionDto,
} from '@invimport/contracts'
import { lotItemCount, sameShownRegion, shownRegion, validate } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { lockMediaRevision } from '#/media/batches.service.ts'
import { removedVersionIds, requirePresentVersion } from '#/media/removal/removal.service.ts'
import {
  clearBrokenSameItems,
  countEvidenceObservations,
  deleteEvidenceObservation,
  insertCorrection,
  insertEvidenceObservation,
  lockEvidenceObservations,
  lockSuggestedObservation,
  selectLotCountFacts,
  selectSameItemGroup,
  updateEvidenceObservation,
  updateEvidenceObservations,
} from './evidence-observations.repository.ts'
import { readEvidenceObservations } from './evidence-observation-read.service.ts'
import {
  countActiveMembers,
  deleteMembership,
  insertMembershipIfAbsent,
  selectActiveLot,
  selectActiveMemberIds,
  selectActiveMemberships,
  selectMembership,
  upsertMembership,
} from './lot-evidence.repository.ts'
import { insertReexamine, selectRetiredAmong } from './lot-history.repository.ts'
import {
  bumpObservationSet as bumpLotObservationSet,
  insertLot,
  lockLots as lockLotRows,
  replaceLotEstimate,
  selectLotEstimate,
  setLotOperatorEdited,
  setLotReexamine,
  updateFormedLot,
} from './lots.repository.ts'
import {
  insertPart,
  insertSubject,
  relabelSubject,
  selectSubjectLabel,
} from './subjects.repository.ts'
import { captureInTransaction, lockCaptureForAgentWrite } from './capture.service.ts'
import { fail, type CaptureBinding } from './model.ts'

/** The Examine lead session writing on its batch. */
export interface LeadWriter {
  config: CaptureBinding
  batchId: string
  sessionId: string
}

export type LotFormingResult =
  | {
      ok: true
      revision: string
      id: string
      suggested: boolean
      partSubjectId?: string
      /** `propose_lot` only: whether it formed, extended or only suggested for the lot. */
      lotOutcome?: LotFormingOutcomeDto
      /** `regroup` only: each move with its source lot and outcome. */
      moves?: RegroupMoveDto[]
    }
  | { ok: false; error: 'stale'; revision: string; conflicts: LotFormingConflictDto[] }

const MAX_LOTS_AND_PARTS = 100
/** The snapshot's own limits: observations per batch (suggestions included) and per lot. */
const MAX_BATCH_OBSERVATIONS = 1000
const MAX_LOT_OBSERVATIONS = 100

async function requireObservationRoom(client: PoolClient, batchId: string) {
  const rows = await countEvidenceObservations(client, batchId)
  if (Number(rows.rows[0].count) >= MAX_BATCH_OBSERVATIONS) {
    fail('capture_capacity', 409)
  }
}

/** Counts those on removed photos too, since restoring a photo adds them to what the batch shows. */
async function requireLotRoom(client: PoolClient, lotId: string) {
  const rows = await countActiveMembers(client, lotId)
  if (Number(rows.rows[0].count) > MAX_LOT_OBSERVATIONS) {
    fail('capture_capacity', 409)
  }
}

/** Pixels must fit the page's preview; a line range only needs a real page and ordered lines. */
export async function requireEvidenceRegion(
  client: PoolClient,
  batchId: string,
  versionId: string,
  page: number,
  region: EvidenceRegionDto,
) {
  const versions = await evidenceVersion(client, batchId, versionId)
  if (!versions[0]) {
    fail('evidence_version_not_found', 404)
  }
  // Media's own order: the caller holds the capture batch lock, then the media revision.
  await lockMediaRevision(client, batchId)
  await requirePresentVersion(client, batchId, versionId)
  const previews = await evidencePreviews(client, batchId, versionId)
  const preview = previews.find((row) => row.page === page)
  if (!preview) {
    fail('evidence_page_not_ready', 409)
  }
  if (region.kind === 'lines') {
    if (region.from_line > region.to_line) {
      fail('region_lines_out_of_order', 400)
    }
    return
  }
  if (
    region.source_width !== preview.width ||
    region.source_height !== preview.height ||
    region.x + region.width > region.source_width ||
    region.y + region.height > region.source_height
  ) {
    fail('region_outside_source', 400)
  }
}

interface LockedObservation {
  id: string
  status: 'active' | 'suggested'
  operatorEdited: boolean
  origin: 'agent' | 'operator'
  revision: bigint
  evidenceVersionId: string
  sameItemAs: string | null
  /** The stored reading, as recorded; a correction keeps it as the reading before. */
  readings: Record<string, unknown>
  region: Record<string, unknown>
  visibleCount: number | null
  lotId: string | null
  /** Its photo is removed from the batch now, so no read lists it. */
  removed: boolean
}

async function lockObservations(client: PoolClient, batchId: string, ids: readonly string[]) {
  if (!ids.length) {
    return new Map<string, LockedObservation>()
  }
  const rows = await lockEvidenceObservations(client, batchId, ids)
  const members = await selectActiveMemberships(client, ids)
  const removed = await removedVersionIds(
    client,
    batchId,
    rows.map((row) => row.evidenceVersionId),
  )
  return new Map(
    rows.map((row) => [
      row.id,
      {
        ...row,
        lotId: members.find((m) => m.observationId === row.id)?.lotId ?? null,
        removed: removed.has(row.evidenceVersionId),
      },
    ]),
  )
}

interface LockedLot {
  id: string
  origin: 'agent' | 'operator'
  operatorEdited: boolean
  changedRevision: bigint
  partSubjectId: string | null
  retired: boolean
}

async function lockLots(client: PoolClient, batchId: string, ids: readonly string[]) {
  if (!ids.length) {
    return new Map<string, LockedLot>()
  }
  const rows = await lockLotRows(client, batchId, ids)
  const retired = await selectRetiredAmong(client, batchId, ids)
  return new Map(
    rows.map((row) => [row.id, { ...row, retired: retired.some((r) => r.lotId === row.id) }]),
  )
}

// A retired lot was split, merged or retired by the operator; it is theirs as well.
const editedLot = (lot: LockedLot) => lot.operatorEdited || lot.origin !== 'agent' || lot.retired

const editedObservation = (row: LockedObservation) => row.operatorEdited || row.origin !== 'agent'

function conflictsFor(
  base: bigint,
  observationIds: readonly string[],
  observations: Map<string, LockedObservation>,
  lotIds: readonly string[],
  lots: Map<string, LockedLot>,
) {
  const conflicts: LotFormingConflictDto[] = []
  for (const id of observationIds) {
    const row = observations.get(id)
    if (!row) {
      conflicts.push({ kind: 'observation', id, reason: 'missing', revision: null })
    } else if (row.removed) {
      // Removing a photo moves no Capture revision, so the base revision cannot show it.
      conflicts.push({
        kind: 'observation',
        id,
        reason: 'missing',
        revision: row.revision.toString(),
      })
    } else if (row.revision > base) {
      // Its current state, so the agent can re-plan without guessing.
      conflicts.push({
        kind: 'observation',
        id,
        reason: row.operatorEdited ? 'operator_edited' : 'changed',
        revision: row.revision.toString(),
        lot_id: row.lotId,
        operator_edited: row.operatorEdited,
      })
    } else if (row.status !== 'active') {
      conflicts.push({
        kind: 'observation',
        id,
        reason: 'missing',
        revision: row.revision.toString(),
      })
    }
  }
  for (const id of lotIds) {
    const lot = lots.get(id)
    if (!lot) {
      conflicts.push({ kind: 'lot', id, reason: 'missing', revision: null })
    } else if (lot.retired) {
      conflicts.push({
        kind: 'lot',
        id,
        reason: 'retired',
        revision: lot.changedRevision.toString(),
      })
    } else if (lot.changedRevision > base) {
      conflicts.push({
        kind: 'lot',
        id,
        reason: lot.operatorEdited ? 'operator_edited' : 'changed',
        revision: lot.changedRevision.toString(),
        operator_edited: lot.operatorEdited,
      })
    }
  }
  return conflicts
}

/** Moves an observation's active membership, bumping both lots' observation sets. */
async function setActiveLot(
  client: PoolClient,
  batchId: string,
  observationId: string,
  from: string | null,
  to: string,
  revision: bigint,
  sessionId: string,
) {
  if (from === to) {
    return
  }
  if (from) {
    await deleteMembership(client, from, observationId)
    await bumpObservationSet(client, batchId, from, revision, {
      removed: observationId,
      other: to,
      origin: { by: 'session', attemptId: sessionId },
    })
  }
  await upsertMembership(client, {
    batchId,
    lotId: to,
    evidenceObservationId: observationId,
    status: 'active',
    agentSessionId: sessionId,
    revision,
  })
  await bumpObservationSet(client, batchId, to, revision, {
    added: observationId,
    other: from,
    origin: { by: 'session', attemptId: sessionId },
  })
}

/**
 * A lot's observation set changed at `revision`: one observation joined it or left it for
 * `other`, moved by the operator or by the lead session.
 */
async function bumpObservationSet(
  client: PoolClient,
  batchId: string,
  lotId: string,
  revision: bigint,
  change: {
    added?: string
    removed?: string
    other: string | null
    origin: { by: 'operator' } | { by: 'session'; attemptId: string }
  },
) {
  await bumpLotObservationSet(client, lotId, revision)
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { observationAdded, observationRemoved, lotRegroupedNotices } =
    await import('#/processing/currentness.service.ts')
  const context = { origin: change.origin, briefRevision: revision.toString() }
  // Proposals citing a removed observation are stale for that reason, before the regroup.
  if (change.removed) {
    await observationRemoved(client, lotId, change.removed, change.other, context)
  }
  // Successors that have not started are superseded.
  const regrouped = await lotRegrouped(client, lotId)
  await lotRegroupedNotices(client, regrouped.stale, context)
  const { holdStoppedLots } = await import('#/processing/identity-notices.service.ts')
  await holdStoppedLots(client, batchId)
  // Sessions already working on the lot hear about new evidence.
  if (change.added) {
    await observationAdded(client, lotId, change.added)
  }
}

/** A suggested membership row for the operator; it counts towards nothing until accepted. */
async function suggestMembership(
  client: PoolClient,
  batchId: string,
  lotId: string,
  observationId: string,
  revision: bigint,
  sessionId: string,
) {
  const written = await insertMembershipIfAbsent(client, {
    batchId,
    lotId,
    evidenceObservationId: observationId,
    status: 'suggested',
    agentSessionId: sessionId,
    revision,
  })
  // False when the same suggestion, or the membership itself, was already there.
  return written.length > 0
}

/** `record_observation`: a new observation, a revision of an AI one, or a suggested revision. */
export async function recordObservation(
  client: PoolClient,
  writer: LeadWriter,
  args: RecordObservationArgsDto,
): Promise<LotFormingResult> {
  const locked = await lockCaptureForAgentWrite(client, writer.config, writer.batchId)
  const base = BigInt(args.base_revision)
  const page = args.page ?? 1
  await requireEvidenceRegion(client, writer.batchId, args.evidence_version_id, page, args.region)
  const next = BigInt(locked.nextRevision)
  let id: string = randomUUID()
  let suggested = false
  const revising = args.observation_id !== undefined
  if (!revising) {
    await requireObservationRoom(client, writer.batchId)
  }
  if (args.observation_id) {
    const rows = await lockObservations(client, writer.batchId, [args.observation_id])
    const conflicts = conflictsFor(base, [args.observation_id], rows, [], new Map())
    if (conflicts.length) {
      return { ok: false, error: 'stale', revision: locked.revision, conflicts }
    }
    const row = rows.get(args.observation_id)!
    if (row.evidenceVersionId !== args.evidence_version_id) {
      fail('observation_version_mismatch', 400)
    }
    if (editedObservation(row)) {
      // The operator's observation stays as it is; the revision waits for their decision.
      await requireObservationRoom(client, writer.batchId)
      suggested = true
      await insertEvidenceObservation(client, {
        id,
        batchId: writer.batchId,
        evidenceVersionId: args.evidence_version_id,
        page,
        region: args.region,
        readings: args.readings,
        visibleCount: args.visible_count ?? null,
        status: 'suggested',
        supersedesObservationId: row.id,
        origin: 'agent',
        agentSessionId: writer.sessionId,
        revision: next,
      })
    } else {
      id = row.id
      await updateEvidenceObservation(client, row.id, {
        region: args.region,
        readings: args.readings,
        visibleCount: args.visible_count ?? null,
        revision: next,
      })
      // What relied on the observation at its earlier revision rests on what Examine revised; the
      // brief keeps the reading before, as Examine's own correction.
      await retainCorrection(
        client,
        writer.batchId,
        row.id,
        { readings: row.readings, region: row.region, count: row.visibleCount },
        { readings: args.readings, region: args.region, count: args.visible_count ?? null },
        next,
        { by: 'session', attemptId: writer.sessionId },
      )
    }
  } else {
    await insertEvidenceObservation(client, {
      id,
      batchId: writer.batchId,
      evidenceVersionId: args.evidence_version_id,
      page,
      region: args.region,
      readings: args.readings,
      visibleCount: args.visible_count ?? null,
      origin: 'agent',
      agentSessionId: writer.sessionId,
      revision: next,
    })
  }
  const lotId = await observationLot(client, writer.batchId, id)
  await tellValues(client, writer, lotId ? [lotId] : [], locked.nextRevision)
  const revision = await locked.finish(
    { tool: 'record_observation', ...args, id },
    writer.sessionId,
  )
  return { ok: true, revision, id, suggested }
}

async function proposedPart(
  client: PoolClient,
  writer: LeadWriter,
  part: NonNullable<ProposeLotArgsDto['part']>,
  subjects: { id: string; kind: string }[],
) {
  if ('part_subject_id' in part) {
    if (!subjects.some((s) => s.id === part.part_subject_id && s.kind === 'part')) {
      fail('subject_not_found', 404)
    }
    return part.part_subject_id
  }
  const id = randomUUID()
  await insertSubject(client, {
    batchId: writer.batchId,
    id,
    kind: 'part',
    label: part.label,
    agentSessionId: writer.sessionId,
  })
  await insertPart(client, writer.batchId, id)
  subjects.push({ id, kind: 'part' })
  return id
}

/**
 * Examine's quantity estimate for a lot, from its `examine-facts/1`: the lot's estimated
 * quantity and basis, as a capture revision attributed to the session. A lot the operator owns or
 * edited keeps its values, and an unchanged estimate writes nothing. Returns whether it wrote.
 */
export async function recordLotEstimate(
  client: PoolClient,
  writer: LeadWriter,
  lotId: string,
  estimate: { value: string; basis: string },
) {
  const locked = await lockCaptureForAgentWrite(client, writer.config, writer.batchId)
  const lot = (await lockLots(client, writer.batchId, [lotId])).get(lotId)
  if (!lot || editedLot(lot)) {
    return false
  }
  const current = await selectLotEstimate(client, lotId)
  const unchanged = current[0]?.value === estimate.value && current[0]?.basis === estimate.basis
  if (unchanged) {
    return false
  }
  await updateFormedLot(client, lotId, {
    estimatedQuantity: estimate.value,
    quantityBasis: estimate.basis,
    changedRevision: BigInt(locked.nextRevision),
  })
  await locked.finish(
    {
      tool: 'propose',
      lot_id: lotId,
      estimated_quantity: estimate.value,
      quantity_basis: estimate.basis,
    },
    writer.sessionId,
  )
  return true
}

/**
 * Research's identity amendment proposes a new label for an agent-made lot: written as a capture
 * revision attributed to the session, as the lead's own lot edits are. A lot the operator made or
 * edited keeps its label, and an unchanged label writes nothing. Returns whether it wrote.
 */
export async function recordLotLabel(
  client: PoolClient,
  writer: LeadWriter,
  lotId: string,
  label: string,
) {
  const locked = await lockCaptureForAgentWrite(client, writer.config, writer.batchId)
  const lot = (await lockLots(client, writer.batchId, [lotId])).get(lotId)
  if (!lot || editedLot(lot)) {
    return false
  }
  const current = await selectSubjectLabel(client, lotId)
  if (current[0]?.label === label) {
    return false
  }
  await relabelSubject(client, lotId, label)
  await updateFormedLot(client, lotId, { changedRevision: BigInt(locked.nextRevision) })
  await locked.finish({ tool: 'propose', lot_id: lotId, label }, writer.sessionId)
  return true
}

/** `propose_lot`: a new draft lot, or an extension of an AI lot. Edited targets get suggestions. */
export async function proposeLot(
  client: PoolClient,
  writer: LeadWriter,
  args: ProposeLotArgsDto,
): Promise<LotFormingResult> {
  const locked = await lockCaptureForAgentWrite(client, writer.config, writer.batchId)
  const base = BigInt(args.base_revision)
  const observations = await lockObservations(client, writer.batchId, args.observation_ids)
  const currentLots = [...observations.values()].flatMap((row) => (row.lotId ? [row.lotId] : []))
  const lotIds = [...new Set([...(args.lot_id ? [args.lot_id] : []), ...currentLots])]
  const lots = await lockLots(client, writer.batchId, lotIds)
  const conflicts = conflictsFor(
    base,
    args.observation_ids,
    observations,
    args.lot_id ? [args.lot_id] : [],
    lots,
  )
  if (conflicts.length) {
    return { ok: false, error: 'stale', revision: locked.revision, conflicts }
  }
  const next = BigInt(locked.nextRevision)
  // Proposing for a lot is the lead session looking at it again.
  if (args.lot_id) {
    await setReexamine(client, args.lot_id, false)
    await recordReexamine(client, writer.batchId, args.lot_id, next, 'looked_again', null)
  }
  const subjects = locked.subjects.map((s) => ({ id: s.id, kind: s.kind }))
  let lotId = args.lot_id
  let suggested = false
  let createdPartId: string | undefined

  const partFor = async (part: NonNullable<ProposeLotArgsDto['part']>) => {
    const id = await proposedPart(client, writer, part, subjects)
    if ('label' in part) {
      createdPartId = id
    }
    return id
  }

  if (lotId) {
    const target = lots.get(lotId)!
    if (editedLot(target)) {
      // An observation already in the lot needs no suggestion.
      const outside = args.observation_ids.filter((id) => observations.get(id)!.lotId !== lotId)
      let wroteSuggestion = false
      for (const observationId of outside) {
        const wrote = await suggestMembership(
          client,
          writer.batchId,
          lotId,
          observationId,
          next,
          writer.sessionId,
        )
        wroteSuggestion ||= wrote
      }
      const revision = await locked.finish({ tool: 'propose_lot', ...args }, writer.sessionId)
      // The session is told its changes to the operator's lot were not applied either way.
      return {
        ok: true,
        revision,
        id: lotId,
        suggested: true,
        lotOutcome: wroteSuggestion ? 'suggested' : 'unchanged',
      }
    }
    // A new draft Part counts towards the subject limit here too.
    if (args.part && 'label' in args.part && subjects.length + 1 > MAX_LOTS_AND_PARTS) {
      fail('capture_capacity', 409)
    }
    const partSubjectId = args.part ? await partFor(args.part) : undefined
    await updateFormedLot(client, lotId, {
      ...(partSubjectId !== undefined ? { partSubjectId } : {}),
      changedRevision: next,
    })
    // Relinking an identified lot to another Part changes what it is.
    if (partSubjectId !== undefined && partSubjectId !== target.partSubjectId) {
      await tellValues(client, writer, [lotId], locked.nextRevision)
      await partRelinked(client, writer, lotId, target.partSubjectId, partSubjectId, next)
    }
    if (args.label) {
      await relabelSubject(client, lotId, args.label)
    }
  } else {
    if (!args.label) {
      fail('lot_label_required', 400)
    }
    // A new draft Part counts towards the same limit as the lot.
    const needed = 1 + (args.part && 'label' in args.part ? 1 : 0)
    if (subjects.length + needed > MAX_LOTS_AND_PARTS) {
      fail('capture_capacity', 409)
    }
    const partSubjectId = args.part ? await partFor(args.part) : null
    lotId = randomUUID()
    await insertSubject(client, {
      batchId: writer.batchId,
      id: lotId,
      kind: 'lot',
      label: args.label,
      agentSessionId: writer.sessionId,
    })
    await insertLot(client, {
      batchId: writer.batchId,
      id: lotId,
      sourceId: locked.sourceId,
      contributionKey: randomUUID(),
      partSubjectId,
      origin: 'agent',
      agentSessionId: writer.sessionId,
      estimatedQuantity: null,
      quantityBasis: null,
      changedRevision: next,
    })
  }
  // Whether this call changed the lot, apart from suggestions.
  let changedLot = Boolean(args.label || args.part)
  // Whether it wrote a new suggestion; repeating one already there writes nothing.
  let wroteSuggestion = false
  for (const observationId of args.observation_ids) {
    const row = observations.get(observationId)!
    const from = row.lotId ? lots.get(row.lotId) : undefined
    if (row.lotId === lotId) {
      // Already in the lot: neither a move nor a suggestion changes anything.
      continue
    }
    if (editedObservation(row) || (from && editedLot(from))) {
      // An observation the operator placed stays put; the lead session can only suggest.
      suggested = true
      const wrote = await suggestMembership(
        client,
        writer.batchId,
        lotId,
        observationId,
        next,
        writer.sessionId,
      )
      wroteSuggestion ||= wrote
    } else {
      await setActiveLot(
        client,
        writer.batchId,
        observationId,
        row.lotId,
        lotId,
        next,
        writer.sessionId,
      )
      changedLot = true
    }
  }
  await requireLotRoom(client, lotId)
  await tellValues(client, writer, [lotId, ...currentLots], locked.nextRevision)
  const revision = await locked.finish(
    { tool: 'propose_lot', ...args, id: lotId },
    writer.sessionId,
  )
  return {
    ok: true,
    revision,
    id: lotId,
    suggested,
    partSubjectId: createdPartId,
    lotOutcome: proposeLotOutcome(Boolean(args.lot_id), changedLot, wroteSuggestion),
  }
}

/** What a `propose_lot` call did, from the changes it applied and the suggestions it wrote. */
function proposeLotOutcome(
  extending: boolean,
  changedLot: boolean,
  wroteSuggestion: boolean,
): LotFormingOutcomeDto {
  if (!extending) {
    return 'formed'
  }
  if (changedLot) {
    return 'extended'
  }
  return wroteSuggestion ? 'suggested' : 'unchanged'
}

/** `regroup`: moves observations between AI lots; edited rows only receive suggestions. */
export async function regroup(
  client: PoolClient,
  writer: LeadWriter,
  args: RegroupArgsDto,
): Promise<LotFormingResult> {
  const locked = await lockCaptureForAgentWrite(client, writer.config, writer.batchId)
  const base = BigInt(args.base_revision)
  const observationIds = [...new Set(args.moves.map((move) => move.observation_id))]
  if (observationIds.length !== args.moves.length) {
    fail('regroup_duplicate_observation', 400)
  }
  const observations = await lockObservations(client, writer.batchId, observationIds)
  const targets = [...new Set(args.moves.map((move) => move.to_lot_id))]
  const sources = [...observations.values()].flatMap((row) => (row.lotId ? [row.lotId] : []))
  const lots = await lockLots(client, writer.batchId, [...new Set([...targets, ...sources])])
  const conflicts = conflictsFor(base, observationIds, observations, targets, lots)
  if (conflicts.length) {
    return { ok: false, error: 'stale', revision: locked.revision, conflicts }
  }
  const next = BigInt(locked.nextRevision)
  const moves: RegroupMoveDto[] = []
  for (const move of args.moves) {
    const row = observations.get(move.observation_id)!
    const from = row.lotId ? lots.get(row.lotId) : undefined
    const to = lots.get(move.to_lot_id)!
    const recorded = {
      observation_id: move.observation_id,
      from_lot_id: row.lotId,
      to_lot_id: move.to_lot_id,
    }
    // Already in that lot: neither a move nor a suggestion changes anything.
    if (row.lotId === move.to_lot_id) {
      moves.push({ ...recorded, outcome: 'unchanged' })
      continue
    }
    const onlySuggested = editedObservation(row) || editedLot(to) || (from && editedLot(from))
    moves.push({ ...recorded, outcome: onlySuggested ? 'suggested' : 'applied' })
    if (onlySuggested) {
      await suggestMembership(
        client,
        writer.batchId,
        move.to_lot_id,
        move.observation_id,
        next,
        writer.sessionId,
      )
    } else {
      await setActiveLot(
        client,
        writer.batchId,
        move.observation_id,
        row.lotId,
        move.to_lot_id,
        next,
        writer.sessionId,
      )
    }
  }
  for (const target of targets) {
    await requireLotRoom(client, target)
  }
  await tellValues(client, writer, [...lots.keys()], locked.nextRevision)
  const revision = await locked.finish({ tool: 'regroup', ...args }, writer.sessionId)
  const suggested = moves.some((move) => move.outcome === 'suggested')
  return { ok: true, revision, id: targets[0], suggested, moves }
}

type ObservationChange = Extract<
  CaptureEditDto['change'],
  { kind: 'observation' | 'observation_move' | 'observation_suggestion' | 'observation_same_item' }
>

/** Marks a lot as changed by the operator, so the lead session only suggests for it from now on. */
/** Touches the row only when the mark changes, so the agent guard sees no idle writes. */
async function setReexamine(client: PoolClient, lotId: string, reexamine: boolean) {
  // TODO(#1295): only `propose_lot` clears it, so it outlives facts published as asked.
  await setLotReexamine(client, lotId, { was: !reexamine, reexamine })
}

/**
 * Keeps why a lot is flagged to look at again (an operator's observation edit or same-item mark)
 * and when the lead looks again, so a brief can say what the flag is about.
 */
async function recordReexamine(
  client: PoolClient,
  batchId: string,
  lotId: string,
  revision: bigint,
  event: 'observation_edited' | 'same_item_changed' | 'looked_again',
  observationId: string | null,
) {
  await insertReexamine(client, { batchId, lotId, revision, event, observationId })
}

export async function markLotEdited(client: PoolClient, lotId: string, revision: bigint) {
  await setLotOperatorEdited(client, lotId, true, revision)
}

async function requireLiveLot(client: PoolClient, batchId: string, lotId: string) {
  const lots = await lockLots(client, batchId, [lotId])
  const lot = lots.get(lotId)
  if (!lot) {
    fail('subject_not_found', 404)
  }
  if (lot.retired) {
    fail('lot_retired', 409)
  }
}

async function moveByOperator(
  client: PoolClient,
  batchId: string,
  observationId: string,
  from: string | null,
  to: string | null,
  revision: bigint,
) {
  if (from === to) {
    return
  }
  if (from) {
    await deleteMembership(client, from, observationId)
    await bumpObservationSet(client, batchId, from, revision, {
      removed: observationId,
      other: to,
      origin: { by: 'operator' },
    })
    await markLotEdited(client, from, revision)
  }
  if (to) {
    await requireLiveLot(client, batchId, to)
    await upsertMembership(client, {
      batchId,
      lotId: to,
      evidenceObservationId: observationId,
      status: 'active',
      revision,
    })
    await bumpObservationSet(client, batchId, to, revision, {
      added: observationId,
      other: from,
      origin: { by: 'operator' },
    })
    await markLotEdited(client, to, revision)
  }
}

/** What the batch shows of its observations now, by the read the operator's page is given. */
async function observationsShown(client: PoolClient, batchId: string) {
  const { observations } = await readEvidenceObservations(client, batchId)
  return observations
}

type ObservationsShown = Awaited<ReturnType<typeof observationsShown>>

/**
 * Refuses a move or mark of an observation that isn't in the lot, or shown with the same item, as
 * when the operator chose. Deleting or restoring a photo changes that without a Capture revision.
 */
function requireShown(
  now: ObservationsShown,
  observationId: string,
  chosenOn: ShownRegionDto | null,
) {
  const shown = shownRegion(now, observationId)
  if (!shown || !chosenOn || !sameShownRegion(shown, chosenOn)) {
    fail('region_changed', 409)
  }
}

/** Whether the page shows this observation as the one its group's others are the same item as. */
const isGroupHead = (now: ObservationsShown, id: string) =>
  now.some((item) => item.id === id && !item.same_item_as)

/**
 * The observations on removed photos that go where this one goes. They stay with the one their group
 * is shown under, so that their marks never end without the operator seeing it.
 */
async function hiddenWith(
  client: PoolClient,
  batchId: string,
  row: Pick<LockedObservation, 'id' | 'sameItemAs'>,
  now: ObservationsShown,
) {
  if (!isGroupHead(now, row.id)) {
    return []
  }
  const group = await selectSameItemGroup(client, batchId, row.sameItemAs ?? row.id)
  return group.map(({ id }) => id).filter((id) => !now.some((item) => item.id === id))
}

/** Moves an observation, with those on removed photos that go along, and marks each edited. */
async function moveRegion(
  client: PoolClient,
  batchId: string,
  row: LockedObservation,
  to: string | null,
  now: ObservationsShown,
  revision: bigint,
) {
  const along = row.lotId === to ? [] : await hiddenWith(client, batchId, row, now)
  for (const id of [row.id, ...along]) {
    await updateEvidenceObservation(client, id, { operatorEdited: true, revision })
    await moveByOperator(client, batchId, id, row.lotId, to, revision)
  }
  if (to) {
    await requireLotRoom(client, to)
  }
}

/** A same-item mark holds only while both observations are in one lot, or in none; moves end it. */
async function dropBrokenSameItems(client: PoolClient, batchId: string) {
  await clearBrokenSameItems(client, batchId)
}

async function lockActiveObservation(client: PoolClient, batchId: string, id: string) {
  const rows = await lockObservations(client, batchId, [id])
  const row = rows.get(id)
  if (!row || row.status !== 'active') {
    fail('observation_not_found', 404)
  }
  return row
}

/**
 * Marks an observation as showing the same physical item as another of its lot, or clears the mark.
 * Groups stay flat: every mark names the group's first observation. Both rows become operator-edited,
 * so the lead session cannot move either out from under the mark. Gives what tells the sessions, for
 * the edit to run once it has told the values the lot's new count changes.
 */
async function markSameItem(
  client: PoolClient,
  batchId: string,
  change: Extract<ObservationChange, { kind: 'observation_same_item' }>,
  revision: bigint,
): Promise<LaterNotice | undefined> {
  if (change.same_as === change.observation_id) {
    fail('same_item_self', 400)
  }
  const rows = await lockObservations(
    client,
    batchId,
    change.same_as ? [change.observation_id, change.same_as] : [change.observation_id],
  )
  const row = rows.get(change.observation_id)
  const target = change.same_as ? rows.get(change.same_as) : undefined
  if (row?.status !== 'active' || (change.same_as && target?.status !== 'active')) {
    fail('observation_not_found', 404)
  }

  const now = await observationsShown(client, batchId)
  requireShown(now, row.id, change.shown)

  const edited = (ids: string[], sameItemAs?: string | null) =>
    updateEvidenceObservations(client, ids, {
      operatorEdited: true,
      revision,
      ...(sameItemAs !== undefined ? { sameItemAs } : {}),
    })

  // Every observation whose mark changes, with its mark before and after.
  const marked: { id: string; before: string | null; after: string | null }[] = []
  if (!target) {
    // Clearing a mark that isn't shown changes nothing, so the observation keeps its revision.
    if (isGroupHead(now, row.id)) {
      return undefined
    }
    await edited([row.id], null)
    marked.push({ id: row.id, before: row.sameItemAs, after: null })
  } else {
    requireShown(now, target.id, change.same_as_shown)
    if (!row.lotId || row.lotId !== target.lotId) {
      fail('same_item_different_lots', 409)
    }
    const own = row.sameItemAs ?? row.id
    const root = target.sameItemAs ?? target.id
    // Marking it the same as the group it is already in, either way round, changes nothing.
    if (own === root) {
      return undefined
    }
    // The one its group is shown under brings the group, those on removed photos included.
    const group = isGroupHead(now, row.id) ? await selectSameItemGroup(client, batchId, own) : []
    const others = group.filter((member) => member.id !== row.id)
    for (const member of [row, ...others]) {
      marked.push({ id: member.id, before: member.sameItemAs, after: root })
    }
    await edited(
      marked.map((mark) => mark.id),
      root,
    )
    await edited([target.id])
  }
  if (row.lotId) {
    await markLotEdited(client, row.lotId, revision)
    // The lot's count changed, so the lead session re-estimates it counting the item once.
    await setReexamine(client, row.lotId, true)
    await recordReexamine(client, batchId, row.lotId, revision, 'same_item_changed', row.id)
  }
  return () => sameItemChanged(client, batchId, marked, target?.id, revision)
}

/**
 * Tells the sessions whose values the operator's now replace on lots a lead session's write
 * changed, before `finish` takes the stream head.
 */
async function tellValues(
  client: PoolClient,
  writer: LeadWriter,
  lotIds: readonly string[],
  revision: string,
) {
  if (!lotIds.length) {
    return
  }
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { valueNotices } = await import('#/processing/value-notices.service.ts')
  const { snapshot } = await captureInTransaction(client, writer.config, writer.batchId)
  await valueNotices(client, writer.config, {
    capture: snapshot,
    lotIds,
    briefRevision: revision,
  })
}

/**
 * The lead session linked a lot to another Part: what relied on the lot's identity is stale and
 * told, the session named as the source.
 */
async function partRelinked(
  client: PoolClient,
  writer: { batchId: string; sessionId: string },
  lotId: string,
  from: string | null,
  to: string | null,
  revision: bigint,
) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { fieldsSuperseded } = await import('#/processing/currentness.service.ts')
  await fieldsSuperseded(client, {
    batchId: writer.batchId,
    subjectId: lotId,
    fields: ['identity'],
    reason: 'source_superseded',
    message: 'Examine linked this lot to another Part.',
    key: `relink:${revision}:${lotId}`,
    changes: [{ kind: 'field', subject_id: lotId, field: 'part', from, to }],
    context: {
      origin: { by: 'session', attemptId: writer.sessionId },
      briefRevision: revision.toString(),
    },
  })
}

/**
 * A same-item mark set or cleared changes what the observations it touches say, so what relied on
 * them, including the observation the others are now marked the same as, is stale as for a
 * correction, each told with the mark before and after.
 */
async function sameItemChanged(
  client: PoolClient,
  batchId: string,
  marked: readonly { id: string; before: string | null; after: string | null }[],
  targetId: string | undefined,
  revision: bigint,
) {
  const changed = marked.filter((mark) => mark.before !== mark.after)
  if (!changed.length) {
    return
  }
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { observationCorrected } = await import('#/processing/currentness.service.ts')
  // The groups' roots, before and after, count their items differently now too. One notice
  // per session names every mark the edit changed.
  const markedIds = new Set(changed.map((mark) => mark.id))
  const roots = [
    ...new Set(
      changed
        .flatMap((mark) => [mark.before, mark.after])
        .concat(targetId ?? null)
        .filter((root): root is string => root !== null && !markedIds.has(root)),
    ),
  ]
  const [first, ...rest] = changed
  await observationCorrected(client, {
    batchId,
    observationId: first.id,
    sameItem: changed.map((mark) => ({
      observationId: mark.id,
      before: mark.before,
      after: mark.after,
    })),
    alsoAlters: [...rest.map((mark) => mark.id), ...roots],
    revision: revision.toString(),
  })
}

/**
 * An estimate equal to the lot's count before a same-item mark came from those counts, so it
 * follows them; any other estimate waits for the lead session to look again.
 */
export async function followItemCountEstimate(
  client: PoolClient,
  lotId: string,
  before: number,
  after: number,
) {
  await replaceLotEstimate(client, lotId, String(before), {
    estimatedQuantity: String(after),
    quantityBasis: 'Counted from the lot’s observations, each item once.',
  })
}

/** The lot an active observation is in, if any. */
export async function observationLot(client: PoolClient, batchId: string, observationId: string) {
  const rows = await selectActiveLot(client, batchId, observationId)
  return rows[0]?.lotId ?? null
}

/** The items a lot's active observations count now, each physical item once (`lotItemCount`). */
export async function currentLotItemCount(client: PoolClient, batchId: string, lotId: string) {
  const rows = await selectLotCountFacts(client, batchId, lotId)
  return lotItemCount(
    rows.map((row) => ({ ...row, status: 'active', lot_id: lotId })) as never,
    lotId,
  )
}

/** What an observation says: its reading, its region on the page and how many items it shows. */
interface ObservationFacts {
  readings: Record<string, unknown>
  region: Record<string, unknown>
  count: number | null
}

/**
 * Keeps a changed reading, so a session's brief can show it before and after, and stales what
 * relied on what the observation said. An unchanged observation keeps and tells nothing.
 */
async function retainCorrection(
  client: PoolClient,
  batchId: string,
  observationId: string,
  before: ObservationFacts,
  after: ObservationFacts,
  revision: bigint,
  /** The operator, unless the Examine session revised its own observation. */
  origin: { by: 'operator' } | { by: 'session'; attemptId: string } = { by: 'operator' },
) {
  const readingChanged = canonicalRecord(before.readings) !== canonicalRecord(after.readings)
  const regionChanged = canonicalRecord(before.region) !== canonicalRecord(after.region)
  const countChanged = before.count !== after.count
  if (!readingChanged && !regionChanged && !countChanged) {
    return
  }
  if (readingChanged) {
    await insertCorrection(client, {
      batchId,
      observationId,
      revision,
      before: before.readings,
      after: after.readings,
    })
  }
  // The stored values are jsonb; sessions are told them in their contracts' shapes.
  validate('EvidenceReadings', before.readings)
  validate('EvidenceReadings', after.readings)
  validate('EvidenceRegion', before.region)
  validate('EvidenceRegion', after.region)
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { observationCorrected } = await import('#/processing/currentness.service.ts')
  await observationCorrected(client, {
    batchId,
    observationId,
    ...(readingChanged
      ? {
          reading: {
            before: before.readings as EvidenceReadingsDto,
            after: after.readings as EvidenceReadingsDto,
          },
        }
      : {}),
    ...(regionChanged
      ? {
          region: {
            before: before.region as EvidenceRegionDto,
            after: after.region as EvidenceRegionDto,
          },
        }
      : {}),
    ...(countChanged ? { count: { before: before.count, after: after.count } } : {}),
    revision: revision.toString(),
    origin,
  })
}

/** A notice an edit leaves for its caller to send, after those of the values it changed. */
export type LaterNotice = () => Promise<void>

/**
 * Operator observation edits; each marks the observation and the lots it touches as edited. Gives
 * the notice of a same-item mark, which can move a value too.
 */
export async function applyObservationEdit(
  client: PoolClient,
  batchId: string,
  change: ObservationChange,
  nextRevision: string,
) {
  if (change.kind === 'observation_same_item') {
    const later = await markSameItem(client, batchId, change, BigInt(nextRevision))
    await dropBrokenSameItems(client, batchId)
    return later
  }
  await applyOneObservationEdit(client, batchId, change, nextRevision)
  await dropBrokenSameItems(client, batchId)
  return undefined
}

async function applyOneObservationEdit(
  client: PoolClient,
  batchId: string,
  change: Exclude<ObservationChange, { kind: 'observation_same_item' }>,
  nextRevision: string,
) {
  const revision = BigInt(nextRevision)
  if (change.kind === 'observation') {
    const page = change.page ?? 1
    await requireEvidenceRegion(client, batchId, change.evidence_version_id, page, change.region)
    let id: string = randomUUID()
    let from: string | null = null
    if (change.observation_id) {
      const row = await lockActiveObservation(client, batchId, change.observation_id)
      if (row.evidenceVersionId !== change.evidence_version_id) {
        fail('observation_version_mismatch', 400)
      }
      id = row.id
      from = row.lotId
      await retainCorrection(
        client,
        batchId,
        row.id,
        { readings: row.readings, region: row.region, count: row.visibleCount },
        {
          readings: change.readings ?? row.readings,
          region: change.region,
          count: change.visible_count !== undefined ? change.visible_count : row.visibleCount,
        },
        revision,
      )
      await updateEvidenceObservation(client, id, {
        region: change.region,
        ...(change.readings ? { readings: change.readings } : {}),
        ...(change.visible_count !== undefined ? { visibleCount: change.visible_count } : {}),
        operatorEdited: true,
        revision,
      })
      if (from) {
        await markLotEdited(client, from, revision)
        // The lot used the reading the operator corrected, so the lead session looks again.
        await setReexamine(client, from, true)
        await recordReexamine(client, batchId, from, revision, 'observation_edited', id)
      }
    } else {
      await insertEvidenceObservation(client, {
        id,
        batchId,
        evidenceVersionId: change.evidence_version_id,
        page,
        region: change.region,
        readings: change.readings ?? { markings: [] },
        visibleCount: change.visible_count ?? null,
        origin: 'operator',
        operatorEdited: true,
        revision,
      })
    }
    if (change.lot_id !== undefined) {
      const now = await observationsShown(client, batchId)
      const row = await lockActiveObservation(client, batchId, id)
      await moveRegion(client, batchId, row, change.lot_id, now, revision)
    }
    return
  }
  if (change.kind === 'observation_move') {
    const row = await lockActiveObservation(client, batchId, change.observation_id)
    const now = await observationsShown(client, batchId)
    requireShown(now, row.id, change.shown)
    await moveRegion(client, batchId, row, change.lot_id, now, revision)
    return
  }
  if ('lot_id' in change && change.lot_id) {
    const members = await selectMembership(client, batchId, change.lot_id, change.observation_id)
    if (members[0]?.status !== 'suggested') {
      fail('suggestion_not_found', 404)
    }
    if (change.decision === 'dismiss') {
      await deleteMembership(client, change.lot_id, change.observation_id)
      return
    }
    const row = await lockActiveObservation(client, batchId, change.observation_id)
    const now = await observationsShown(client, batchId)
    requireShown(now, row.id, change.shown)
    await moveRegion(client, batchId, row, change.lot_id, now, revision)
    return
  }
  const suggestions = await lockSuggestedObservation(client, batchId, change.observation_id)
  const suggestion = suggestions[0] ?? fail('suggestion_not_found', 404)
  if (change.decision === 'accept') {
    // The edited observation keeps its ID and memberships and takes the suggested content.
    // TODO(#1294): a confidence the suggestion adds counts as a changed reading.
    const target = await lockActiveObservation(client, batchId, suggestion.supersedesObservationId!)
    await retainCorrection(
      client,
      batchId,
      target.id,
      { readings: target.readings, region: target.region, count: target.visibleCount },
      { readings: suggestion.readings, region: suggestion.region, count: suggestion.visibleCount },
      revision,
    )
    await updateEvidenceObservation(client, target.id, {
      region: suggestion.region,
      readings: suggestion.readings,
      visibleCount: suggestion.visibleCount,
      operatorEdited: true,
      revision,
    })
    if (target.lotId) {
      await markLotEdited(client, target.lotId, revision)
    }
  }
  await deleteEvidenceObservation(client, suggestion.id)
}

/** Active observations of a lot, for operator split and merge. */
export async function activeObservationIds(client: PoolClient, batchId: string, lotId: string) {
  const rows = await selectActiveMemberIds(client, batchId, lotId)
  return rows.map((row) => row.id)
}

/**
 * Refuses a split that leaves out an observation the lot shows, such as one whose photo was restored
 * since the operator chose where each goes. One that names none leaves them all on the lot it splits.
 */
export async function requireEachPlaced(
  client: PoolClient,
  batchId: string,
  lotId: string,
  placed: readonly string[],
) {
  if (!placed.length) {
    return
  }
  const now = await observationsShown(client, batchId)
  if (now.some((item) => item.lot_id === lotId && !placed.includes(item.id))) {
    fail('region_changed', 409)
  }
}

/**
 * Operator split or merge: the observations move with the physical items and become edited. Those on
 * removed photos go with the one their group is shown under, unless the command places them itself.
 */
export async function moveObservationsByOperator(
  client: PoolClient,
  batchId: string,
  observationIds: readonly string[],
  from: string,
  to: string,
  nextRevision: string,
  /** Every observation the command names, in whichever lot it puts them. */
  placed: readonly string[] = observationIds,
) {
  if (!observationIds.length) {
    return
  }
  const revision = BigInt(nextRevision)
  const now = await observationsShown(client, batchId)
  const moving = [...observationIds]
  for (const observationId of observationIds) {
    const row = await lockActiveObservation(client, batchId, observationId)
    const along = await hiddenWith(client, batchId, row, now)
    moving.push(...along.filter((id) => !placed.includes(id)))
  }
  for (const observationId of moving) {
    const row = await lockActiveObservation(client, batchId, observationId)
    if (row.lotId !== from) {
      fail('observation_not_in_lot', 409)
    }
    await updateEvidenceObservation(client, observationId, { operatorEdited: true, revision })
    await moveByOperator(client, batchId, observationId, from, to, revision)
  }
  await requireLotRoom(client, to)
  // After every move, so a marked pair that moves together keeps its mark.
  await dropBrokenSameItems(client, batchId)
}
