import { clock } from '#/time/clock.ts'
import { selectStreamHead } from '#/db/stream.repository.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Pool, PoolClient } from 'pg'
import {
  deleteEditPublication,
  insertBatch,
  insertEditPublication,
  insertNote,
  insertRevision,
  insertSource,
  lockBatch,
  selectBatch,
  selectBatches,
  selectNotes,
  selectSource,
  setBatchRevision,
  setBatchTitle,
  updateBatchTitleAndArchive,
} from './batch.repository.ts'
import { insertStream } from '#/db/stream.repository.ts'
import { insertInstruction } from './instructions.repository.ts'
import { selectRetiredLotIds } from './lot-history.repository.ts'
import {
  excludeLot,
  includeLot,
  insertLot,
  selectContributionKey,
  selectLinkedLots,
  selectLots,
  setBatchLotPart,
  setLotPart,
} from './lots.repository.ts'
import {
  countObservations,
  insertObservation,
  selectObservations,
  selectReferencedObservation,
} from './observations.repository.ts'
import { canReadMatches } from './privileges.repository.ts'
import { readsExecutorRuns } from './reads.service.ts'
import {
  insertFillConfirmation,
  insertSelection as insertSelectionRow,
  selectLatestSelection,
  selectLatestSelections,
} from './selections.repository.ts'
import {
  insertPart,
  insertSubject,
  lockSubjects,
  reviseSubject,
  selectSubjects,
  touchBatchSubject,
  touchSubject,
} from './subjects.repository.ts'
import {
  RecordEditError,
  applyRecordChange,
  editedManufacturer,
  isDraftReference,
  companiesNamed,
  partSpecSupplierDraftId,
  pkOf,
  referenceKey,
  conforms,
  validate,
  validParameterFillValue,
  type CaptureEditDto,
  type FieldAnswerDto,
  type CompanyPartChoiceDto,
  type FieldBasisDto,
  type ConfirmFillChangeDto,
  type ConfirmLocationChangeDto,
  type CaptureLotContextDto,
  type CaptureLotStockDto,
  type CaptureListQueryDto,
  type CaptureBatchSettingsChangeDto,
  type CaptureSnapshotDto,
  type CaptureObservationDto,
  type CaptureCreationNoticeDto,
  emptySettingsIntent,
  savedBatchSettings,
  settingsAfter,
  type BatchSettingsState,
} from '@invimport/contracts'
import { requireCurrentTargetContext } from './target-context.service.ts'
import type { CreationDefaults } from './batch-defaults.service.ts'
import { canonical, canonicalRecord, DecodeError } from '@invimport/contracts/json'
import {
  CaptureFailed,
  CompanyAmbiguousError,
  fail,
  failDamaged,
  type CaptureBinding,
} from './model.ts'
import { allAnswered, transaction } from '#/db/database.ts'
import type { AnsweredFields } from '#/processing/value-notices.ts'
import { validatePartSpec, PartSpecError } from './part-spec.ts'
import { populatedValue, validChangedValue } from '#/inventory/parameter-values.ts'
import { chooseBoughtAs } from './bought-as.service.ts'
import { applyCatalogueDraftChange, readCatalogueDrafts } from './catalogue-drafts.service.ts'
import {
  companyPartChoices,
  confirmCompanyPart,
  requireLotTarget,
  snapshotTargets,
} from './existing-part-choices.service.ts'
import { readCaptureContexts, retainCaptureContext } from './context.service.ts'
import { applyGroupLocation, readGroupLocations } from './locations.service.ts'
import {
  applyBatchSettingsIntent,
  readReferenceDrafts,
  readSettingNotes,
  readSettingsIntent,
} from './settings-intent.service.ts'
import { appendEvent, idempotent, retainedResponse, sha256 } from '#/db/authority.ts'
import { readEvidenceObservations } from './evidence-observation-read.service.ts'
import {
  applyLotStockEdit,
  applyStockDefaults,
  retainLotStock,
  requireStockCurrency,
  stockDetailsFrom,
} from './stock-details.service.ts'
import {
  applyObservationEdit,
  type LaterNotice,
  currentLotItemCount,
  followItemCountEstimate,
  markLotEdited,
  observationLot,
} from './evidence-observations.service.ts'

type Binding = CaptureBinding
type Batch = {
  id: string
  source_id: string
  actor_id: string
  target_id: string
  target_context_id: string
  title: string
  revision: string
  archived: boolean
  stream_id: string
  updated_at: Date
  creation_notices: CaptureCreationNoticeDto[] | null
}
type Subject = { id: string; label: string; revision: string; kind: 'lot' | 'part' }
type Selection =
  | CaptureSnapshotDto['lots'][number]['location']
  | CaptureSnapshotDto['lots'][number]['quantity']
  | CaptureSnapshotDto['parts'][number]['choice']
const unset = { mode: 'unset' } as const
const inherit = { mode: 'inherit' } as const

/** The most InvenTree records one batch keeps a read of. */
export const OBSERVATION_CAPACITY = 100

/** Every lookup is actor AND fixed target/context scoped, including archived reads. */
/** A batch's retained inventory read observations, oldest first, as the snapshot carries them. */
async function batchObservations(client: PoolClient, batchId: string) {
  const rows = await selectObservations(client, batchId)
  return rows.map(({ mapping, path, structural, ...row }) => ({
    ...row,
    ...(mapping ? { mapping } : {}),
    ...(path ? { path } : {}),
    ...(structural === null ? {} : { structural }),
    observed_at: row.observed_at.toISOString(),
  }))
}

/**
 * A batch's read observations alone, in one query after its scope check, for readers that need
 * only them; each is checked as the snapshot would check it.
 */
export async function observationsInTransaction(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
): Promise<CaptureObservationDto[]> {
  await batch(client, config, batchId)
  const observations = await batchObservations(client, batchId)
  for (const observation of observations) {
    validate('CaptureObservation', observation)
  }
  return observations as CaptureObservationDto[]
}

async function batch(
  client: PoolClient,
  config: Binding,
  id: string,
  lock = false,
): Promise<Batch> {
  const rows = await (lock ? lockBatch(client, config, id) : selectBatch(client, config, id))
  return rows[0] ?? fail('not_found', 404)
}

const summary = (b: Batch) => ({
  id: b.id,
  source_id: b.source_id,
  title: b.title,
  revision: b.revision,
  archived: b.archived,
  updated_at: b.updated_at.toISOString(),
})

async function snapshot(
  client: PoolClient,
  config: Binding,
  id: string,
  /** The batch's row, when this transaction has just read it. */
  known?: Batch,
): Promise<CaptureSnapshotDto> {
  const b = known ?? (await batch(client, config, id))
  // Sent together, since none needs another's answer.
  const [
    subjects,
    selections,
    lots,
    retiredRows,
    notes,
    observations,
    streamRows,
    context,
    settingsIntent,
    settingNotes,
    referenceDrafts,
    catalogueDrafts,
    groupLocations,
    evidence,
  ] = await allAnswered([
    selectSubjects(client, id),
    selectLatestSelections(client, id),
    selectLots(client, id),
    selectRetiredLotIds(client, id),
    selectNotes(client, id),
    batchObservations(client, id),
    selectStreamHead(client, b.stream_id),
    readCaptureContexts(client, id),
    readSettingsIntent(client, id),
    readSettingNotes(client, id),
    readReferenceDrafts(client, id),
    readCatalogueDrafts(client, id),
    readGroupLocations(client, id),
    readEvidenceObservations(client, id),
  ])
  const retiredLots = new Set(retiredRows.map((row) => row.lot_id))
  const cursor = streamRows[0].head.toString()

  const value = (subject: string | null, field: string, fallback: Selection) =>
    selections.find((s) => s.subject_id === subject && s.field === field)?.value ?? fallback

  // A Part location is present only when set or cleared; Processing leaves it out of its inputs.
  const partLocation = (location: Selection) =>
    location.mode === 'set' || location.mode === 'clear' ? { location } : {}

  const result = {
    ...summary(b),
    context,
    settings_intent: settingsIntent ?? null,
    setting_notes: settingNotes,
    reference_drafts: referenceDrafts,
    catalogue_drafts: catalogueDrafts,
    creation_notices: b.creation_notices ?? [],
    group_locations: groupLocations,
    actor_id: b.actor_id,
    target_context_id: b.target_context_id,
    defaults: {
      location: value(null, 'location', unset),
    },
    parts: subjects
      .filter((s) => s.kind === 'part')
      .map((s) => ({
        id: s.id,
        label: s.label,
        revision: s.revision,
        choice: value(s.id, 'choice', unset),
        ...partLocation(value(s.id, 'location', unset) as Selection),
      })),
    lots: lots.map((l) => {
      const s = subjects.find((s) => s.id === l.id)!
      const {
        origin,
        agent_session_id,
        operator_edited,
        reexamine,
        excluded_reason,
        excluded_at,
        formed_at,
        estimated_quantity,
        quantity_basis,
        observation_set_version,
        ...lot
      } = l
      // A trigger sets it on every insert, but a lot from before the column has none.
      if (!formed_at) {
        throw new DecodeError('lot_formed_at_missing')
      }
      // Absence means something for the optional fields: no exclusion, and no estimate to clear.
      const forming = {
        origin,
        agent_session_id,
        operator_edited: operator_edited && origin === 'agent',
        reexamine,
        ...(excluded_reason && excluded_at
          ? { excluded: { reason: excluded_reason, at: excluded_at.toISOString() } }
          : {}),
        formed_at: formed_at.toISOString(),
        ...(estimated_quantity ? { estimated_quantity } : {}),
        ...(quantity_basis ? { quantity_basis } : {}),
        evidence_observation_ids: evidence.activeByLot.get(l.id) ?? [],
        observation_set_version:
          observation_set_version > 0n ? observation_set_version.toString() : null,
      }
      return {
        ...lot,
        ...forming,
        label: s.label,
        revision: s.revision,
        quantity: value(l.id, 'quantity', inherit),
        location: value(l.id, 'location', inherit),
        retired: retiredLots.has(l.id),
      }
    }),
    notes: notes.map((n) => ({ ...n, created_at: n.created_at.toISOString(), producer: 'human' })),
    stock: stockDetailsFrom(selections),
    evidence_observations: evidence.observations,
    observations,
    cursor: { stream_id: b.stream_id, sequence: cursor },
  }
  validate('CaptureSnapshot', result)
  if (Buffer.byteLength(canonicalRecord(result)) > 245760) {
    fail('capture_capacity', 409)
  }
  // The complete runtime DTO check above is the narrowing boundary for SQL JSONB.
  return result as CaptureSnapshotDto
}

async function retainRevision(c: PoolClient, b: Batch, payload: unknown, publish = true) {
  const bytes = Buffer.from(canonicalRecord(payload))
  await insertRevision(c, {
    batchId: b.id,
    revision: b.revision,
    actorId: b.actor_id,
    commandBytes: bytes,
    commandDigest: sha256(bytes),
  })
  if (publish) {
    await appendEvent(c, b.stream_id, 'capture_changed', { batch_id: b.id, revision: b.revision })
  }
}

async function note(c: PoolClient, b: Batch, subject: string | null, text: string) {
  await insertNote(c, { batchId: b.id, subjectId: subject, text, actorId: b.actor_id })
}

/** A batch the caller may use, without its contents. */
export interface ScopedBatch {
  archived: boolean
  sourceId: string
  originalSourceKey: string
  streamId: string
}

/**
 * Checks that the batch is in the caller's scope with its native source intact, and locks it when
 * asked. For a caller that needs only that: `captureInTransaction` also reads every capture table.
 * The original key is derived only from retained native lineage, never caller aliases.
 */
export async function scopedBatchInTransaction(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  lock = false,
): Promise<ScopedBatch> {
  return scopeOf(await batchWithSource(client, config, batchId, lock))
}

async function batchWithSource(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  lock: boolean,
): Promise<Batch> {
  const retained = await batch(client, config, batchId, lock)
  const sourceResult = await selectSource(client, retained.source_id)
  const source = sourceResult[0]
  if (
    !source ||
    source.namespace_key !== `native_batch:${retained.source_id}` ||
    source.created_by !== retained.actor_id
  ) {
    failDamaged('native_source_binding_invalid')
  }
  return retained
}

const scopeOf = (retained: Batch): ScopedBatch => ({
  archived: retained.archived,
  sourceId: retained.source_id,
  originalSourceKey: retained.source_id,
  streamId: retained.stream_id,
})

/** Transaction-bound public capture seam. Callers acquire target/source locks first. */
export async function captureInTransaction(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  lock = false,
) {
  const retained = await batchWithSource(client, config, batchId, lock)
  const { sourceId, originalSourceKey, streamId } = scopeOf(retained)
  return {
    snapshot: await snapshot(client, config, batchId, retained),
    sourceId,
    originalSourceKey,
    streamId,
  }
}

async function lockCaptureSubjectHeads(client: PoolClient, batchId: string): Promise<Subject[]> {
  return lockSubjects(client, batchId)
}

/** Lock live capture facts before media or job locks without opening an edit/publication lifecycle. */
export async function lockCaptureForInputs(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  expectedRevision?: string,
) {
  const capture = await captureInTransaction(client, config, batchId, true)
  if (capture.snapshot.archived) {
    fail('batch_archived', 409)
  }
  if (expectedRevision !== undefined && capture.snapshot.revision !== expectedRevision) {
    fail('revision_conflict', 412)
  }
  await lockCaptureSubjectHeads(client, batchId)
  return capture
}

/** Archived work may settle its exact held lane; this seam grants no capture edit capability. */
export async function lockCaptureForInputSettlement(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
) {
  const capture = await captureInTransaction(client, config, batchId, true)
  await lockCaptureSubjectHeads(client, batchId)
  return capture
}

type SelectionField = 'quantity' | 'location' | 'choice'

/** Omission is not unset, unknown, clear or inherit; references must match a retained observation. */
async function insertSelection(
  c: PoolClient,
  b: Batch,
  subjectId: string | null,
  field: SelectionField,
  value: Selection | undefined,
  version: string,
  /** Observations already read in this transaction, so a record edit reads them once. */
  known?: readonly CaptureObservationDto[],
) {
  if (value === undefined) {
    return
  }
  if (value.mode === 'create') {
    if (field !== 'choice') {
      fail('invalid_part_creation')
    }
    const observations =
      known ??
      (await observationsInTransaction(
        c,
        { actorId: b.actor_id, targetId: b.target_id, targetContextId: b.target_context_id },
        b.id,
      ))
    try {
      validatePartSpec(
        value.spec,
        b.target_context_id,
        observations,
        await readCatalogueDrafts(c, b.id),
        { reference_drafts: await readReferenceDrafts(c, b.id) },
      )
    } catch (error) {
      if (error instanceof PartSpecError) {
        fail(error.code)
      }
      throw error
    }
  }
  let observation: string | null = null
  if (value.mode === 'set' && field !== 'quantity') {
    if (typeof value.value !== 'object' || value.value === null) {
      fail('invalid_reference')
    }
    const ref = value.value
    if (
      ref.model !== (field === 'choice' ? 'part' : 'location') ||
      ref.target_context_id !== b.target_context_id
    ) {
      fail('invalid_reference')
    }
    const found = await selectReferencedObservation(c, {
      batchId: b.id,
      observationId: ref.observation_id,
      targetId: b.target_id,
      targetContextId: ref.target_context_id,
      model: ref.model,
      pk: ref.pk,
    })
    if (!found.length) {
      fail('invalid_reference')
    }
    observation = ref.observation_id
  }
  await insertSelectionRow(c, {
    batchId: b.id,
    subjectId,
    field,
    version,
    value,
    observationId: observation,
    actorId: b.actor_id,
  })
}

/**
 * A fill or replaced value says which confirmed value it was made from, as a record edit does. A
 * parameter has one confirmation, whichever of the two it is.
 */
async function requireFillBase(c: PoolClient, b: Batch, change: ConfirmFillChangeDto) {
  if (change.base === undefined) {
    fail('record_base_missing', 422)
  }
  // Loaded on use: records reads Processing, which depends on capture.
  const { parameterConfirmations } = await import('#/records/fills.service.ts')
  const confirmed = (await parameterConfirmations(c, b.id, [change.lot_id])).find(
    (item) => item.part_pk === change.part_pk && item.template_pk === change.template_pk,
  )
  const saved = confirmed?.value ?? null
  if (change.base !== saved && change.value !== saved) {
    fail('record_field_changed', 409)
  }
}

/**
 * A value may be filled only where the lot's Match decision fills that Part and found it missing.
 */
async function requireFillTarget(c: PoolClient, change: ConfirmFillChangeDto) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { fillTargetOf } = await import('#/processing/match/read.service.ts')
  const privilege = await canReadMatches(c)
  const target = privilege.rows[0]?.match ? await fillTargetOf(c, change.lot_id) : undefined
  if (!target || target.partPk !== change.part_pk) {
    fail('fill_not_decided', 409)
  }
  if (change.value !== null && !target.missingTemplates.includes(change.template_pk)) {
    fail('fill_template_not_missing', 409)
  }
}

/**
 * Confirms or clears a key parameter of a lot's existing Part: a fill of an empty one, or with
 * `expected` a value replacing the one shown there. A value taken from a proposal must be that
 * proposal's value for the template, from the lot's current Research.
 */
async function confirmFill(
  c: PoolClient,
  b: Batch,
  change: ConfirmFillChangeDto,
  revision: string,
) {
  const { expected, value } = change
  const valid = expected ? validChangedValue(value) : validParameterFillValue(value)
  if (value !== null && !valid) {
    fail('invalid_parameter_fill', 422)
  }
  if (expected) {
    if (!populatedValue(expected.data) || expected.data === value) {
      fail('parameter_not_changed', 422)
    }
    await requireLotTarget(c, b.id, change)
  } else {
    await requireFillTarget(c, change)
  }
  if (change.source.kind === 'proposal') {
    if (change.value === null) {
      fail('fill_source_mismatch', 409)
    }
    // Loaded on use: records reads Processing, which depends on capture.
    const { proposalBacksFill } = await import('#/records/fills.service.ts')
    const backed = await proposalBacksFill(c, b.id, {
      lotId: change.lot_id,
      proposalId: change.source.proposal_id,
      templatePk: change.template_pk,
      value: change.value,
    })
    if (!backed) {
      fail('fill_source_mismatch', 409)
    }
  }
  await requireFillBase(c, b, change)
  await insertFillConfirmation(c, {
    batchId: b.id,
    lotId: change.lot_id,
    partPk: change.part_pk,
    templatePk: change.template_pk,
    value: change.value,
    expected: expected ?? null,
    sourceKind: change.source.kind,
    sourceProposalId: change.source.kind === 'proposal' ? change.source.proposal_id : null,
    revision,
    actorId: b.actor_id,
  })
}

/**
 * A location confirmed from a proposal must still be proposed: the lot's Match decision in force
 * targets that Part, whose stock is there. A Review panel opened before a rebind can't save it.
 */
async function requireLocationProposal(c: PoolClient, change: ConfirmLocationChangeDto) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { locationProposalOf } = await import('#/processing/match/read.service.ts')
  const privilege = await canReadMatches(c)
  const proposal = privilege.rows[0]?.match ? await locationProposalOf(c, change.lot_id) : undefined
  const proposed =
    proposal !== undefined &&
    proposal.partPk === change.part_pk &&
    proposal.locationPks.includes(change.location.pk)
  if (!proposed) {
    fail('location_proposal_stale', 409)
  }
}

/** Applies the edit, and gives the notices to send once the values it changed are told. */
async function applyLockedCaptureEdit(
  c: PoolClient,
  b: Batch,
  subjects: Subject[],
  input: CaptureEditDto,
): Promise<LaterNotice[]> {
  const later: LaterNotice[] = []
  const id = b.id
  const change = input.change
  if (b.archived && !(change.kind === 'batch' && change.archived === false)) {
    fail('batch_archived', 409)
  }

  const subject = (subjectId: string, kind?: Subject['kind']) =>
    subjects.find((s) => s.id === subjectId && (!kind || s.kind === kind)) ??
    fail('subject_not_found', 404)

  const retiredResult = await selectRetiredLotIds(c, id)
  const retired = new Set(retiredResult.map((row) => row.lot_id))
  let editedSubject: string | null = null
  if (change.kind === 'lot') {
    editedSubject = change.id
  } else if (change.kind === 'lot_exclusion') {
    editedSubject = change.lot_id
  } else if (change.kind === 'note') {
    editedSubject = change.subject_id
  }
  if (editedSubject !== null && retired.has(editedSubject)) {
    fail('lot_retired', 409)
  }

  const checkPart = (partId: string | null) => {
    if (partId !== null) {
      subject(partId, 'part')
    }
  }

  const nextRevision = (BigInt(b.revision) + 1n).toString()

  const select = (subjectId: string, field: SelectionField, value: Selection | undefined) =>
    insertSelection(c, b, subjectId, field, value, nextRevision)

  const owner = { batchId: id, actorId: b.actor_id }

  const retainContext = (subjectId: string, value: CaptureLotContextDto) =>
    retainCaptureContext(
      c,
      {
        batchId: id,
        actorId: b.actor_id,
        targetId: b.target_id,
        targetContextId: b.target_context_id,
      },
      subjectId,
      nextRevision,
      value,
    )

  switch (change.kind) {
    case 'batch_settings':
      await applyBatchSettingsChange(c, b, change, nextRevision)
      break
    case 'batch':
      await updateBatchTitleAndArchive(c, id, {
        title: change.title ?? null,
        archived: change.archived ?? null,
      })
      break
    case 'add_part':
    case 'add_lot': {
      if (subjects.length >= 100) {
        fail('capture_capacity', 409)
      }
      const sid = randomUUID()
      const kind = change.kind === 'add_part' ? 'part' : 'lot'
      await insertSubject(c, { batchId: id, id: sid, kind, label: change.label })
      if (change.kind === 'add_part') {
        await insertPart(c, id, sid)
      } else {
        checkPart(change.part_subject_id)
        await insertLot(c, {
          batchId: id,
          id: sid,
          sourceId: b.source_id,
          contributionKey: randomUUID(),
          partSubjectId: change.part_subject_id,
        })
        await note(c, b, sid, change.note)
      }
      break
    }
    case 'start_part': {
      // Confirming a proposed Part: a new Part subject with its first spec, linked to lots that
      // have none, in one revision.
      if (subjects.length >= 100) {
        fail('capture_capacity', 409)
      }
      for (const lotId of change.lot_ids) {
        subject(lotId, 'lot')
        if (retired.has(lotId)) {
          fail('lot_retired', 409)
        }
      }
      // A lot that has a Part is decided through the Part editor, not by starting another.
      const linked = await selectLinkedLots(c, change.lot_ids)
      if (linked.length) {
        fail('lot_has_part', 409)
      }
      const partId = randomUUID()
      await insertSubject(c, { batchId: id, id: partId, kind: 'part', label: change.label })
      await insertPart(c, id, partId)
      await select(partId, 'choice', { mode: 'create', spec: change.spec })
      for (const lotId of [...change.lot_ids].sort()) {
        await markLotEdited(c, lotId, BigInt(nextRevision))
        await setLotPart(c, lotId, partId)
        await touchSubject(c, lotId)
      }
      break
    }
    case 'confirm_fill':
      subject(change.lot_id, 'lot')
      if (retired.has(change.lot_id)) {
        fail('lot_retired', 409)
      }
      await confirmFill(c, b, change, nextRevision)
      break
    case 'confirm_company_part':
      subject(change.lot_id, 'lot')
      if (retired.has(change.lot_id)) {
        fail('lot_retired', 409)
      }
      await confirmCompanyPart(
        c,
        { ...owner, targetContextId: b.target_context_id },
        change,
        nextRevision,
      )
      break
    case 'choose_bought_as':
      subject(change.lot_id, 'lot')
      if (retired.has(change.lot_id)) {
        fail('lot_retired', 409)
      }
      if ('part_subject_id' in change.basis.part) {
        checkPart(change.basis.part.part_subject_id)
      }
      await chooseBoughtAs(c, owner, change, nextRevision)
      break
    case 'confirm_location':
      subject(change.lot_id, 'lot')
      if (retired.has(change.lot_id)) {
        fail('lot_retired', 409)
      }
      await requireLocationProposal(c, change)
      await markLotEdited(c, change.lot_id, BigInt(nextRevision))
      await select(change.lot_id, 'location', { mode: 'set', value: change.location })
      await touchSubject(c, change.lot_id)
      break
    case 'lot':
      subject(change.id, 'lot')
      // Any operator change to a lot, its stock details included, keeps the lead session to
      // suggestions for it, so the lead can't move observations away from the values set here.
      await markLotEdited(c, change.id, BigInt(nextRevision))
      if (change.part_subject_id !== undefined) {
        checkPart(change.part_subject_id)
        await setLotPart(c, change.id, change.part_subject_id)
      }
      if (change.context !== undefined) {
        await retainContext(change.id, change.context)
      }
      await select(change.id, 'quantity', change.quantity)
      await select(change.id, 'location', change.location)
      if (change.stock !== undefined) {
        await applyLotStockEdit(c, owner, change.id, change.stock, nextRevision)
      }
      await reviseSubject(c, change.id, change.label ?? null)
      break
    case 'lot_exclusion':
      subject(change.lot_id, 'lot')
      // A run may be importing the lot, or have imported it, so it can no longer be excluded.
      if (change.reason !== null) {
        const [lot] = await selectContributionKey(c, change.lot_id)
        if (await readsExecutorRuns(c)) {
          // Loaded on use: execution depends on capture, so capture must not import it eagerly.
          const { stockSourceHistory } = await import('#/execution/source.service.ts')
          const history = await stockSourceHistory(
            c,
            { targetId: b.target_id, sourceId: b.source_id, originalSourceKey: b.source_id },
            [lot.key],
          )
          if (history.lots.get(lot.key)?.live) {
            fail('lot_already_approved', 409)
          }
        }
      }
      if (change.reason === null) {
        await includeLot(c, change.lot_id)
      } else {
        await excludeLot(c, change.lot_id, change.reason)
      }
      break
    case 'part':
      subject(change.id, 'part')
      await select(change.id, 'choice', change.choice)
      await select(change.id, 'location', change.location)
      await reviseSubject(c, change.id, change.label ?? null)
      break
    case 'group_location':
      await applyGroupLocation(c, b, change.group_id, change.location, nextRevision)
      break
    case 'note':
      if (change.subject_id !== null) {
        subject(change.subject_id)
      }
      await note(c, b, change.subject_id, change.text)
      break
    case 'record':
      await applyRecordEdit(c, b, change, nextRevision)
      break
    case 'catalogue_draft':
      await applyCatalogueDraftEdit(c, b, change, nextRevision)
      break
    case 'observation':
    case 'observation_move':
    case 'observation_suggestion':
      await applyObservationEdit(c, id, change, nextRevision)
      break
    case 'observation_same_item': {
      const lotId = await observationLot(c, id, change.observation_id)
      const before = lotId ? await currentLotItemCount(c, id, lotId) : null
      const marked = await applyObservationEdit(c, id, change, nextRevision)
      if (lotId && before !== null) {
        // A quantity equal to the counts was taken from them, so it follows them; any other
        // quantity is the operator's own and stays.
        const after = await currentLotItemCount(c, id, lotId)
        const quantity = await lotQuantity(c, id, lotId)
        if (after && after !== before) {
          if (quantity.mode === 'set' && Number(quantity.value) === before) {
            const [from, to] = [String(before), String(after)]
            await select(lotId, 'quantity', { mode: 'set', value: to })
            const lot = { id: lotId, retired: retired.has(lotId) }
            later.push(() => quantityFollowedCount(c, id, lot, { from, to }, nextRevision))
          }
          await followItemCountEstimate(c, lotId, before, after)
        }
      }
      if (marked) {
        later.push(marked)
      }
      break
    }
  }
  const stockChanged =
    (change.kind === 'lot' && change.stock !== undefined) ||
    (change.kind === 'batch_settings' && change.stock_defaults !== undefined)
  if (stockChanged) {
    await requireStockCurrency(c, id, retired)
  }
  b.revision = nextRevision
  await setBatchRevision(c, id, b.revision)
  await retainRevision(c, b, input, false)
  return later
}

/**
 * A same-item mark moved the operator's quantity with the lot's count, so what relied on it is
 * stale and told, as after a quantity edit.
 */
async function quantityFollowedCount(
  client: PoolClient,
  batchId: string,
  lot: { id: string; retired: boolean },
  { from, to }: { from: string; to: string },
  revision: string,
) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { fieldsSuperseded } = await import('#/processing/currentness.service.ts')
  await fieldsSuperseded(client, {
    batchId,
    subjectId: lot.id,
    fields: ['quantity'],
    reason: 'operator_correction',
    message: "This lot's quantity followed its count when the operator marked the same item.",
    key: `same-item-quantity:${revision}:${lot.id}`,
    changes: [{ kind: 'field', subject_id: lot.id, field: 'quantity', from, to }],
    // No later step looks at a retired lot's outputs.
    changed: lot.retired ? [] : ['quantity'],
    context: { origin: { by: 'operator' }, briefRevision: revision },
  })
}

/** The quantity given on a lot; `inherit` when none was. */
async function lotQuantity(c: PoolClient, batchId: string, lotId: string): Promise<Selection> {
  const rows = await selectLatestSelection(c, batchId, lotId, 'quantity')
  return (rows[0]?.value as Selection | undefined) ?? inherit
}

type RecordChange = Extract<CaptureEditDto['change'], { kind: 'record' }>

/** One record edit rewrites every affected Part's spec as a new choice version, in one revision. */
async function applyRecordEdit(
  c: PoolClient,
  b: Batch,
  change: RecordChange,
  nextRevision: string,
) {
  const current = await snapshot(
    c,
    { actorId: b.actor_id, targetId: b.target_id, targetContextId: b.target_context_id },
    b.id,
  )
  let specs
  try {
    specs = applyRecordChange(current, change).specs
  } catch (error) {
    if (error instanceof RecordEditError) {
      // A field saved since the edit's read is a conflict to reload, not an invalid edit.
      fail(error.code, error.code === 'record_field_changed' ? 409 : 422)
    }
    throw error
  }
  for (const [partId, spec] of specs) {
    try {
      validate('CapturePartSpec', spec)
    } catch {
      fail('invalid_part_spec')
    }
    await insertSelection(
      c,
      b,
      partId,
      'choice',
      { mode: 'create', spec },
      nextRevision,
      current.observations,
    )
    await touchSubject(c, partId)
  }
}

type CatalogueDraftEdit = Extract<CaptureEditDto['change'], { kind: 'catalogue_draft' }>

/** What names the batch's drafts: its new Parts' specs, and the company parts chosen for others. */
async function draftUses(c: PoolClient, batchId: string, current: CaptureSnapshotDto) {
  const specs = current.parts.flatMap((part) =>
    part.choice.mode === 'create' ? [part.choice.spec] : [],
  )
  const retired = new Set((await selectRetiredLotIds(c, batchId)).map((row) => row.lot_id))
  const lotIds = current.lots.flatMap((lot) => (retired.has(lot.id) ? [] : [lot.id]))
  const chosen = await companyPartChoices(c, batchId, snapshotTargets(current, lotIds))
  const companyPartDraftIds = chosen.flatMap(({ choice }) =>
    isDraftReference(choice.company) ? [choice.company.draft_id] : [],
  )
  return { specs, companyPartDraftIds }
}

/** A draft change, and for a create the record edit that puts the new draft to use. */
async function applyCatalogueDraftEdit(
  c: PoolClient,
  b: Batch,
  change: CatalogueDraftEdit,
  nextRevision: string,
) {
  const current = await snapshot(
    c,
    { actorId: b.actor_id, targetId: b.target_id, targetContextId: b.target_context_id },
    b.id,
  )
  await applyCatalogueDraftChange(
    c,
    { batchId: b.id, actorId: b.actor_id, targetContextId: b.target_context_id },
    change,
    {
      observations: current.observations,
      ...(await draftUses(c, b.id, current)),
      supplierNames: current.reference_drafts.flatMap((draft) =>
        draft.kind === 'company' ? [draft.value.name] : [],
      ),
    },
    nextRevision,
  )
  if (change.op === 'create' && change.then) {
    await applyRecordEdit(c, b, change.then, nextRevision)
  }
}

type BatchSettingsChange = Extract<CaptureEditDto['change'], { kind: 'batch_settings' }>

/** The batch's settings once a save is applied, refused when a value it replaces has changed. */
function settingsSaved(batch: CaptureSnapshotDto, change: BatchSettingsChange) {
  const next = settingsAfter(savedBatchSettings(batch), change)
  return 'changed' in next ? fail('setting_changed', 412, next.changed) : next
}

/** Makes these the batch's settings: Default location selection here, the rest in its owner. */
async function applyBatchSettings(
  c: PoolClient,
  b: Batch,
  current: CaptureSnapshotDto,
  next: BatchSettingsState,
  nextRevision: string,
) {
  const { title, default_location: location } = next.settings
  await setBatchTitle(c, b.id, title)

  const selection: Selection = location.mode === 'draft' ? unset : location
  if (canonical(selection) !== canonical(current.defaults.location)) {
    await insertSelection(c, b, null, 'location', selection, nextRevision)
  }

  const batchContext = current.context.find((record) => record.subject_id === null)
  const { specs, companyPartDraftIds } = await draftUses(c, b.id, current)
  const namedByParts = new Set([
    ...specs.flatMap((spec) => partSpecSupplierDraftId(spec) ?? []),
    ...companyPartDraftIds,
  ])
  await applyBatchSettingsIntent(
    c,
    {
      batchId: b.id,
      actorId: b.actor_id,
      targetId: b.target_id,
      targetContextId: b.target_context_id,
    },
    next,
    { batchContext, namedByParts },
    nextRevision,
  )
}

async function applyBatchSettingsChange(
  c: PoolClient,
  b: Batch,
  change: BatchSettingsChange,
  nextRevision: string,
) {
  const current = await settingsSnapshot(c, b)
  const next = settingsSaved(current, change)
  if (change.stock_defaults !== undefined) {
    await applyStockDefaults(
      c,
      { batchId: b.id, actorId: b.actor_id },
      change.stock_defaults,
      nextRevision,
    )
  }
  await applyBatchSettings(c, b, current, next, nextRevision)
}

const settingsSnapshot = (c: PoolClient, b: Batch) =>
  snapshot(
    c,
    { actorId: b.actor_id, targetId: b.target_id, targetContextId: b.target_context_id },
    b.id,
  )

async function observeDefault(
  c: PoolClient,
  b: Batch,
  model: 'location' | 'company',
  record: { pk: string; name: string; path?: string | null },
  mapping: CaptureObservationDto['mapping'] | undefined,
) {
  const value = {
    id: randomUUID(),
    model,
    pk: record.pk,
    label: record.name,
    ...(mapping ? { mapping } : {}),
    ...(record.path ? { path: record.path } : {}),
    target_context_id: b.target_context_id,
    observed_at: clock.wallNow().toISOString(),
  }
  validate('CaptureObservation', value)
  await insertObservation(c, {
    id: value.id,
    batchId: b.id,
    targetId: b.target_id,
    targetContextId: b.target_context_id,
    model: value.model,
    pk: value.pk,
    label: value.label,
    observedAt: value.observed_at,
    mapping: mapping ?? null,
    path: record.path || null,
    structural: null,
  })
  return { observation_id: value.id, target_context_id: b.target_context_id, pk: record.pk }
}

/**
 * Copies the app-level defaults into a new batch's first revision through the same writes the
 * Batch settings pickers use, so the observations, selection, intent and context all agree.
 */
async function applyCreationDefaults(c: PoolClient, b: Batch, defaults: CreationDefaults) {
  const location = defaults.location
    ? {
        mode: 'set' as const,
        value: {
          ...(await observeDefault(c, b, 'location', defaults.location, undefined)),
          model: 'location' as const,
        },
      }
    : unset
  const supplier = defaults.supplier
    ? {
        mode: 'existing' as const,
        reference: {
          ...(await observeDefault(c, b, 'company', defaults.supplier, {
            kind: 'company',
            manufacturer: defaults.supplier.manufacturer,
            supplier: true,
          })),
          model: 'company' as const,
        },
      }
    : emptySettingsIntent().supplier.selection
  if (defaults.location || defaults.supplier || defaults.autoTags) {
    const current = await settingsSnapshot(c, b)
    const saved = savedBatchSettings(current)
    const settings = {
      ...saved.settings,
      default_location: location,
      supplier: { absent: false, selection: supplier },
      auto_tags: defaults.autoTags,
    }
    await applyBatchSettings(c, b, current, { ...saved, settings }, b.revision)
  }
  if (defaults.instructions) {
    await insertInstruction(c, {
      batchId: b.id,
      groupId: null,
      version: BigInt(b.revision),
      text: defaults.instructions,
      actorId: b.actor_id,
    })
  }
}

export interface LockedCaptureEdit {
  /** Internal pre-publication facts. Use readPublished for a public response cursor. */
  snapshot: CaptureSnapshotDto
  streamId: string
  apply(input: CaptureEditDto): Promise<CaptureSnapshotDto>
  /**
   * Applies several edits under the one lock, each against the revision the previous produced, and
   * publishes once. A refusal of any edit rolls back with the caller's transaction. Several edits
   * may only set a lot's quantity or add a note, which change no batch state or subject list that a
   * later edit checks against.
   */
  applyInOrder(inputs: readonly CaptureEditDto[]): Promise<CaptureSnapshotDto>
  /**
   * Sends what the edit left until the values it changed are told, once: the first notice to make an
   * output stale is the one that says why, and only a value's says what the value is now.
   */
  tellLater(): Promise<void>
  publish(): Promise<void>
  readPublished(): Promise<CaptureSnapshotDto>
}

/**
 * An edit that leaves the batch's archive state and subject list as they were, so a later edit in
 * the same sequence is still checked against current facts: a note, or a lot's quantity alone.
 */
function sequenceSafeEdit(input: CaptureEditDto) {
  const { change } = input
  if (change.kind === 'note') {
    return true
  }
  if (change.kind !== 'lot') {
    return false
  }
  const changed = Object.keys(change).filter((key) => key !== 'kind' && key !== 'id')

  return changed.length === 1 && changed[0] === 'quantity'
}

/** Acquire all capture locks before a consumer locks processing jobs, attempts or questions. */
export async function lockCaptureForEdit(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  expectedRevision: string,
): Promise<LockedCaptureEdit> {
  const retained = await batch(client, config, batchId, true)
  if (retained.revision !== expectedRevision) {
    fail('revision_conflict', 412)
  }
  const subjects = await lockCaptureSubjectHeads(client, batchId)
  // TODO(#1663): a batch whose Capture can't be read can't be archived either.
  const initialSnapshot = await snapshot(client, config, batchId, retained)
  let phase: 'locked' | 'applied' | 'published' = 'locked'
  const publicationId = randomUUID()
  const later: LaterNotice[] = []

  const applyInOrder = async (inputs: readonly CaptureEditDto[]) => {
    if (phase !== 'locked') {
      fail('capture_edit_already_applied')
    }
    if (!inputs.length) {
      fail('capture_edit_required')
    }
    if (inputs.length > 1 && !inputs.every(sequenceSafeEdit)) {
      fail('capture_edit_sequence_unsupported')
    }
    for (const input of inputs) {
      // The edit is what the caller sent or built, so an invalid one is not damaged stored data.
      if (!conforms('CaptureEdit', input)) {
        throw new CaptureFailed('invalid_contract')
      }
      // Each edit names the revision the one before it produced; the first, the locked one.
      if (input.expected_revision !== retained.revision) {
        fail('revision_conflict', 412)
      }
      later.push(...(await applyLockedCaptureEdit(client, retained, subjects, input)))
    }
    await insertEditPublication(client, publicationId, batchId)
    phase = 'applied'
    return snapshot(client, config, batchId)
  }

  return {
    snapshot: initialSnapshot,
    streamId: retained.stream_id,

    apply: (input) => applyInOrder([input]),
    applyInOrder,

    async tellLater() {
      for (const tell of later.splice(0)) {
        await tell()
      }
    },

    async publish() {
      if (phase !== 'applied' || later.length) {
        fail('capture_edit_publication_order')
      }
      await appendEvent(client, retained.stream_id, 'capture_changed', {
        batch_id: batchId,
        revision: retained.revision,
      })
      await deleteEditPublication(client, publicationId)
      phase = 'published'
    },

    async readPublished() {
      if (phase !== 'published') {
        fail('capture_edit_publication_required')
      }
      return snapshot(client, config, batchId)
    },
  }
}

/** A locked agent write: the batch row is held until the caller's transaction ends. */
export interface AgentCaptureWrite {
  batchId: string
  sourceId: string
  revision: string
  nextRevision: string
  subjects: Subject[]
  /** Advances the batch revision, retains the command attributed to the session and publishes. */
  finish(payload: unknown, sessionId: string): Promise<string>
}

/**
 * Agent writes skip the batch-wide expected-revision check of operator edits: they lock the rows
 * they touch instead, so an unrelated operator edit does not make them stale (design D8).
 */
export async function lockCaptureForAgentWrite(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
): Promise<AgentCaptureWrite> {
  const retained = await batch(client, config, batchId, true)
  if (retained.archived) {
    fail('batch_archived', 409)
  }
  const subjects = await lockCaptureSubjectHeads(client, batchId)
  const nextRevision = (BigInt(retained.revision) + 1n).toString()
  return {
    batchId,
    sourceId: retained.source_id,
    revision: retained.revision,
    nextRevision,
    subjects,
    async finish(payload, sessionId) {
      await setBatchRevision(client, batchId, nextRevision)
      // The same projection and size check as operator edits: a write that would make the
      // batch unreadable is refused and rolls back.
      try {
        await snapshot(client, config, batchId)
      } catch (error) {
        // Only an over-limit projection is capacity; anything else stays an unexpected failure.
        // TODO(#696): decides on the error message; use a typed over-limit error.
        if (error instanceof Error && error.message === 'invalid_contract') {
          fail('capture_capacity', 409)
        }
        throw error
      }
      const bytes = Buffer.from(canonicalRecord(payload))
      await insertRevision(client, {
        batchId,
        revision: nextRevision,
        actorId: retained.actor_id,
        agentSessionId: sessionId,
        commandBytes: bytes,
        commandDigest: sha256(bytes),
      })
      await appendEvent(client, retained.stream_id, 'capture_changed', {
        batch_id: batchId,
        revision: nextRevision,
      })
      return nextRevision
    },
  }
}

/** Facts an operator command may change while it holds the batch and subject locks. */
export interface OperatorCommandScope {
  batchId: string
  sourceId: string
  actorId: string
  streamId: string
  nextRevision: string
  snapshot: CaptureSnapshotDto
  retiredLotIds: ReadonlySet<string>
  /** Every subject, including retired lots, counts toward the batch capacity. */
  subjectCount: number
  setSelection(
    subjectId: string,
    field: 'quantity' | 'location',
    value: Selection | undefined,
  ): Promise<void>
  addLot(label: string, partSubjectId: string | null): Promise<string>
  addPart(label: string): Promise<string>
  setContext(lotId: string, value: CaptureLotContextDto): Promise<void>
  /** Retains stock detail selections for a lot this command creates. */
  setStock(lotId: string, value: CaptureLotStockDto): Promise<void>
  setLotPart(lotId: string, partSubjectId: string | null): Promise<void>
  /** Chooses an InvenTree Part (or a draft) for a Part subject; references must be retained. */
  setPartChoice(
    partSubjectId: string,
    choice: CaptureSnapshotDto['parts'][number]['choice'],
  ): Promise<void>
  /** Retains a read observation, such as a Part found by Match's read, within the batch's bound. */
  retainObservation(observation: CaptureObservationDto): Promise<void>
  touchSubject(subjectId: string): Promise<void>
  /**
   * Bumps the batch revision, retains exact command bytes and publishes one event. `tell: false`
   * leaves relying sessions untold, for a caller that tells them itself; `publish: false` defers
   * the event to `publish()`, so a caller can take later locks before the stream head.
   */
  commit(
    command: unknown,
    options?: { tell?: boolean; publish?: boolean },
  ): Promise<CaptureSnapshotDto>
  publish(): Promise<void>
}

const MAX_CAPTURE_SUBJECTS = 100

/** Lock a batch for a T08 operator command with the same revision and archive rules as edits. */
/**
 * The ID of the `place`th lot or Part a command makes at a revision, in UUID form. Lots are read in ID
 * order, and a Part takes values from its first, so a preview and its apply must make the same ones.
 */
function madeSubjectId(batchId: string, revision: string, place: number) {
  const hex = sha256(JSON.stringify([batchId, revision, place])).toString('hex')
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

export async function lockCaptureForOperatorCommand(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  expectedRevision: string,
): Promise<OperatorCommandScope> {
  const retained = await batch(client, config, batchId, true)
  if (retained.revision !== expectedRevision) {
    fail('revision_conflict', 412)
  }
  if (retained.archived) {
    fail('batch_archived', 409)
  }
  const subjects = await lockCaptureSubjectHeads(client, batchId)
  const retiredResult = await selectRetiredLotIds(client, batchId)
  const nextRevision = (BigInt(retained.revision) + 1n).toString()
  let subjectCount = subjects.length
  let made = 0
  const initial = await snapshot(client, config, batchId, retained)

  async function addSubject(kind: 'lot' | 'part', label: string) {
    if (subjectCount >= MAX_CAPTURE_SUBJECTS) {
      fail('capture_capacity', 409)
    }
    made += 1
    const id = madeSubjectId(batchId, nextRevision, made)
    await insertSubject(client, { batchId, id, kind, label })
    subjectCount += 1
    return id
  }

  return {
    batchId,
    sourceId: retained.source_id,
    actorId: retained.actor_id,
    streamId: retained.stream_id,
    nextRevision,
    snapshot: initial,
    retiredLotIds: new Set(retiredResult.map((row) => row.lot_id)),
    get subjectCount() {
      return subjectCount
    },

    setSelection: (subjectId, field, value) =>
      insertSelection(client, retained, subjectId, field, value, nextRevision),

    async addLot(label, partSubjectId) {
      const id = await addSubject('lot', label)
      await insertLot(client, {
        batchId,
        id,
        sourceId: retained.source_id,
        contributionKey: randomUUID(),
        partSubjectId,
      })
      return id
    },

    async addPart(label) {
      const id = await addSubject('part', label)
      await insertPart(client, batchId, id)
      return id
    },

    setContext: (lotId, value) =>
      retainCaptureContext(
        client,
        {
          batchId,
          actorId: retained.actor_id,
          targetId: retained.target_id,
          targetContextId: retained.target_context_id,
        },
        lotId,
        nextRevision,
        value,
      ),

    setStock: (lotId, value) =>
      retainLotStock(client, { batchId, actorId: retained.actor_id }, lotId, value, nextRevision),

    async setLotPart(lotId, partSubjectId) {
      await setBatchLotPart(client, batchId, lotId, partSubjectId)
    },

    async touchSubject(subjectId) {
      await touchBatchSubject(client, batchId, subjectId)
      // Every operator command that changes a lot also keeps the lead session to suggestions.
      await markLotEdited(client, subjectId, BigInt(nextRevision))
    },

    async setPartChoice(partSubjectId, choice) {
      await insertSelection(client, retained, partSubjectId, 'choice', choice, nextRevision)
    },

    async retainObservation(observation) {
      const count = await countObservations(client, batchId)
      if (BigInt(count[0].count) >= BigInt(OBSERVATION_CAPACITY)) {
        fail('capture_capacity', 409)
      }
      await insertObservation(client, {
        id: observation.id,
        batchId,
        targetId: retained.target_id,
        targetContextId: retained.target_context_id,
        model: observation.model,
        pk: observation.pk,
        label: observation.label,
        observedAt: observation.observed_at,
        mapping: observation.mapping ?? null,
        path: observation.path ?? null,
        structural: observation.structural ?? null,
      })
    },

    async commit(command, { tell = true, publish = true } = {}) {
      retained.revision = nextRevision
      await setBatchRevision(client, batchId, nextRevision)
      // Notices take job locks, so they come before the revision takes the stream head.
      if (tell) {
        const applied = await snapshot(client, config, batchId)
        await tellValues(client, config, initial, applied)
        await tellChangedLots(client, batchId, initial, applied)
        await tellValues(client, config, initial, applied)
      }
      await retainRevision(client, retained, command, publish)
      return snapshot(client, config, batchId)
    },

    async publish() {
      await appendEvent(client, retained.stream_id, 'capture_changed', {
        batch_id: batchId,
        revision: retained.revision,
      })
    },
  }
}

/** A Part's choice as a revision names it: the InvenTree Part it selects, or its mode. */
function choiceText(choice: CaptureSnapshotDto['parts'][number]['choice'] | undefined) {
  if (!choice) {
    return null
  }
  const value = 'value' in choice ? (choice.value as { pk?: unknown } | undefined) : undefined
  if (value && typeof value.pk === 'string') {
    return `${choice.mode} ${value.pk}`
  }
  // A Part to create is named by what identifies it.
  const spec = 'spec' in choice ? (choice.spec as { mpn?: unknown; name?: unknown }) : undefined
  const named = [spec?.name, spec?.mpn].filter((item) => typeof item === 'string').join(' · ')
  return [...(named ? `${choice.mode} ${named}` : choice.mode)].slice(0, 512).join('')
}

/**
 * What of a Part choice identifies the Part: an existing Part's PK, or a draft's identifiers (its
 * MPN and maker, SKU and supplier, and its name only when it has neither).
 */
function identifyingChoice(choice: CaptureSnapshotDto['parts'][number]['choice'] | undefined) {
  if (!choice) {
    return null
  }
  if (choice.mode === 'set') {
    return { mode: 'set', pk: choice.value.pk }
  }
  if (choice.mode !== 'create') {
    return { mode: choice.mode }
  }
  const { manufacturer, supplier, name } = choice.spec
  return {
    mode: 'create',
    // An existing maker keeps its PK, so identities read before drafts existed are unchanged.
    manufacturer: manufacturer
      ? [pkOf(manufacturer.company) ?? referenceKey(manufacturer.company), manufacturer.mpn]
      : null,
    supplier: supplier
      ? [pkOf(supplier.company) ?? referenceKey(supplier.company), supplier.sku]
      : null,
    name: manufacturer || supplier ? null : name,
  }
}

/** Tells what relied on the identity of each lot linked to a Part whose choice changed. */
async function tellPartChoice(
  client: PoolClient,
  batchId: string,
  before: CaptureSnapshotDto,
  after: CaptureSnapshotDto,
  partId: string,
  key: string,
) {
  const was = before.parts.find((part) => part.id === partId)?.choice
  const now = after.parts.find((part) => part.id === partId)?.choice
  // Only what identifies the Part counts: a description, tags or parameters say nothing of it.
  if (canonicalRecord(identifyingChoice(was)) === canonicalRecord(identifyingChoice(now))) {
    return
  }
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { fieldsSuperseded } = await import('#/processing/currentness.service.ts')
  const { confirmsMergedIdentity } = await import('#/processing/match/correction.service.ts')
  for (const lot of after.lots.filter((item) => item.part_subject_id === partId)) {
    // Confirming what the lot's merged identity already says leaves Examine's identity standing.
    if (await confirmsMergedIdentity(client, after, lot)) {
      continue
    }
    await fieldsSuperseded(client, {
      batchId,
      subjectId: lot.id,
      fields: ['identity'],
      reason: 'operator_correction',
      message:
        "The operator chose a different Part for this lot's draft Part. The lot is held while Match checks it, and you are then told what to decide.",
      key: `part-choice:${key}:${lot.id}`,
      changes: [
        {
          kind: 'field',
          subject_id: partId,
          field: 'identity',
          from: choiceText(was),
          to: choiceText(now),
        },
      ],
      context: { origin: { by: 'operator' }, briefRevision: after.revision },
    })
  }
}

/** What an edit sent from a field's question answers: Review sends only the identity's as edits. */
const IDENTITY_FIELDS: AnsweredFields = ['mpn', 'manufacturer']

/** Tells the sessions whose values the operator replaced on the lots a write changed. */
async function tellValues(
  client: PoolClient,
  config: CaptureBinding,
  before: CaptureSnapshotDto,
  after: CaptureSnapshotDto,
  answered: AnsweredFields = [],
) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { valueNotices } = await import('#/processing/value-notices.service.ts')
  const { changedLots } = await import('#/processing/value-notices.ts')
  await valueNotices(client, config, {
    capture: after,
    lotIds: changedLots(before, after),
    origin: { by: 'operator' },
    answered,
  })
}

/**
 * A Review command that changed a lot's Part link or quantity, by moving lots or editing them in
 * bulk, reaches relying sessions as a lot edit does, naming the values before and after.
 */
async function tellChangedLots(
  client: PoolClient,
  batchId: string,
  before: CaptureSnapshotDto,
  after: CaptureSnapshotDto,
) {
  for (const part of after.parts) {
    await tellPartChoice(client, batchId, before, after, part.id, `review:${after.revision}`)
  }
  for (const lot of after.lots) {
    const was = before.lots.find((item) => item.id === lot.id)
    if (!was) {
      continue
    }
    const changes = lotCorrections(before, after, lot.id, {
      ...(was.part_subject_id !== lot.part_subject_id
        ? { part_subject_id: lot.part_subject_id }
        : {}),
      ...(quantityText(was.quantity) !== quantityText(lot.quantity)
        ? { quantity: lot.quantity }
        : {}),
    })
    if (!changes.length) {
      continue
    }
    const fields = changes.map((change) => (change.field === 'part' ? 'identity' : 'quantity'))
    // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
    const { fieldsSuperseded } = await import('#/processing/currentness.service.ts')
    await fieldsSuperseded(client, {
      batchId,
      subjectId: lot.id,
      fields,
      reason: 'operator_correction',
      message: `The operator changed this lot's ${fields.join(' and ')} in Review.`,
      key: `review:${after.revision}:${lot.id}`,
      changes,
      // No later step looks at a retired lot's outputs.
      changed: lot.retired ? [] : changedValues(changes),
      context: { origin: { by: 'operator' }, briefRevision: after.revision },
    })
  }
}

/** Capture has no dependency on execution SQL. Consumers use retained source/lot snapshots. */
type LotQuantity = CaptureSnapshotDto['lots'][number]['quantity']

/** A lot quantity as a revision names it: its value when set, otherwise its mode. */
export function quantityText(quantity: LotQuantity | undefined) {
  if (!quantity) {
    return null
  }
  return quantity.mode === 'set' ? quantity.value : quantity.mode
}

/**
 * The Part link and quantity a lot edit names, before and after, as a revision tells relying
 * sessions. Naming a field is a correction of it, as it has always been for earlier sessions.
 */
function lotCorrections(
  before: CaptureSnapshotDto,
  after: CaptureSnapshotDto,
  lotId: string,
  change: { part_subject_id?: string | null; quantity?: unknown },
) {
  const was = before.lots.find((lot) => lot.id === lotId)
  const now = after.lots.find((lot) => lot.id === lotId)
  const changes: {
    kind: 'field'
    subject_id: string
    field: 'part' | 'quantity'
    from: string | null
    to: string | null
  }[] = []
  if (change.part_subject_id !== undefined) {
    changes.push({
      kind: 'field',
      subject_id: lotId,
      field: 'part',
      from: was?.part_subject_id ?? null,
      to: now?.part_subject_id ?? null,
    })
  }
  if (change.quantity !== undefined) {
    changes.push({
      kind: 'field',
      subject_id: lotId,
      field: 'quantity',
      from: quantityText(was?.quantity),
      to: quantityText(now?.quantity),
    })
  }
  return changes
}

/** The values an output may rely on by reference that a correction names. */
const changedValues = (changes: ReturnType<typeof lotCorrections>) =>
  changes.some((change) => change.field === 'quantity') ? (['quantity'] as const) : []

/** What InvenTree showed of the order a settings save stops using. */
export interface LeftOrder {
  pk: string
  /** Cancelled or deleted there, so nothing more can go on it. */
  ended: boolean
}

/** Review's rules for the settings a purchase order is made with. */
export interface OrderSettingsHook {
  /** Reads the order the save would stop using, before anything is locked. Null when none was read. */
  before(batchId: string, change: CaptureBatchSettingsChangeDto): Promise<LeftOrder | null>
  /** Refuses a save the batch's order rules out. */
  allow(
    client: PoolClient,
    before: CaptureSnapshotDto,
    next: BatchSettingsState,
    left: LeftOrder | null,
  ): Promise<void>
}

/** Work another module does inside an operator's edit, before it publishes. */
export interface CaptureHooks {
  afterEdit(
    client: PoolClient,
    after: CaptureSnapshotDto,
    change: CaptureEditDto['change'],
  ): Promise<void>
  /**
   * Processing's check of a field answer under the capture lock: the change Review's Confirm sends
   * for it, or a `field_question_changed` refusal when the field's question is not the one answered.
   */
  fieldAnswerChange?(
    client: PoolClient,
    capture: CaptureSnapshotDto,
    input: FieldAnswerDto,
  ): Promise<CaptureEditDto['change']>
  /** Processing's check of an identity edit's `field_basis`, under the capture lock. */
  checkFieldBasis?(
    client: PoolClient,
    capture: CaptureSnapshotDto,
    fieldBasis: FieldBasisDto,
  ): Promise<void>
  /**
   * Records' check of an edit that confirms a proposed value, under the capture lock: refuses it as
   * `proposal_changed` unless the record still offers it.
   */
  checkProposed?(
    client: PoolClient,
    capture: CaptureSnapshotDto,
    change: CaptureEditDto['change'],
  ): Promise<void>
  /** Review's check that a save may change the batch's purchase order as it asks. */
  orderSettings: OrderSettingsHook
}

/**
 * Refuses a company that is not the one its name means, worked out under the lock: a page can hold
 * the batch without a company read since, as a read doesn't raise its revision.
 */
function checkNamedCompany(
  capture: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
  name: string,
  given: CompanyPartChoiceDto['company'] | undefined,
) {
  const named = companiesNamed(capture, role, name)
  if (named.length > 1) {
    throw new CompanyAmbiguousError(named.map(({ pk, label }) => ({ pk, name: label })))
  }
  const pk = given && !isDraftReference(given) ? given.pk : undefined
  if (pk !== named[0]?.pk) {
    // The page works the company out again on the batch as it is now.
    fail('revision_conflict', 412)
  }
}

/** What an observation's command key binds: the record asked for. */
const recordOf = ({ model, pk }: CaptureObservationDto) => ({ model, pk })

/** What a read says of its record. */
const readFacts = ({ label, mapping, path, structural }: CaptureObservationDto) => ({
  label,
  mapping: mapping ?? null,
  path: path ?? null,
  structural: structural ?? null,
})

/** The batch's latest observation of the same record, when it was read as it is now. */
function heldAsRead(held: readonly CaptureObservationDto[], read: CaptureObservationDto) {
  const last = held.findLast(
    ({ model, pk, target_context_id }) =>
      model === read.model && pk === read.pk && target_context_id === read.target_context_id,
  )

  return last && isDeepStrictEqual(readFacts(last), readFacts(read)) ? last : undefined
}

/** Saves the observations under the batch's lock, all of them or none, each under its own event. */
async function saveObservations(
  c: PoolClient,
  config: Binding,
  id: string,
  capacity: number,
  choose: () => Promise<readonly CaptureObservationDto[]>,
) {
  const b = await batch(c, config, id, true)
  if (b.archived) {
    fail('batch_archived', 409)
  }
  const observations = await choose()
  const count = await countObservations(c, id)
  if (
    observations.length > 0 &&
    BigInt(count[0].count) + BigInt(observations.length) > BigInt(capacity)
  ) {
    fail('capture_capacity', 409)
  }
  for (const observation of observations) {
    await insertObservation(c, {
      id: observation.id,
      batchId: id,
      targetId: b.target_id,
      targetContextId: b.target_context_id,
      model: observation.model,
      pk: observation.pk,
      label: observation.label,
      observedAt: observation.observed_at,
      mapping: observation.mapping ?? null,
      path: observation.path ?? null,
      structural: observation.structural ?? null,
    })
    await appendEvent(c, b.stream_id, 'capture_observation', {
      batch_id: id,
      observation_id: observation.id,
    })
  }
  await snapshot(c, config, id) // Enforce the same retained-response budget before publication.
}

export function captureService(pool: Pool, config: Binding, hooks?: CaptureHooks) {
  const command = (
    action: string,
    resource: string,
    key: string,
    payload: unknown,
    work: (c: PoolClient) => Promise<unknown>,
  ) => {
    // A retained key must not bypass current target/context scope after operator reconfiguration.
    const resourceKey = `${config.targetId}:${config.targetContextId}:${resource}`
    return transaction(pool, (c) =>
      idempotent(c, { actorId: config.actorId, action, resourceKey, key }, payload, () => work(c)),
    )
  }

  /**
   * An applied edit's effects: Part choices and corrections told, the hook run, then published. The
   * sessions whose values it replaced are told before those stale what they published, and after.
   */
  async function applyEdit(
    c: PoolClient,
    id: string,
    key: string,
    locked: LockedCaptureEdit,
    input: CaptureEditDto,
    answered: AnsweredFields = [],
  ) {
    if (input.field_basis) {
      if (!hooks?.checkFieldBasis) {
        fail('field_answers_unavailable', 409)
      }
      await hooks.checkFieldBasis(c, locked.snapshot, input.field_basis)
      const { manufacturer_name: name } = input.field_basis
      if (name !== null) {
        checkNamedCompany(locked.snapshot, 'manufacturer', name, editedManufacturer(input.change))
      }
    }
    if (input.confirms_proposed) {
      if (!hooks?.checkProposed) {
        fail('proposed_values_unavailable', 409)
      }
      await hooks.checkProposed(c, locked.snapshot, input.change)
    }
    if (input.change.kind === 'confirm_company_part' && input.change.choice) {
      const { role, choice, company_name: name } = input.change
      if (name !== undefined) {
        checkNamedCompany(locked.snapshot, role, name, choice.company)
      }
    }
    const applied = await locked.apply(input)
    await tellValues(c, config, locked.snapshot, applied, answered)
    await locked.tellLater()
    // A different Part chosen for a draft Part, by the Part editor or a record edit such as
    // its MPN, corrects the identity of every lot linked to it.
    for (const part of applied.parts) {
      await tellPartChoice(c, id, locked.snapshot, applied, part.id, key)
    }
    // An operator correction of a lot's identity or quantity reaches every relying session.
    if (input.change.kind === 'lot') {
      const changes = lotCorrections(locked.snapshot, applied, input.change.id, input.change)
      if (changes.length) {
        const fields = changes.map((change) => (change.field === 'part' ? 'identity' : 'quantity'))
        // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
        const { fieldsSuperseded } = await import('#/processing/currentness.service.ts')
        await fieldsSuperseded(c, {
          batchId: id,
          subjectId: input.change.id,
          fields,
          reason: 'operator_correction',
          message: `The operator corrected this lot's ${fields.join(' and ')}.`,
          key: `correction:${key}`,
          changes,
          changed: changedValues(changes),
          context: { origin: { by: 'operator' }, briefRevision: applied.revision },
        })
      }
    }
    await hooks?.afterEdit(c, applied, input.change)
    await tellValues(c, config, locked.snapshot, applied, answered)
    await locked.publish()
    return locked.readPublished()
  }

  return {
    list(options: CaptureListQueryDto = {}) {
      return listCaptureBatches(pool, config, options)
    },
    async read(id: string) {
      return transaction(pool, async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return snapshot(c, config, id)
      })
    },
    /** The batch a replayed creation key already made, before any defaults are looked up. */
    async retainedCreate(key: string, input: { title: string; note: string }) {
      return transaction(pool, (c) =>
        retainedResponse(
          c,
          {
            actorId: config.actorId,
            action: 'capture_create',
            resourceKey: `${config.targetId}:${config.targetContextId}:batches`,
            key,
          },
          input,
        ),
      )
    },
    /** `defaults` are the app-level values resolved for this batch before the transaction. */
    async create(key: string, input: { title: string; note: string }, defaults?: CreationDefaults) {
      return command('capture_create', 'batches', key, input, async (c) => {
        // The defaults were resolved for this context; refuse once it has rotated.
        if (defaults) {
          await requireCurrentTargetContext(c, config)
        }
        const id = randomUUID()
        const source = randomUUID()
        const stream = randomUUID()
        await insertSource(c, {
          id: source,
          namespaceKey: `native_batch:${source}`,
          createdBy: config.actorId,
        })
        // The batch's event stream; its key names the batch.
        await insertStream(c, { id: stream, streamKey: `capture:${id}` })
        await insertBatch(c, {
          id,
          sourceId: source,
          actorId: config.actorId,
          targetId: config.targetId,
          targetContextId: config.targetContextId,
          streamId: stream,
          title: input.title,
          creationNotices: defaults?.notices.length ? defaults.notices : null,
        })
        const b = await batch(c, config, id)
        await note(c, b, null, input.note)
        if (defaults) {
          await applyCreationDefaults(c, b, defaults)
        }
        await retainRevision(c, b, input)
        return snapshot(c, config, id)
      })
    },
    async edit(id: string, key: string, input: CaptureEditDto) {
      const { change } = input
      const settings = change.kind === 'batch_settings' ? change : null
      const left = settings && ((await hooks?.orderSettings.before(id, settings)) ?? null)
      return command('capture_edit', id, key, input, async (c) => {
        const locked = await lockCaptureForEdit(c, config, id, input.expected_revision)
        if (settings) {
          await hooks?.orderSettings.allow(
            c,
            locked.snapshot,
            settingsSaved(locked.snapshot, settings),
            left,
          )
        }
        // A manufacturer drafted ahead of the answer carries its basis but answers nothing yet.
        const answers = input.field_basis && editedManufacturer(change)
        return applyEdit(c, id, key, locked, input, answers ? IDENTITY_FIELDS : [])
      })
    },
    /** A field question's answer, sent as the capture edit Review's Confirm sends for it. */
    async answerField(id: string, key: string, input: FieldAnswerDto) {
      validate('FieldAnswer', input)
      return command('field_answer', id, key, input, async (c) => {
        const locked = await lockCaptureForEdit(c, config, id, input.expected_capture_revision)
        const change =
          (await hooks?.fieldAnswerChange?.(c, locked.snapshot, input)) ??
          fail('field_answers_unavailable', 409)
        const edit = { expected_revision: input.expected_capture_revision, change }
        return applyEdit(c, id, key, locked, edit, [input.field])
      })
    },
    /** Saves an operator's read of a record, whether or not the batch holds it already. */
    async observe(id: string, key: string, observation: CaptureObservationDto) {
      // Network read already completed outside this transaction. Key binds requested model/PK.
      return command('capture_observe', id, key, recordOf(observation), async (c) => {
        await saveObservations(c, config, id, OBSERVATION_CAPACITY, async () => [observation])
        return observation
      })
    },
    /**
     * Saves those of a session's reads the batch doesn't already hold as they are, all or none, and
     * resolves each as the batch holds it. Chosen under the batch's lock, so a record read
     * meanwhile is neither saved twice nor counted against `capacity`. The key binds what was read,
     * so a repeat that finds a record changed is refused, not answered with the earlier read.
     */
    async observeMissing(
      id: string,
      key: string,
      observations: readonly [CaptureObservationDto, ...CaptureObservationDto[]],
      capacity: number,
    ) {
      const reads = observations.map((read) => ({ ...recordOf(read), ...readFacts(read) }))
      return command('capture_observe', id, key, reads, async (c) => {
        let resolved = [...observations]
        await saveObservations(c, config, id, capacity, async () => {
          const held = await observationsInTransaction(c, config, id)
          resolved = observations.map((read) => heldAsRead(held, read) ?? read)
          return observations.filter((read) => resolved.includes(read))
        })
        return resolved
      })
    },
  }
}

/** Scoped retained listing; callers may supply their repeatable-read transaction. */
export async function listCaptureBatches(
  client: Pool | PoolClient,
  config: Binding,
  options: CaptureListQueryDto = {},
  limit = 100,
) {
  const rows = await selectBatches(client, config, {
    excludeArchived: options.archived === 'exclude',
    q: options.q,
    offset: Number(options.offset ?? 0),
    limit: limit + 1,
  })
  return { batches: rows.slice(0, limit).map(summary), truncated: rows.length > limit }
}
