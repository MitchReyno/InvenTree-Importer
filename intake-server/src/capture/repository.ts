import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { streams } from '#/db/schema.ts'
import {
  captureBatches,
  captureSubjects,
  captureObservations,
  captureInstructions,
  captureSources,
  captureParts,
  captureLots,
  captureNotes,
  captureSelections,
  captureRevisions,
  captureEditPublications,
  captureLotRetirements,
} from './schema.ts'
import {
  RecordEditError,
  applyRecordChange,
  pkOf,
  referenceKey,
  validate,
  validParameterFillValue,
  type CaptureEditDto,
  type ConfirmFillChangeDto,
  type ConfirmLocationChangeDto,
  type CaptureLotContextDto,
  type CaptureLotStockDto,
  type CaptureListQueryDto,
  type CaptureSnapshotDto,
  type CaptureObservationDto,
  type CaptureCreationNoticeDto,
  captureIntentFromLegacy,
} from '@invimport/contracts'
import { requireCurrentTargetContext } from './target-context.ts'
import type { CreationDefaults } from './batch-defaults.ts'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import { fail, type CaptureBinding } from './model.ts'
import { transaction } from '#/db/database.ts'
import { validatePartSpec, PartSpecError } from './part-spec.ts'
import { applyCatalogueDraftChange, readCatalogueDrafts } from './catalogue-drafts.ts'
import { readCaptureContexts, retainCaptureContext } from './context.ts'
import { applyGroupLocation, readGroupLocations } from './locations.ts'
import {
  applyBatchSettingsIntent,
  readReferenceDrafts,
  readSettingNotes,
  readSettingsIntent,
} from './settings-intent.ts'
import { appendEvent, idempotent, retainedResponse, sha256 } from '#/db/authority.ts'
import { readEvidenceObservations } from './evidence-observation-read.ts'
import {
  applyLotStockEdit,
  applyStockDefaults,
  retainLotStock,
  requireStockCurrency,
  stockDetailsFrom,
} from './stock-details.ts'
import {
  applyObservationEdit,
  currentLotItemCount,
  followItemCountEstimate,
  markLotEdited,
  observationLot,
} from './evidence-observations.ts'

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

const batchColumns = {
  id: captureBatches.id,
  source_id: captureBatches.sourceId,
  actor_id: captureBatches.actorId,
  target_id: captureBatches.targetId,
  target_context_id: captureBatches.targetContextId,
  title: captureBatches.title,
  revision: sql<string>`${captureBatches.revision}::text`,
  archived: captureBatches.archived,
  stream_id: captureBatches.streamId,
  updated_at: captureBatches.updatedAt,
  creation_notices: captureBatches.creationNotices,
}

/** Every lookup is actor AND fixed target/context scoped, including archived reads. */
/** A batch's retained inventory read observations, oldest first, as the snapshot carries them. */
async function batchObservations(client: PoolClient, batchId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureObservations.id,
        model: captureObservations.model,
        pk: captureObservations.pk,
        target_context_id: captureObservations.targetContextId,
        label: captureObservations.label,
        observed_at: captureObservations.observedAt,
        mapping: captureObservations.mapping,
      })
      .from(captureObservations)
      .where(eq(captureObservations.batchId, batchId))
      .orderBy(asc(captureObservations.observedAt), asc(captureObservations.id)),
  )
  return rows.map(({ mapping, ...row }) => ({
    ...row,
    ...(mapping ? { mapping } : {}),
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
  const query = queryDatabase(client)
    .select(batchColumns)
    .from(captureBatches)
    .where(
      and(
        eq(captureBatches.id, id),
        eq(captureBatches.actorId, config.actorId),
        eq(captureBatches.targetId, config.targetId),
        eq(captureBatches.targetContextId, config.targetContextId),
      ),
    )
  const rows = await executeDatabaseQuery(lock ? query.for('update') : query)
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
): Promise<CaptureSnapshotDto> {
  const b = await batch(client, config, id)
  const subjects = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureSubjects.id,
        label: captureSubjects.label,
        revision: sql<string>`${captureSubjects.revision}::text`,
        kind: captureSubjects.kind,
      })
      .from(captureSubjects)
      .where(eq(captureSubjects.batchId, id))
      .orderBy(captureSubjects.id),
  )
  const selections = await executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureSelections.subjectId, captureSelections.field], {
        subject_id: captureSelections.subjectId,
        field: captureSelections.field,
        value: captureSelections.value,
      })
      .from(captureSelections)
      .where(eq(captureSelections.batchId, id))
      .orderBy(
        captureSelections.subjectId,
        captureSelections.field,
        desc(captureSelections.version),
      ),
  )

  const value = (subject: string | null, field: string, fallback: Selection) =>
    selections.find((s) => s.subject_id === subject && s.field === field)?.value ?? fallback

  // A Part assignment is omitted unless set or cleared, so existing Part bytes are unchanged.
  const partLocation = (location: Selection) =>
    location.mode === 'set' || location.mode === 'clear' ? { location } : {}

  const lots = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureLots.id,
        contribution_key: captureLots.contributionKey,
        part_subject_id: captureLots.partSubjectId,
        origin: captureLots.origin,
        agent_session_id: captureLots.agentSessionId,
        operator_edited: captureLots.operatorEdited,
        reexamine: captureLots.reexamine,
        excluded_reason: captureLots.excludedReason,
        excluded_at: captureLots.excludedAt,
        formed_at: captureLots.formedAt,
        estimated_quantity: captureLots.estimatedQuantity,
        quantity_basis: captureLots.quantityBasis,
        observation_set_version: captureLots.observationSetVersion,
      })
      .from(captureLots)
      .where(eq(captureLots.batchId, id))
      .orderBy(captureLots.id),
  )
  const retiredResult = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ lot_id: captureLotRetirements.lotId })
      .from(captureLotRetirements)
      .where(eq(captureLotRetirements.batchId, id)),
  )
  const retiredLots = new Set(retiredResult.map((row) => row.lot_id))
  const notes = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureNotes.id,
        subject_id: captureNotes.subjectId,
        text: captureNotes.text,
        actor_id: captureNotes.actorId,
        created_at: captureNotes.createdAt,
      })
      .from(captureNotes)
      .where(eq(captureNotes.batchId, id))
      .orderBy(captureNotes.createdAt, captureNotes.id),
  )
  const observations = await batchObservations(client, id)
  const streamRows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ head: streams.head })
      .from(streams)
      .where(eq(streams.id, b.stream_id)),
  )
  const cursor = streamRows[0].head.toString()
  const context = await readCaptureContexts(client, id)
  const settingsIntent = await readSettingsIntent(client, id)
  const settingNotes = await readSettingNotes(client, id)
  const referenceDrafts = await readReferenceDrafts(client, id)
  const catalogueDrafts = await readCatalogueDrafts(client, id)
  const groupLocations = await readGroupLocations(client, id)
  const evidence = await readEvidenceObservations(client, id)
  const stock = stockDetailsFrom(selections)
  const result = {
    ...summary(b),
    ...(context.length ? { context } : {}),
    // Optional additive fields are omitted when absent so legacy snapshot bytes are unchanged.
    ...(settingsIntent ? { settings_intent: settingsIntent } : {}),
    ...(settingNotes.length ? { setting_notes: settingNotes } : {}),
    ...(referenceDrafts.length ? { reference_drafts: referenceDrafts } : {}),
    ...(catalogueDrafts.length ? { catalogue_drafts: catalogueDrafts } : {}),
    ...(b.creation_notices?.length ? { creation_notices: b.creation_notices } : {}),
    ...(groupLocations.length ? { group_locations: groupLocations } : {}),
    actor_id: b.actor_id,
    target_context_id: b.target_context_id,
    defaults: {
      quantity: value(null, 'quantity', unset),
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
      const members = evidence.activeByLot.get(l.id) ?? []
      // Lot-forming fields are omitted for operator lots so legacy snapshot bytes are unchanged.
      const forming = {
        ...(origin === 'agent' && agent_session_id
          ? { origin: 'agent' as const, agent_session_id }
          : {}),
        ...(operator_edited && origin === 'agent' ? { operator_edited: true as const } : {}),
        ...(reexamine ? { reexamine: true as const } : {}),
        ...(excluded_reason && excluded_at
          ? { excluded: { reason: excluded_reason, at: excluded_at.toISOString() } }
          : {}),
        ...(formed_at ? { formed_at: formed_at.toISOString() } : {}),
        ...(estimated_quantity ? { estimated_quantity } : {}),
        ...(quantity_basis ? { quantity_basis } : {}),
        ...(members.length ? { evidence_observation_ids: members } : {}),
        ...(observation_set_version > 0n
          ? { observation_set_version: observation_set_version.toString() }
          : {}),
      }
      return {
        ...lot,
        ...forming,
        label: s.label,
        revision: s.revision,
        quantity: value(l.id, 'quantity', inherit),
        location: value(l.id, 'location', inherit),
        // Active lots omit the field so their snapshot bytes are unchanged.
        ...(retiredLots.has(l.id) ? { retired: true as const } : {}),
      }
    }),
    notes: notes.map((n) => ({ ...n, created_at: n.created_at.toISOString(), producer: 'human' })),
    ...(stock ? { stock } : {}),
    ...(evidence.observations.length ? { evidence_observations: evidence.observations } : {}),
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
  await executeDatabaseQuery(
    queryDatabase(c)
      .insert(captureRevisions)
      .values({
        batchId: b.id,
        revision: BigInt(b.revision),
        actorId: b.actor_id,
        commandBytes: bytes,
        commandDigest: sha256(bytes),
      }),
  )
  if (publish) {
    await appendEvent(c, b.stream_id, 'capture_changed', { batch_id: b.id, revision: b.revision })
  }
}

async function note(c: PoolClient, b: Batch, subject: string | null, text: string) {
  await executeDatabaseQuery(
    queryDatabase(c)
      .insert(captureNotes)
      .values({ id: randomUUID(), batchId: b.id, subjectId: subject, text, actorId: b.actor_id }),
  )
}

/** Transaction-bound public capture seam. Callers acquire target/source locks first.
 * The original key is derived only from retained native lineage, never caller aliases.
 */
export async function captureInTransaction(
  client: PoolClient,
  config: CaptureBinding,
  batchId: string,
  lock = false,
) {
  const retained = await batch(client, config, batchId, lock)
  const sourceResult = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ namespace_key: captureSources.namespaceKey, created_by: captureSources.createdBy })
      .from(captureSources)
      .where(eq(captureSources.id, retained.source_id)),
  )
  const source = sourceResult[0]
  if (
    !source ||
    source.namespace_key !== `native_batch:${retained.source_id}` ||
    source.created_by !== retained.actor_id
  ) {
    fail('native_source_binding_invalid', 409)
  }
  return {
    snapshot: await snapshot(client, config, batchId),
    sourceId: retained.source_id,
    originalSourceKey: retained.source_id,
    streamId: retained.stream_id,
  }
}

async function lockCaptureSubjectHeads(client: PoolClient, batchId: string): Promise<Subject[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureSubjects.id,
        label: captureSubjects.label,
        revision: sql<string>`${captureSubjects.revision}::text`,
        kind: captureSubjects.kind,
      })
      .from(captureSubjects)
      .where(eq(captureSubjects.batchId, batchId))
      .orderBy(captureSubjects.id)
      .for('update'),
  )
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
  if (subjectId === null && value.mode === 'inherit') {
    fail('default_cannot_inherit')
  }
  if (value.mode === 'create') {
    if (field !== 'choice') {
      fail('invalid_part_creation')
    }
    const observations =
      known ??
      (
        await snapshot(
          c,
          { actorId: b.actor_id, targetId: b.target_id, targetContextId: b.target_context_id },
          b.id,
        )
      ).observations
    try {
      validatePartSpec(
        value.spec,
        b.target_context_id,
        observations,
        await readCatalogueDrafts(c, b.id),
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
    const found = await executeDatabaseQuery(
      queryDatabase(c)
        .select({ id: captureObservations.id })
        .from(captureObservations)
        .where(
          and(
            eq(captureObservations.batchId, b.id),
            eq(captureObservations.id, ref.observation_id),
            eq(captureObservations.targetId, b.target_id),
            eq(captureObservations.targetContextId, ref.target_context_id),
            eq(captureObservations.model, ref.model),
            eq(captureObservations.pk, ref.pk),
          ),
        ),
    )
    if (!found.length) {
      fail('invalid_reference')
    }
    observation = ref.observation_id
  }
  await executeDatabaseQuery(
    queryDatabase(c)
      .insert(captureSelections)
      .values({
        id: randomUUID(),
        batchId: b.id,
        subjectId,
        field,
        version: BigInt(version),
        value,
        observationId: observation,
        actorId: b.actor_id,
      }),
  )
}

/**
 * Confirms or clears a key parameter fill on a lot. Refused unless the lot's Match decision is
 * fill what's missing for that Part and Match found the template missing there; a value taken
 * from a proposal must be that proposal's value for the template, from the lot's current Research.
 */
async function confirmFill(
  c: PoolClient,
  b: Batch,
  change: ConfirmFillChangeDto,
  revision: string,
) {
  if (change.value !== null && !validParameterFillValue(change.value)) {
    fail('invalid_parameter_fill', 422)
  }
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { fillTargetOf } = await import('#/processing/match/read.ts')
  const privilege = await c.query<{ match: boolean }>(
    "SELECT has_table_privilege('processing_match', 'SELECT') AS match",
  )
  const target = privilege.rows[0]?.match ? await fillTargetOf(c, change.lot_id) : undefined
  if (!target || target.partPk !== change.part_pk) {
    fail('fill_not_decided', 409)
  }
  if (change.value !== null && !target.missingTemplates.includes(change.template_pk)) {
    fail('fill_template_not_missing', 409)
  }
  if (change.source.kind === 'proposal') {
    if (change.value === null) {
      fail('fill_source_mismatch', 409)
    }
    // Loaded on use: records reads Processing, which depends on capture.
    const { proposalBacksFill } = await import('#/records/fills.ts')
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
  await c.query(
    `INSERT INTO public.capture_fill_confirmation
       (id,batch_id,lot_id,part_pk,template_pk,value,source_kind,source_proposal_id,revision,actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      randomUUID(),
      b.id,
      change.lot_id,
      change.part_pk,
      change.template_pk,
      change.value,
      change.source.kind,
      change.source.kind === 'proposal' ? change.source.proposal_id : null,
      revision,
      b.actor_id,
    ],
  )
}

/**
 * A location confirmed from a proposal must still be proposed: the lot's Match decision in force
 * targets that Part, whose stock is there. A Review panel opened before a rebind can't save it.
 */
async function requireLocationProposal(c: PoolClient, change: ConfirmLocationChangeDto) {
  // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
  const { locationProposalOf } = await import('#/processing/match/read.ts')
  const privilege = await c.query<{ match: boolean }>(
    "SELECT has_table_privilege('processing_match', 'SELECT') AS match",
  )
  const proposal = privilege.rows[0]?.match ? await locationProposalOf(c, change.lot_id) : undefined
  const proposed =
    proposal !== undefined &&
    proposal.partPk === change.part_pk &&
    proposal.locationPks.includes(change.location.pk)
  if (!proposed) {
    fail('location_proposal_stale', 409)
  }
}

async function applyLockedCaptureEdit(
  c: PoolClient,
  b: Batch,
  subjects: Subject[],
  input: CaptureEditDto,
) {
  const id = b.id
  const change = input.change
  if (b.archived && !(change.kind === 'batch' && change.archived === false)) {
    fail('batch_archived', 409)
  }

  const subject = (subjectId: string, kind?: Subject['kind']) =>
    subjects.find((s) => s.id === subjectId && (!kind || s.kind === kind)) ??
    fail('subject_not_found', 404)

  const retiredResult = await executeDatabaseQuery(
    queryDatabase(c)
      .select({ lot_id: captureLotRetirements.lotId })
      .from(captureLotRetirements)
      .where(eq(captureLotRetirements.batchId, id)),
  )
  const retired = new Set(retiredResult.map((row) => row.lot_id))
  let editedSubject: string | null = null
  if (change.kind === 'lot') {
    editedSubject = change.id
  } else if (change.kind === 'lot_exclusion') {
    editedSubject = change.lot_id
  } else if (change.kind === 'note') {
    editedSubject = change.subject_id
  } else if (change.kind === 'settings') {
    if (change.note_subject_id !== undefined && change.note === undefined) {
      fail('note_text_required', 400)
    }
    editedSubject = change.note_subject_id ?? null
    if (editedSubject !== null) {
      subject(editedSubject)
    }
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

  const select = (subjectId: string | null, field: SelectionField, value: Selection | undefined) =>
    insertSelection(c, b, subjectId, field, value, nextRevision)

  const owner = { batchId: id, actorId: b.actor_id }

  const retainContext = (subjectId: string | null, value: CaptureLotContextDto) =>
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

  const intentRetained = (await readSettingsIntent(c, id)) !== undefined
  const legacyLocationWrite =
    (change.kind === 'settings' || change.kind === 'defaults') && change.location !== undefined
  const legacyContextWrite = change.kind === 'settings' && change.context !== undefined
  if (intentRetained && (legacyLocationWrite || legacyContextWrite)) {
    // Legacy clients cannot see intent; their batch-level writes would silently diverge from it.
    fail('settings_intent_superseded', 409)
  }

  switch (change.kind) {
    case 'batch_settings':
      await applyBatchSettings(c, b, change, nextRevision)
      break
    case 'settings':
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureBatches)
          .set({ title: sql`coalesce(${change.title ?? null}, ${captureBatches.title})` })
          .where(eq(captureBatches.id, id)),
      )
      await select(null, 'quantity', change.quantity)
      await select(null, 'location', change.location)
      if (change.context !== undefined) {
        await retainContext(null, change.context)
      }
      if (change.note !== undefined) {
        await note(c, b, change.note_subject_id ?? null, change.note)
      }
      break
    case 'batch':
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureBatches)
          .set({
            title: sql`coalesce(${change.title ?? null}, ${captureBatches.title})`,
            archived: sql`coalesce(${change.archived ?? null}, ${captureBatches.archived})`,
          })
          .where(eq(captureBatches.id, id)),
      )
      break
    case 'add_part':
    case 'add_lot': {
      if (subjects.length >= 100) {
        fail('capture_capacity', 409)
      }
      const sid = randomUUID()
      const kind = change.kind === 'add_part' ? 'part' : 'lot'
      await executeDatabaseQuery(
        queryDatabase(c)
          .insert(captureSubjects)
          .values({ batchId: id, id: sid, kind, label: change.label }),
      )
      if (change.kind === 'add_part') {
        await executeDatabaseQuery(
          queryDatabase(c).insert(captureParts).values({ batchId: id, id: sid }),
        )
      } else {
        checkPart(change.part_subject_id)
        await executeDatabaseQuery(
          queryDatabase(c).insert(captureLots).values({
            batchId: id,
            id: sid,
            sourceId: b.source_id,
            contributionKey: randomUUID(),
            partSubjectId: change.part_subject_id,
          }),
        )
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
      const linked = await executeDatabaseQuery(
        queryDatabase(c)
          .select({ id: captureLots.id })
          .from(captureLots)
          .where(
            and(inArray(captureLots.id, [...change.lot_ids]), isNotNull(captureLots.partSubjectId)),
          ),
      )
      if (linked.length) {
        fail('lot_has_part', 409)
      }
      const partId = randomUUID()
      await executeDatabaseQuery(
        queryDatabase(c)
          .insert(captureSubjects)
          .values({ batchId: id, id: partId, kind: 'part', label: change.label }),
      )
      await executeDatabaseQuery(
        queryDatabase(c).insert(captureParts).values({ batchId: id, id: partId }),
      )
      await select(partId, 'choice', { mode: 'create', spec: change.spec })
      for (const lotId of [...change.lot_ids].sort()) {
        await markLotEdited(c, lotId, BigInt(nextRevision))
        await executeDatabaseQuery(
          queryDatabase(c)
            .update(captureLots)
            .set({ partSubjectId: partId })
            .where(eq(captureLots.id, lotId)),
        )
        await executeDatabaseQuery(
          queryDatabase(c)
            .update(captureSubjects)
            .set({ revision: sql`${captureSubjects.revision}+1` })
            .where(eq(captureSubjects.id, lotId)),
        )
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
    case 'confirm_location':
      subject(change.lot_id, 'lot')
      if (retired.has(change.lot_id)) {
        fail('lot_retired', 409)
      }
      await requireLocationProposal(c, change)
      await markLotEdited(c, change.lot_id, BigInt(nextRevision))
      await select(change.lot_id, 'location', { mode: 'set', value: change.location })
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureSubjects)
          .set({ revision: sql`${captureSubjects.revision}+1` })
          .where(eq(captureSubjects.id, change.lot_id)),
      )
      break
    case 'lot':
      subject(change.id, 'lot')
      // Any operator change to a lot, its stock details included, keeps the lead session to
      // suggestions for it, so the lead can't move observations away from the values set here.
      await markLotEdited(c, change.id, BigInt(nextRevision))
      if (change.part_subject_id !== undefined) {
        checkPart(change.part_subject_id)
        await executeDatabaseQuery(
          queryDatabase(c)
            .update(captureLots)
            .set({ partSubjectId: change.part_subject_id })
            .where(eq(captureLots.id, change.id)),
        )
      }
      if (change.context !== undefined) {
        await retainContext(change.id, change.context)
      }
      await select(change.id, 'quantity', change.quantity)
      await select(change.id, 'location', change.location)
      if (change.stock !== undefined) {
        await applyLotStockEdit(c, owner, change.id, change.stock, nextRevision)
      }
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureSubjects)
          .set({
            label: sql`coalesce(${change.label ?? null}, ${captureSubjects.label})`,
            revision: sql`${captureSubjects.revision}+1`,
          })
          .where(eq(captureSubjects.id, change.id)),
      )
      break
    case 'lot_exclusion':
      subject(change.lot_id, 'lot')
      // An approval may already be importing the lot, so it can no longer be excluded.
      if (change.reason !== null) {
        const [lot] = await executeDatabaseQuery(
          queryDatabase(c)
            .select({ key: captureLots.contributionKey })
            .from(captureLots)
            .where(eq(captureLots.id, change.lot_id)),
        )
        // A deployment that cannot read the executor's history has no executor, so no approvals.
        const privilege = await executeDatabaseQuery(
          queryDatabase(c).execute<{ executor: boolean }>(
            sql`SELECT has_table_privilege('executor_run', 'SELECT') AS executor`,
          ),
        )
        const executor = privilege.rows[0]?.executor === true
        if (executor) {
          // Loaded on use: execution depends on capture, so capture must not import it eagerly.
          const { stockSourceHistory } = await import('#/execution/source.service.ts')
          const history = await stockSourceHistory(
            c,
            { targetId: b.target_id, sourceId: b.source_id, originalSourceKey: b.source_id },
            [lot.key],
          )
          if (history.contributions.length) {
            fail('lot_already_approved', 409)
          }
        }
      }
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureLots)
          .set(
            change.reason === null
              ? { excludedReason: null, excludedAt: null }
              : { excludedReason: change.reason, excludedAt: sql`now()` },
          )
          .where(eq(captureLots.id, change.lot_id)),
      )
      break
    case 'part':
      subject(change.id, 'part')
      await select(change.id, 'choice', change.choice)
      await select(change.id, 'location', change.location)
      await executeDatabaseQuery(
        queryDatabase(c)
          .update(captureSubjects)
          .set({
            label: sql`coalesce(${change.label ?? null}, ${captureSubjects.label})`,
            revision: sql`${captureSubjects.revision}+1`,
          })
          .where(eq(captureSubjects.id, change.id)),
      )
      break
    case 'group_location':
      await applyGroupLocation(c, b, change.group_id, change.location, nextRevision)
      break
    case 'defaults':
      await select(null, 'quantity', change.quantity)
      await select(null, 'location', change.location)
      if (change.stock !== undefined) {
        await applyStockDefaults(c, owner, change.stock, nextRevision, { complete: false })
      }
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
      await applyObservationEdit(c, id, change, nextRevision)
      if (lotId && before !== null) {
        // A quantity equal to the counts was taken from them, so it follows them; any other
        // quantity is the operator's own and stays.
        const after = await currentLotItemCount(c, id, lotId)
        const quantity = await effectiveLotQuantity(c, id, lotId)
        if (after && after !== before) {
          if (quantity.mode === 'set' && Number(quantity.value) === before) {
            await select(lotId, 'quantity', { mode: 'set', value: String(after) })
          }
          await followItemCountEstimate(c, lotId, before, after)
        }
      }
      break
    }
  }
  const stockChanged =
    (change.kind === 'lot' && change.stock !== undefined) ||
    (change.kind === 'defaults' && change.stock !== undefined) ||
    (change.kind === 'batch_settings' && change.stock_defaults !== undefined)
  if (stockChanged) {
    await requireStockCurrency(c, id, retired)
  }
  b.revision = nextRevision
  await executeDatabaseQuery(
    queryDatabase(c)
      .update(captureBatches)
      .set({ revision: BigInt(b.revision), updatedAt: sql`now()` })
      .where(eq(captureBatches.id, id)),
  )
  await retainRevision(c, b, input, false)
}

/**
 * The quantity a lot would be imported with: its own, or the batch default it inherits. An agent
 * lot's quantity is only ever its own, because the operator must accept its estimate explicitly.
 */
async function effectiveLotQuantity(c: PoolClient, batchId: string, lotId: string) {
  const own = await quantitySelection(c, batchId, lotId, inherit)
  if (own.mode !== 'inherit') {
    return own
  }
  const lots = await executeDatabaseQuery(
    queryDatabase(c)
      .select({ origin: captureLots.origin })
      .from(captureLots)
      .where(eq(captureLots.id, lotId)),
  )
  return lots[0]?.origin === 'operator' ? await quantitySelection(c, batchId, null, unset) : own
}

/** A lot's or the batch's latest quantity selection, or what an absent one means. */
async function quantitySelection(
  c: PoolClient,
  batchId: string,
  subjectId: string | null,
  absent: Selection,
): Promise<Selection> {
  const rows = await executeDatabaseQuery(
    queryDatabase(c)
      .select({ value: captureSelections.value })
      .from(captureSelections)
      .where(
        and(
          eq(captureSelections.batchId, batchId),
          subjectId === null
            ? isNull(captureSelections.subjectId)
            : eq(captureSelections.subjectId, subjectId),
          eq(captureSelections.field, 'quantity'),
        ),
      )
      .orderBy(desc(captureSelections.version))
      .limit(1),
  )
  return (rows[0]?.value as Selection | undefined) ?? absent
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
    await executeDatabaseQuery(
      queryDatabase(c)
        .update(captureSubjects)
        .set({ revision: sql`${captureSubjects.revision}+1` })
        .where(eq(captureSubjects.id, partId)),
    )
  }
}

type CatalogueDraftEdit = Extract<CaptureEditDto['change'], { kind: 'catalogue_draft' }>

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
  const specs = current.parts.flatMap((part) =>
    part.choice.mode === 'create' ? [part.choice.spec] : [],
  )
  await applyCatalogueDraftChange(
    c,
    { batchId: b.id, actorId: b.actor_id, targetContextId: b.target_context_id },
    change,
    {
      observations: current.observations,
      specs,
      supplierNames: (current.reference_drafts ?? []).flatMap((draft) =>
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

/** Complete-state settings: Default location selection here, retained intent in its owner. */
async function applyBatchSettings(
  c: PoolClient,
  b: Batch,
  change: BatchSettingsChange,
  nextRevision: string,
) {
  const binding = {
    actorId: b.actor_id,
    targetId: b.target_id,
    targetContextId: b.target_context_id,
  }
  const current = await snapshot(c, binding, b.id)
  await executeDatabaseQuery(
    queryDatabase(c)
      .update(captureBatches)
      .set({ title: change.title })
      .where(eq(captureBatches.id, b.id)),
  )

  const requested = change.default_location
  const selection: Selection = requested.mode === 'draft' ? unset : requested
  if (canonical(selection) !== canonical(current.defaults.location)) {
    await insertSelection(c, b, null, 'location', selection, nextRevision)
  }

  if (change.stock_defaults !== undefined) {
    await applyStockDefaults(
      c,
      { batchId: b.id, actorId: b.actor_id },
      change.stock_defaults,
      nextRevision,
      { complete: true },
    )
  }

  const batchContext = current.context?.find((record) => record.subject_id === null)
  await applyBatchSettingsIntent(
    c,
    { batchId: b.id, ...binding },
    change,
    batchContext,
    nextRevision,
  )
}

async function observeDefault(
  c: PoolClient,
  b: Batch,
  model: 'location' | 'company',
  record: { pk: string; name: string },
  mapping?: CaptureObservationDto['mapping'],
) {
  const value = {
    id: randomUUID(),
    model,
    pk: record.pk,
    label: record.name,
    ...(mapping ? { mapping } : {}),
    target_context_id: b.target_context_id,
    observed_at: new Date().toISOString(),
  }
  validate('CaptureObservation', value)
  await executeDatabaseQuery(
    queryDatabase(c)
      .insert(captureObservations)
      .values({
        ...value,
        batchId: b.id,
        targetId: b.target_id,
        targetContextId: b.target_context_id,
        mapping: mapping ?? null,
        observedAt: sql`${value.observed_at}::timestamptz`,
      }),
  )
  return { observation_id: value.id, target_context_id: b.target_context_id, pk: record.pk }
}

/**
 * Copies the app-level defaults into a new batch's first revision through the same writes the
 * Batch settings pickers use, so the observations, selection, intent and context all agree.
 */
async function applyCreationDefaults(c: PoolClient, b: Batch, defaults: CreationDefaults) {
  const base = captureIntentFromLegacy(undefined)
  const location = defaults.location
    ? {
        mode: 'set' as const,
        value: {
          ...(await observeDefault(c, b, 'location', defaults.location)),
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
    : base.supplier.selection
  if (defaults.location || defaults.supplier || defaults.autoTags) {
    await applyBatchSettings(
      c,
      b,
      {
        kind: 'batch_settings',
        title: b.title,
        default_location: location,
        intent: {
          ...base,
          supplier: { absent: false, selection: supplier },
          shared_tags: { ...base.shared_tags, auto: defaults.autoTags },
        },
        notes: { batch: null, order: null },
        drafts: [],
      },
      b.revision,
    )
  }
  if (defaults.instructions) {
    await executeDatabaseQuery(
      queryDatabase(c)
        .insert(captureInstructions)
        .values({
          id: randomUUID(),
          batchId: b.id,
          groupId: null,
          version: BigInt(b.revision),
          text: defaults.instructions,
          actorId: b.actor_id,
        }),
    )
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
  const initialSnapshot = await snapshot(client, config, batchId)
  let phase: 'locked' | 'applied' | 'published' = 'locked'
  const publicationId = randomUUID()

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
      validate('CaptureEdit', input)
      // Each edit names the revision the one before it produced; the first, the locked one.
      if (input.expected_revision !== retained.revision) {
        fail('revision_conflict', 412)
      }
      await applyLockedCaptureEdit(client, retained, subjects, input)
    }
    await executeDatabaseQuery(
      queryDatabase(client).insert(captureEditPublications).values({ id: publicationId, batchId }),
    )
    phase = 'applied'
    return snapshot(client, config, batchId)
  }

  return {
    snapshot: initialSnapshot,
    streamId: retained.stream_id,

    apply: (input) => applyInOrder([input]),
    applyInOrder,

    async publish() {
      if (phase !== 'applied') {
        fail('capture_edit_publication_order')
      }
      await appendEvent(client, retained.stream_id, 'capture_changed', {
        batch_id: batchId,
        revision: retained.revision,
      })
      await executeDatabaseQuery(
        queryDatabase(client)
          .delete(captureEditPublications)
          .where(eq(captureEditPublications.id, publicationId)),
      )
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
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(captureBatches)
          .set({ revision: BigInt(nextRevision), updatedAt: sql`now()` })
          .where(eq(captureBatches.id, batchId)),
      )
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
      await executeDatabaseQuery(
        queryDatabase(client)
          .insert(captureRevisions)
          .values({
            batchId,
            revision: BigInt(nextRevision),
            actorId: retained.actor_id,
            agentSessionId: sessionId,
            commandBytes: bytes,
            commandDigest: sha256(bytes),
          }),
      )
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
  const retiredResult = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ lot_id: captureLotRetirements.lotId })
      .from(captureLotRetirements)
      .where(eq(captureLotRetirements.batchId, batchId)),
  )
  const nextRevision = (BigInt(retained.revision) + 1n).toString()
  let subjectCount = subjects.length
  const initial = await snapshot(client, config, batchId)

  async function addSubject(kind: 'lot' | 'part', label: string) {
    if (subjectCount >= MAX_CAPTURE_SUBJECTS) {
      fail('capture_capacity', 409)
    }
    const id = randomUUID()
    await executeDatabaseQuery(
      queryDatabase(client).insert(captureSubjects).values({ batchId, id, kind, label }),
    )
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
      await executeDatabaseQuery(
        queryDatabase(client).insert(captureLots).values({
          batchId,
          id,
          sourceId: retained.source_id,
          contributionKey: randomUUID(),
          partSubjectId,
        }),
      )
      return id
    },

    async addPart(label) {
      const id = await addSubject('part', label)
      await executeDatabaseQuery(queryDatabase(client).insert(captureParts).values({ batchId, id }))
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
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(captureLots)
          .set({ partSubjectId })
          .where(and(eq(captureLots.id, lotId), eq(captureLots.batchId, batchId))),
      )
    },

    async touchSubject(subjectId) {
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(captureSubjects)
          .set({ revision: sql`${captureSubjects.revision}+1` })
          .where(and(eq(captureSubjects.id, subjectId), eq(captureSubjects.batchId, batchId))),
      )
      // Every operator command that changes a lot also keeps the lead session to suggestions.
      await markLotEdited(client, subjectId, BigInt(nextRevision))
    },

    async setPartChoice(partSubjectId, choice) {
      await insertSelection(client, retained, partSubjectId, 'choice', choice, nextRevision)
    },

    async retainObservation(observation) {
      const count = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ count: sql<string>`count(*)::text` })
          .from(captureObservations)
          .where(eq(captureObservations.batchId, batchId)),
      )
      if (BigInt(count[0].count) >= 100n) {
        fail('capture_capacity', 409)
      }
      await executeDatabaseQuery(
        queryDatabase(client)
          .insert(captureObservations)
          .values({
            id: observation.id,
            batchId,
            targetId: retained.target_id,
            targetContextId: retained.target_context_id,
            model: observation.model,
            pk: observation.pk,
            label: observation.label,
            observedAt: sql`${observation.observed_at}::timestamptz`,
            mapping: observation.mapping ?? null,
          }),
      )
    },

    async commit(command, { tell = true, publish = true } = {}) {
      retained.revision = nextRevision
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(captureBatches)
          .set({ revision: BigInt(nextRevision), updatedAt: sql`now()` })
          .where(eq(captureBatches.id, batchId)),
      )
      // Notices take job locks, so they come before the revision takes the stream head.
      if (tell) {
        await tellChangedLots(client, batchId, initial, await snapshot(client, config, batchId))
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
    supplier: supplier ? [supplier.company.pk, supplier.sku] : null,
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
  const { fieldsSuperseded } = await import('#/processing/currentness.ts')
  const { confirmsMergedIdentity } = await import('#/processing/match/correction.ts')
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
      message: "The operator chose a different Part for this lot's draft Part.",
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
    const { fieldsSuperseded } = await import('#/processing/currentness.ts')
    await fieldsSuperseded(client, {
      batchId,
      subjectId: lot.id,
      fields,
      reason: 'operator_correction',
      message: `The operator changed this lot's ${fields.join(' and ')} in Review.`,
      key: `review:${after.revision}:${lot.id}`,
      changes,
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

/** Work another module does inside an operator's edit, before it publishes. */
export interface CaptureHooks {
  afterEdit(
    client: PoolClient,
    after: CaptureSnapshotDto,
    change: CaptureEditDto['change'],
  ): Promise<void>
}

export function captureRepository(pool: Pool, config: Binding, hooks?: CaptureHooks) {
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
        await executeDatabaseQuery(
          queryDatabase(c)
            .insert(captureSources)
            .values({
              id: source,
              namespaceKey: `native_batch:${source}`,
              createdBy: config.actorId,
            }),
        )
        await executeDatabaseQuery(
          queryDatabase(c)
            .insert(streams)
            .values({ id: stream, streamKey: `capture:${id}` }),
        )
        await executeDatabaseQuery(
          queryDatabase(c)
            .insert(captureBatches)
            .values({
              id,
              sourceId: source,
              actorId: config.actorId,
              targetId: config.targetId,
              targetContextId: config.targetContextId,
              streamId: stream,
              title: input.title,
              creationNotices: defaults?.notices.length ? defaults.notices : null,
            }),
        )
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
      return command('capture_edit', id, key, input, async (c) => {
        const locked = await lockCaptureForEdit(c, config, id, input.expected_revision)
        const applied = await locked.apply(input)
        // A different Part chosen for a draft Part, by the Part editor or a record edit such as
        // its MPN, corrects the identity of every lot linked to it.
        for (const part of applied.parts) {
          await tellPartChoice(c, id, locked.snapshot, applied, part.id, key)
        }
        // An operator correction of a lot's identity or quantity reaches every relying session.
        if (input.change.kind === 'lot') {
          const changes = lotCorrections(locked.snapshot, applied, input.change.id, input.change)
          if (changes.length) {
            const fields = changes.map((change) =>
              change.field === 'part' ? 'identity' : 'quantity',
            )
            // Loaded on use: Processing depends on capture, so capture must not import it eagerly.
            const { fieldsSuperseded } = await import('#/processing/currentness.ts')
            await fieldsSuperseded(c, {
              batchId: id,
              subjectId: input.change.id,
              fields,
              reason: 'operator_correction',
              message: `The operator corrected this lot's ${fields.join(' and ')}.`,
              key: `correction:${key}`,
              changes,
              context: { origin: { by: 'operator' }, briefRevision: applied.revision },
            })
          }
        }
        await hooks?.afterEdit(c, applied, input.change)
        await locked.publish()
        return locked.readPublished()
      })
    },
    async observe(id: string, key: string, observation: CaptureObservationDto) {
      // Network read already completed outside this transaction. Key binds requested model/PK.
      return command(
        'capture_observe',
        id,
        key,
        { model: observation.model, pk: observation.pk },
        async (c) => {
          const b = await batch(c, config, id, true)
          if (b.archived) {
            fail('batch_archived', 409)
          }
          const count = await executeDatabaseQuery(
            queryDatabase(c)
              .select({ count: sql<string>`count(*)::text` })
              .from(captureObservations)
              .where(eq(captureObservations.batchId, id)),
          )
          if (BigInt(count[0].count) >= 100n) {
            fail('capture_capacity', 409)
          }
          await executeDatabaseQuery(
            queryDatabase(c)
              .insert(captureObservations)
              .values({
                id: observation.id,
                batchId: id,
                targetId: b.target_id,
                targetContextId: b.target_context_id,
                model: observation.model,
                pk: observation.pk,
                label: observation.label,
                observedAt: sql`${observation.observed_at}::timestamptz`,
                mapping: observation.mapping ?? null,
              }),
          )
          await appendEvent(c, b.stream_id, 'capture_observation', {
            batch_id: id,
            observation_id: observation.id,
          })
          await snapshot(c, config, id) // Enforce the same retained-response budget before publication.
          return observation
        },
      )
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
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select(batchColumns)
      .from(captureBatches)
      .where(
        and(
          eq(captureBatches.actorId, config.actorId),
          eq(captureBatches.targetId, config.targetId),
          eq(captureBatches.targetContextId, config.targetContextId),
          options.archived === 'exclude' ? eq(captureBatches.archived, false) : undefined,
          options.q
            ? sql`strpos(lower(${captureBatches.title}), lower(${options.q})) > 0`
            : undefined,
        ),
      )
      .orderBy(desc(captureBatches.updatedAt), captureBatches.id)
      .offset(Number(options.offset ?? 0))
      .limit(limit + 1),
  )
  return { batches: rows.slice(0, limit).map(summary), truncated: rows.length > limit }
}
