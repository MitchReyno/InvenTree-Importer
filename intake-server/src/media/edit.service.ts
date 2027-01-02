import { withdrawGroupInstructions } from '#/agents/instructions.service.ts'
import { activeMediaGroups, retainGroupHistory, retainEvidenceNote } from './context.service.ts'
import {
  isUsableVersion,
  MediaEvidence,
  MediaSnapshot,
  pdfExtractRangeRefusal,
  requireMediaRecipeBounds,
  type MediaRecipeDto,
  type PdfExtractRecipeDto,
} from '@invimport/contracts/media'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type CaptureSnapshotDto,
  type MediaEditDto,
  type MediaVersionDto,
} from '@invimport/contracts'
import { canonicalMedia, idempotentMedia } from './encoding.service.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { answeredByRead } from '#/db/answered-by-read.ts'
import { selectEvidenceId } from './evidence.repository.ts'
import {
  insertDecodeCommand,
  insertDerivationIfAbsent,
  selectReusableDerivations,
} from './decode.repository.ts'
import {
  countGroups,
  insertAttachmentSelection,
  insertGroup,
  insertLink,
  insertMembership,
  selectBatchLatestMemberships,
} from './groups.repository.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { advanceMediaRevision, lockMediaBatch } from './batches.service.ts'
import { mediaRemovalImpact, mediaSnapshot, operatorMediaSnapshot } from './read.service.ts'
import { requirePresentEvidence, requirePresentVersion } from './removal/removal.service.ts'
import { removeEvidence, restoreEvidence } from './removal/removal-edit.service.ts'
import { DECODER_BUILD } from './media.service.ts'
import { reservedVersionCount, requireActiveLot } from './edit-checks.ts'
import { selectImages } from './image-selections/image-selection-edit.service.ts'
import type { EventKind } from '#/live/topics.ts'

type Change = MediaEditDto['change']

async function requireEvidence(client: PoolClient, batchId: string, evidenceId: string) {
  const rows = await selectEvidenceId(client, batchId, evidenceId)
  if (!rows.length) {
    fail('not_found', 404)
  }
}

async function createGroup(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  label: string,
) {
  const groups = await countGroups(client, batchId)
  if (groups[0].count >= 100) {
    fail('media_capacity', 409)
  }
  await insertGroup(client, { id: randomUUID(), batchId, label, actorId: binding.actorId })
}

async function moveEvidence(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  revision: string,
  change: Extract<Change, { kind: 'move' }>,
) {
  await requireEvidence(client, batchId, change.evidence_id)
  if (change.group_id !== null) {
    const groups = await activeMediaGroups(client, batchId)
    if (!groups.some((group) => group.id === change.group_id)) {
      fail('not_found', 404)
    }
  }
  await insertMembership(client, {
    id: randomUUID(),
    batchId,
    evidenceId: change.evidence_id,
    groupId: change.group_id,
    revision,
    actorId: binding.actorId,
  })
}

async function linkEvidence(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  revision: string,
  change: Extract<Change, { kind: 'link' }>,
  capture: CaptureSnapshotDto,
) {
  await requireEvidence(client, batchId, change.evidence_id)
  await requirePresentEvidence(client, batchId, [change.evidence_id])
  const subjects = [...capture.parts, ...capture.lots]
  if (!subjects.some((subject) => subject.id === change.subject_id)) {
    fail('not_found', 404)
  }
  requireActiveLot(capture, change.subject_id)
  await insertLink(client, {
    id: randomUUID(),
    batchId,
    evidenceId: change.evidence_id,
    subjectId: change.subject_id,
    linked: change.linked,
    revision,
    actorId: binding.actorId,
  })
}

/** A crop is cut from a decoded page of the original its recipe names. */
function requireCropSource(source: MediaVersionDto, recipe: MediaRecipeDto) {
  const page = source.pages.find((item) => item.page === recipe.page)
  if (
    source.state !== 'ready' ||
    !page ||
    page.width !== recipe.source_width ||
    page.height !== recipe.source_height
  ) {
    fail('invalid_recipe_source', 409)
  }
  try {
    requireMediaRecipeBounds(recipe)
  } catch {
    fail('invalid_recipe_source', 409)
  }
}

/** Pages are cut from a PDF the decoder opened, also one too long for it to preview. */
function requireExtractSource(source: MediaVersionDto, recipe: PdfExtractRecipeDto) {
  if (source.media_type !== 'application/pdf' || !isUsableVersion(source)) {
    fail('invalid_recipe_source', 409)
  }
  const refusal = pdfExtractRangeRefusal(recipe)
  if (refusal) {
    fail(refusal, 409)
  }
  // The decoder finds this for a document it didn't preview, whose length isn't known yet.
  if (source.pages.length && recipe.last_page > source.pages.length) {
    fail('page_range_out_of_bounds', 409)
  }
}

async function requestDerivation(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  change: Extract<Change, { kind: 'derive' }>,
) {
  await requirePresentEvidence(client, batchId, [change.evidence_id])
  const snapshot = await mediaSnapshot(client, binding, batchId)
  const evidence = snapshot.evidence.find((item) => item.id === change.evidence_id)
  const source = evidence?.versions.find(
    (version) => version.id === change.recipe.source_version_id,
  )
  const recipe = change.recipe
  if (!source || source.kind !== 'original' || source.digest !== recipe.source_digest) {
    fail('invalid_recipe_source', 409)
  }
  const bytes = Buffer.from(canonicalMedia(recipe))
  if (recipe.version === 'pdf-page-extract/1') {
    requireExtractSource(source, recipe)
    // The same pages of the same file are the same extract, queued or made.
    const reusable = await selectReusableDerivations(client, batchId, [sha256(bytes)])
    if (reusable.rows.length) {
      return
    }
  } else {
    requireCropSource(source, recipe)
  }
  if (
    snapshot.derivations.length >= MediaSnapshot.properties.derivations.maxItems! ||
    reservedVersionCount(evidence!, snapshot) >= MediaEvidence.properties.versions.maxItems!
  ) {
    fail('media_capacity', 409)
  }
  const derivationId = change.derivation_id ?? randomUUID()
  const inserted = await insertDerivationIfAbsent(client, {
    id: derivationId,
    batchId,
    evidenceId: change.evidence_id,
    sourceVersionId: source.id,
    recipeBytes: bytes,
    recipeDigest: sha256(bytes),
    actorId: binding.actorId,
  })
  if (!inserted.length) {
    fail('media_resource_conflict', 409)
  }
  await insertDecodeCommand(client, {
    id: randomUUID(),
    batchId,
    versionId: source.id,
    derivationId,
    build: DECODER_BUILD,
  })
}

async function selectAttachment(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  revision: string,
  change: Extract<Change, { kind: 'select_attachment' }>,
  capture: CaptureSnapshotDto,
) {
  const subjects = change.destination === 'lot_attachment' ? capture.lots : capture.parts
  if (!subjects.some((subject) => subject.id === change.subject_id)) {
    fail('not_found', 404)
  }
  if (change.destination === 'lot_attachment') {
    requireActiveLot(capture, change.subject_id)
  }
  if ((change.mode === 'selected') !== (change.version_id !== null)) {
    fail('invalid_attachment_selection')
  }
  if (change.version_id) {
    await requirePresentVersion(client, batchId, change.version_id)
    const snapshot = await mediaSnapshot(client, binding, batchId)
    const version = snapshot.evidence
      .flatMap((item) => item.versions)
      .find((item) => item.id === change.version_id)
    if (!version || !isUsableVersion(version)) {
      fail('media_not_ready', 409)
    }
  }
  await insertAttachmentSelection(client, {
    id: randomUUID(),
    batchId,
    subjectId: change.subject_id,
    subjectKind: change.destination === 'part_attachment' ? 'part' : 'lot',
    mode: change.mode,
    versionId: change.version_id,
    destination: change.destination,
    revision,
    actorId: binding.actorId,
  })
}

/** A Capture edit can change what a delete does without moving the media revision. */
async function requireConfirmedImpact(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  change: Extract<Change, { kind: 'remove' }>,
) {
  const { evidence_ids: _, ...impact } = await mediaRemovalImpact(
    client,
    binding,
    batchId,
    change.evidence_ids,
  )
  if (!isDeepStrictEqual(impact, change.confirmed_impact)) {
    fail('impact_changed', 409)
  }
}

function mediaEventKind(change: Change): EventKind {
  if (change.kind === 'remove') {
    return 'media_removed'
  }
  if (change.kind === 'restore') {
    return 'media_restored'
  }
  return 'media_changed'
}

function activeLotIds(capture: CaptureSnapshotDto) {
  return new Set(capture.lots.filter((lot) => !lot.retired).map((lot) => lot.id))
}

/** Every item whose current group is this one, removed items included. */
async function groupMembers(client: PoolClient, batchId: string, groupId: string) {
  const memberships = await selectBatchLatestMemberships(client, batchId)
  return memberships.filter((row) => row.groupId === groupId).map((row) => row.evidenceId)
}

/** Every media edit retains its own semantic command and exact optimistic revision. */
export async function editMedia(
  pool: Pool,
  binding: CaptureBinding,
  batchId: string,
  key: string,
  input: MediaEditDto,
) {
  validate('MediaEdit', input)

  const read = (client: PoolClient) => operatorMediaSnapshot(client, binding, batchId)

  return answeredByRead(pool, read, (client, applied) =>
    idempotentMedia(
      client,
      {
        actorId: binding.actorId,
        action: 'media_edit',
        resourceKey: `${binding.targetId}:${binding.targetContextId}:${batchId}`,
        key,
      },
      input,
      async () => {
        const capture = await lockMediaBatch(client, binding, batchId, input.expected_revision)
        const revision = (BigInt(input.expected_revision) + 1n).toString()
        const change = input.change
        switch (change.kind) {
          case 'rename_group':
          case 'ungroup': {
            const group = (await activeMediaGroups(client, batchId)).find(
              (value) => value.id === change.group_id,
            )
            if (!group) {
              fail('not_found', 404)
            }
            if (change.kind === 'ungroup') {
              // Removed members leave too, so a restore never returns one to a retired group.
              for (const evidenceId of await groupMembers(client, batchId, group.id)) {
                await moveEvidence(client, binding, batchId, revision, {
                  kind: 'move',
                  evidence_id: evidenceId,
                  group_id: null,
                })
              }
            }
            await retainGroupHistory(
              client,
              batchId,
              binding.actorId,
              group.id,
              revision,
              change.kind === 'rename_group' ? change.label : group.label,
              change.kind === 'ungroup',
            )
            // A retired group's instruction no longer applies to stage sessions.
            if (change.kind === 'ungroup') {
              await withdrawGroupInstructions(client, batchId, group.id)
            }
            break
          }
          case 'move_many':
            for (const evidenceId of change.evidence_ids) {
              await requireEvidence(client, batchId, evidenceId)
            }
            await requirePresentEvidence(client, batchId, change.evidence_ids)
            for (const evidenceId of change.evidence_ids) {
              await moveEvidence(client, binding, batchId, revision, {
                kind: 'move',
                evidence_id: evidenceId,
                group_id: change.group_id,
              })
            }
            break
          case 'evidence_note':
            await requireEvidence(client, batchId, change.evidence_id)
            await requirePresentEvidence(client, batchId, [change.evidence_id])
            await retainEvidenceNote(
              client,
              batchId,
              binding.actorId,
              change.evidence_id,
              revision,
              change.text,
            )
            break
          case 'group':
            await createGroup(client, binding, batchId, change.label)
            break
          case 'move':
            await requireEvidence(client, batchId, change.evidence_id)
            await requirePresentEvidence(client, batchId, [change.evidence_id])
            await moveEvidence(client, binding, batchId, revision, change)
            break
          case 'remove':
            await requireConfirmedImpact(client, binding, batchId, change)
            await removeEvidence(client, binding, activeLotIds(capture.snapshot), {
              batchId,
              revision,
              evidenceIds: change.evidence_ids,
            })
            break
          case 'restore':
            await restoreEvidence(client, binding, {
              batchId,
              revision,
              evidenceIds: change.evidence_ids,
            })
            break
          case 'link':
            await linkEvidence(client, binding, batchId, revision, change, capture.snapshot)
            break
          case 'derive':
            await requestDerivation(client, binding, batchId, change)
            break
          case 'select_attachment':
            await selectAttachment(client, binding, batchId, revision, change, capture.snapshot)
            break
          case 'select_images':
            await selectImages(client, binding, { batchId, revision, change }, capture.snapshot)
            break
        }
        await advanceMediaRevision(client, batchId)
        await appendEvent(client, capture.streamId, mediaEventKind(change), {
          batch_id: batchId,
          revision,
        })
        await applied()
        return { revision }
      },
    ),
  )
}
