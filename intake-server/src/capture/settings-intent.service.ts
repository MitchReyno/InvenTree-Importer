import type { PoolClient } from 'pg'
import {
  batchContextFromIntent,
  companyDraftKey,
  MAX_REFERENCE_DRAFTS,
  emptySettingsIntent,
  validate,
  settingsIntent,
  type BatchSettingsState,
  type CaptureContextRecordDto,
  type CaptureReferenceDraftDto,
  type CaptureReferenceDraftRecordDto,
  type CaptureSettingNoteRecordDto,
  type CaptureSettingNoteScopeDto,
  type CaptureSettingsIntentDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { retainedImageVersion } from '#/media/context.service.ts'
import { selectOwnedLocationObservation } from './observations.repository.ts'
import {
  insertReferenceDraft,
  insertReferenceDraftIdentity,
  insertSettingNote,
  insertSettingsIntent,
  selectLatestSettingNotes,
  selectLatestSettingsIntent,
  selectReferenceDraftHeads,
} from './settings.repository.ts'
import { retainCaptureContext, validateSupplierReference } from './context.service.ts'
import { fail } from './model.ts'
import { readCatalogueDrafts } from './catalogue-drafts.service.ts'

export interface SettingsOwner {
  batchId: string
  actorId: string
  targetId: string
  targetContextId: string
}

export type SettingsIntentRecord = {
  value: CaptureSettingsIntentDto
  default_location_draft: string | null
  version: string
  actor_id: string
  created_at: string
}

const NOTE_SCOPES: readonly CaptureSettingNoteScopeDto[] = ['batch', 'order']

export async function readSettingsIntent(
  client: PoolClient,
  batchId: string,
): Promise<SettingsIntentRecord | undefined> {
  const rows = await selectLatestSettingsIntent(client, batchId)
  const row = rows[0]
  if (!row) {
    return undefined
  }
  const record = {
    value: row.value,
    default_location_draft: row.defaultLocationDraftId,
    version: row.version.toString(),
    actor_id: row.actorId,
    created_at: row.createdAt.toISOString(),
  }
  validate('CaptureSettingsIntentRecord', record)
  return record as SettingsIntentRecord
}

/** Whether the batch's Auto tags is on now. */
export async function autoTagsOn(client: PoolClient, batchId: string) {
  const intent = await readSettingsIntent(client, batchId)
  return intent?.value.shared_tags.auto ?? false
}

/** Current text (or Remove tombstone) per scope; earlier versions stay in retained history. */
export async function readSettingNotes(
  client: PoolClient,
  batchId: string,
): Promise<CaptureSettingNoteRecordDto[]> {
  const rows = await selectLatestSettingNotes(client, batchId)
  return rows.map((row) => {
    const record = {
      scope: row.scope,
      text: row.text,
      version: row.version.toString(),
      actor_id: row.actorId,
      created_at: row.createdAt.toISOString(),
    }
    validate('CaptureSettingNoteRecord', record)
    return record as CaptureSettingNoteRecordDto
  })
}

type DraftHead = CaptureReferenceDraftRecordDto & { retired: boolean }

async function readDraftHeads(client: PoolClient, batchId: string): Promise<DraftHead[]> {
  const rows = await selectReferenceDraftHeads(client, batchId)
  return rows.map((row) => {
    const record = {
      draft_id: row.draftId,
      kind: row.kind,
      value: row.value,
      version: row.version.toString(),
      actor_id: row.actorId,
      created_at: row.createdAt.toISOString(),
    }
    validate('CaptureReferenceDraftRecord', record)
    return { ...(record as CaptureReferenceDraftRecordDto), retired: row.retired }
  })
}

/** Active (non-retired) drafts in stable draft-ID order. */
export async function readReferenceDrafts(
  client: PoolClient,
  batchId: string,
): Promise<CaptureReferenceDraftRecordDto[]> {
  const heads = await readDraftHeads(client, batchId)
  return heads.filter((head) => !head.retired).map(({ retired: _retired, ...record }) => record)
}

async function requireLocationObservation(
  client: PoolClient,
  owner: SettingsOwner,
  reference: { observation_id: string; target_context_id: string; pk: string },
) {
  if (reference.target_context_id !== owner.targetContextId) {
    fail('invalid_reference')
  }
  const rows = await selectOwnedLocationObservation(client, {
    observationId: reference.observation_id,
    batchId: owner.batchId,
    targetId: owner.targetId,
    targetContextId: owner.targetContextId,
    pk: reference.pk,
  })
  if (!rows.length) {
    fail('invalid_reference')
  }
}

async function validateDraft(
  client: PoolClient,
  owner: SettingsOwner,
  draft: CaptureReferenceDraftDto,
  retainedKind: string | undefined,
) {
  if (retainedKind !== undefined && retainedKind !== draft.kind) {
    fail('reference_draft_kind_changed', 409)
  }
  if (draft.kind === 'location' && draft.value.parent !== null) {
    await requireLocationObservation(client, owner, draft.value.parent)
  }
  if (draft.kind === 'company' && draft.value.logo !== null) {
    const logo = draft.value.logo
    const image = await retainedImageVersion(
      client,
      owner.batchId,
      logo.evidence_id,
      logo.version_id,
    )
    if (!image) {
      fail('invalid_logo_reference')
    }
  }
}

function requireDraftKind(
  drafts: ReadonlyMap<string, CaptureReferenceDraftDto>,
  draftId: string,
  kind: CaptureReferenceDraftDto['kind'],
  code: string,
) {
  if (drafts.get(draftId)?.kind !== kind) {
    fail(code)
  }
}

async function retainDraft(
  client: PoolClient,
  owner: SettingsOwner,
  draft: CaptureReferenceDraftDto,
  version: string,
  retired: boolean,
) {
  const logo = draft.kind === 'company' ? draft.value.logo : null
  await insertReferenceDraft(client, {
    batchId: owner.batchId,
    draftId: draft.draft_id,
    kind: draft.kind,
    version: BigInt(version),
    value: draft.value,
    retired,
    logoEvidenceId: logo?.evidence_id ?? null,
    logoVersionId: logo?.version_id ?? null,
    actorId: owner.actorId,
  })
}

/**
 * Writes new, changed and retired draft versions; unchanged drafts keep their version. The settings
 * name only the drafts they use themselves, so one a Part still names (`namedByParts`) is kept.
 */
async function applyDrafts(
  client: PoolClient,
  owner: SettingsOwner,
  requested: BatchSettingsState['drafts'],
  namedByParts: ReadonlySet<string>,
  version: string,
) {
  const heads = new Map((await readDraftHeads(client, owner.batchId)).map((h) => [h.draft_id, h]))
  const requestedById = new Map<string, CaptureReferenceDraftDto>()
  for (const draft of requested) {
    if (requestedById.has(draft.draft_id)) {
      fail('duplicate_reference_draft')
    }
    requestedById.set(draft.draft_id, draft)
  }
  const kept = [...heads.values()].filter(
    (head) => !head.retired && !requestedById.has(head.draft_id) && namedByParts.has(head.draft_id),
  )
  if (requested.length + kept.length > MAX_REFERENCE_DRAFTS) {
    fail('capture_capacity', 409)
  }

  for (const draft of requested) {
    const head = heads.get(draft.draft_id)
    await validateDraft(client, owner, draft, head?.kind)
    if (!head) {
      await insertReferenceDraftIdentity(client, {
        batchId: owner.batchId,
        draftId: draft.draft_id,
        kind: draft.kind,
        actorId: owner.actorId,
      })
    }
    const unchanged = head && !head.retired && canonical(head.value) === canonical(draft.value)
    if (!unchanged) {
      await retainDraft(client, owner, draft, version, false)
    }
  }

  for (const head of heads.values()) {
    if (!head.retired && !requestedById.has(head.draft_id) && !kept.includes(head)) {
      const retiring = { draft_id: head.draft_id, kind: head.kind, value: head.value }
      await retainDraft(client, owner, retiring as CaptureReferenceDraftDto, version, true)
    }
  }
  await refuseManufacturerTwins(client, owner.batchId, requested)
  return requestedById
}

/** A batch's supplier drafts can't share a name with its manufacturer drafts. */
async function refuseManufacturerTwins(
  client: PoolClient,
  batchId: string,
  requested: BatchSettingsState['drafts'],
) {
  const manufacturers = new Set(
    (await readCatalogueDrafts(client, batchId)).flatMap((draft) =>
      draft.kind === 'manufacturer' ? [companyDraftKey(draft.value.name)] : [],
    ),
  )
  const clash = requested.some(
    (draft) => draft.kind === 'company' && manufacturers.has(companyDraftKey(draft.value.name)),
  )
  if (clash) {
    fail('company_draft_name_taken')
  }
}

async function applyNotes(
  client: PoolClient,
  owner: SettingsOwner,
  notes: Record<CaptureSettingNoteScopeDto, string | null>,
  version: string,
) {
  const current = new Map(
    (await readSettingNotes(client, owner.batchId)).map((note) => [note.scope, note.text]),
  )
  for (const scope of NOTE_SCOPES) {
    const requested = notes[scope]
    const retained = current.get(scope) ?? null
    if (requested === retained) {
      continue
    }
    await insertSettingNote(client, {
      batchId: owner.batchId,
      scope,
      version: BigInt(version),
      text: requested,
      actorId: owner.actorId,
    })
  }
}

async function validateIntentReferences(
  client: PoolClient,
  owner: SettingsOwner,
  { settings }: BatchSettingsState,
  drafts: ReadonlyMap<string, CaptureReferenceDraftDto>,
) {
  const selection = settings.supplier.selection
  if (selection.mode === 'existing') {
    await validateSupplierReference(client, owner, { mode: 'set', value: selection.reference })
  } else if (selection.mode === 'draft') {
    requireDraftKind(drafts, selection.draft_id, 'company', 'invalid_supplier_draft')
  }
  if (settings.default_location.mode === 'draft') {
    requireDraftKind(
      drafts,
      settings.default_location.draft_id,
      'location',
      'invalid_location_draft',
    )
  }
}

async function applyIntent(
  client: PoolClient,
  owner: SettingsOwner,
  { settings }: BatchSettingsState,
  batchContext: CaptureContextRecordDto | undefined,
  version: string,
) {
  const defaultDraft =
    settings.default_location.mode === 'draft' ? settings.default_location.draft_id : null
  const intent = settingsIntent(settings)
  const current = await readSettingsIntent(client, owner.batchId)
  const intentChanged =
    !current ||
    canonical(current.value) !== canonical(intent) ||
    current.default_location_draft !== defaultDraft
  if (intentChanged) {
    await insertSettingsIntent(client, {
      batchId: owner.batchId,
      version: BigInt(version),
      value: intent,
      defaultLocationDraftId: defaultDraft,
      defaultLocationDraftKind: defaultDraft === null ? null : 'location',
      actorId: owner.actorId,
    })
  }

  // A batch with no context reads as the empty intent's, so only a change from that is kept.
  const kept = batchContext?.value ?? batchContextFromIntent(emptySettingsIntent())
  const next = batchContextFromIntent(intent)
  if (canonical(kept) !== canonical(next)) {
    await retainCaptureContext(client, owner, null, version, next)
  }
}

/**
 * Retains the batch's settings as `next` inside the caller's locked edit transaction.
 * Selection of the Default location remains the caller's responsibility.
 */
export async function applyBatchSettingsIntent(
  client: PoolClient,
  owner: SettingsOwner,
  next: BatchSettingsState,
  {
    batchContext,
    namedByParts,
  }: { batchContext: CaptureContextRecordDto | undefined; namedByParts: ReadonlySet<string> },
  version: string,
) {
  const drafts = await applyDrafts(client, owner, next.drafts, namedByParts, version)
  await validateIntentReferences(client, owner, next, drafts)
  await applyIntent(client, owner, next, batchContext, version)
  const { batch_note: batch, order_note: order } = next.settings
  await applyNotes(client, owner, { batch, order }, version)
}
