import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import {
  insertTransferReadIntent,
  insertTransferReadResult,
  selectTransferReads,
} from './target-reads.repository.ts'
import { fail } from '#/capture/model.ts'
import type { ManualMaterial } from './model.ts'
import { issue } from './model.ts'
import { retainedEvidence } from './media/media-plan.ts'
import type { PartBinding, EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { logicalEffectKey } from '#/execution/effects/effects-plan.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { wholeDocument } from '#/execution/effects/manufacturer-datasheets.ts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import {
  fullDocumentArtifactKey,
  partDestinationKey,
  partTransferKey,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import type { GapsFill } from '#/execution/effects/stage-effects-scope.ts'
import {
  priorPartTransfer,
  priorTransferComment,
  TransferRefusal,
} from '#/execution/attachments/part-attachment-index.service.ts'
import {
  partAttachmentMetadata,
  samePartAttachmentBytes,
  type PartAttachmentWire,
} from '#/execution/attachments/part-attachment-wire.ts'
import { inventoryBody } from '#/execution/response.ts'

export interface ManualAttachmentRead {
  metadata: (pk: string) => Promise<Response>
  file: (input: { pk: string; partPk: string; path: string }) => Promise<Response>
}

export async function selectedPartTransfers(
  client: PoolClient,
  source: { targetId: string; originalSourceKey: string },
  material: ManualMaterial,
  parts: PartBinding[],
  stageTransfers: boolean,
  placesDatasheets: boolean,
  claims: ClaimsReader = claimsReader(client),
) {
  const evidence = retainedEvidence(material.mediaInputs ?? new Map())
  const selections: PartTransfer[][] = []
  for (const [subjectId, inputs] of material.mediaInputs ?? []) {
    const selection = inputs.attachments.find(
      (selection) =>
        selection.subject_id === subjectId &&
        selection.destination === 'part_attachment' &&
        selection.mode === 'selected',
    )
    if (!selection) {
      continue
    }
    if (!material.partDestinations.has(subjectId)) {
      fail('part_attachment_destination_missing', 409)
    }
    const binding = parts.find((part) => part.subjectId === subjectId)
    const part = binding?.prior?.pk ?? material.partDestinations.get(subjectId) ?? null
    const version = evidence.find((version) => version.versionId === selection.version_id)
    if (!version) {
      fail('part_attachment_evidence_missing', 409)
    }
    const destination = {
      partSubjectId: subjectId,
      destinationKey: partDestinationKey(subjectId, part, binding),
      part,
      partOperationKey: part === null ? logicalEffectKey(subjectId, 'create_part') : null,
      prior: null,
    }
    const files = placesDatasheets
      ? placedFiles(selection.id, version, evidence, binding !== undefined)
      : [{ artifactKey: selection.id, version }]
    const transfers: PartTransfer[] = []
    selections.push(transfers)
    for (const file of files) {
      const transfer: PartTransfer = { ...destination, ...file }
      try {
        transfer.prior = await priorPartTransfer(client, source, transfer, claims)
      } catch (error) {
        if (!(error instanceof TransferRefusal)) {
          throw error
        }
        return { transfers: selections.flat(), issue: issue(error.code, error.message) }
      }
      // Earlier runners verify the original subject, destination, version and digest via this key.
      if (
        !stageTransfers &&
        transfer.prior &&
        transfer.prior.operationKey !== partTransferKey(transfer)
      ) {
        return {
          transfers: selections.flat(),
          issue: issue(
            'part_transfer_upgrade_required',
            'This file was uploaded under a different selection. Use a stage-effects deployment to verify and reuse the existing attachment.',
          ),
        }
      }
      transfers.push(transfer)
    }
  }
  return {
    // Pages stay before the whole document they were cut from, whichever key sorts first.
    transfers: selections
      .sort(([left], [right]) => partTransferKey(left!).localeCompare(partTransferKey(right!)))
      .flat(),
    issue: null,
  }
}

/** A new Part's PDF as its datasheet, with the document it was cut from when that can be sent. */
function placedFiles(
  selectionId: string,
  version: MediaPlanEvidence,
  evidence: readonly MediaPlanEvidence[],
  newPart: boolean,
): Pick<PartTransfer, 'artifactKey' | 'version' | 'comment'>[] {
  if (!newPart || version.mediaType !== 'application/pdf') {
    return [{ artifactKey: selectionId, version, comment: null }]
  }
  const datasheet = { artifactKey: selectionId, version, comment: DATASHEET_COMMENT }
  if (wholeDocument(version, evidence) !== 'beside') {
    return [datasheet]
  }
  const whole = evidence.find((item) => item.versionId === version.originalVersionId)!
  const artifactKey = fullDocumentArtifactKey(selectionId)
  return [datasheet, { artifactKey, version: whole, comment: FULL_DATASHEET_COMMENT }]
}

/** One new upload per destination and file, including when the same approval fills a datasheet. */
export function plannedPartTransfers(transfers: PartTransfer[], fills: GapsFill[]) {
  const uploadKeys = new Set<string>()

  const uploadKey = (destination: string, digest: string) => canonical([destination, digest])

  for (const fill of fills) {
    if (fill.kind === 'datasheet') {
      uploadKeys.add(uploadKey(`existing:${fill.part}`, fill.version.blobDigest))
    }
  }
  return transfers.filter((transfer) => {
    if (transfer.prior) {
      return true
    }
    const key = uploadKey(
      transfer.part ? `existing:${transfer.part}` : transfer.destinationKey,
      transfer.version.blobDigest,
    )
    if (uploadKeys.has(key)) {
      return false
    }
    uploadKeys.add(key)
    return true
  })
}

async function boundedResponse(send: () => Promise<Response>, deadline: number) {
  const remaining = Math.min(5000, deadline - clock.now())
  if (remaining <= 0) {
    throw new Error('preparation_read_budget_exceeded')
  }
  let expired = false
  let cancelTimer: (() => void) | undefined
  try {
    return await Promise.race([
      send().then((response) => {
        if (expired) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error('preparation_read_budget_exceeded')
        }
        return response
      }),
      new Promise<never>((_resolve, reject) => {
        cancelTimer = clock.after(remaining, () => {
          expired = true
          reject(new Error('preparation_read_budget_exceeded'))
        })
      }),
    ])
  } finally {
    cancelTimer?.()
  }
}

export async function observePartTransfers(
  pool: Pool,
  read: ManualAttachmentRead | undefined,
  input: {
    batchId: string
    commandId: string
    targetId: string
    contextId: string
    originalSourceKey: string
    transfers: PartTransfer[]
  },
  deadline: number,
) {
  const issues = []
  for (const transfer of input.transfers) {
    if (!transfer.prior) {
      continue
    }
    if (!read || transfer.part === null) {
      issues.push(
        issue(
          'attachment_read_unavailable',
          'Complete known attachment reads are required before this transfer can be reused.',
        ),
      )
      continue
    }
    const prior = transfer.prior
    const wire: PartAttachmentWire = {
      artifactKey: prior.artifactKey,
      comment: await priorTransferComment(pool, prior),
      partPk: transfer.part,
      version: transfer.version,
    }
    let metadata: ReturnType<typeof partAttachmentMetadata> | null = null
    let metadataIntentId: string | null = null
    for (const kind of ['metadata', 'file'] as const) {
      if (kind === 'file' && !metadata) {
        break
      }
      const intentId = randomUUID()
      const spec = {
        kind,
        pk: prior.pk,
        partPk: transfer.part,
        versionId: transfer.version.versionId,
        blobDigest: transfer.version.blobDigest,
        ...(kind === 'file' ? { path: metadata!.path, metadataIntentId } : {}),
      }
      const bytes = Buffer.from(canonical(spec))
      await transaction(pool, async (client) => {
        await insertTransferReadIntent(
          client,
          intentId,
          input,
          partTransferKey(transfer),
          transfer,
          prior,
          kind,
          kind === 'file' ? metadataIntentId : null,
          bytes,
        )
      })
      let verified = false
      let responseBytes: Buffer | null = null
      let status: number | null = null
      try {
        const response = await boundedResponse(
          () =>
            kind === 'metadata'
              ? read.metadata(prior.pk)
              : read.file({ pk: prior.pk, partPk: transfer.part!, path: metadata!.path }),
          deadline,
        )
        status = response.status
        const bodyBudget = Math.floor(Math.min(5000, deadline - clock.now()))
        if (bodyBudget < 1) {
          await response.body?.cancel().catch(() => undefined)
          throw new Error('preparation_read_budget_exceeded')
        }
        responseBytes = await inventoryBody(
          response,
          kind === 'file' ? 20971520 : 65536,
          bodyBudget,
        )
        if (status !== 200 || clock.now() > deadline) {
          throw new Error('known_attachment_read_unavailable')
        }
        if (kind === 'metadata') {
          metadata = partAttachmentMetadata(responseBytes, prior.pk, wire)
          metadataIntentId = intentId
          verified = true
        } else {
          verified = samePartAttachmentBytes(responseBytes, wire)
        }
      } catch {
        verified = false
      }
      const receipt = Buffer.from(
        canonical({
          kind,
          pk: prior.pk,
          partPk: transfer.part,
          versionId: transfer.version.versionId,
          blobDigest: transfer.version.blobDigest,
          verified,
          ...(kind === 'file' ? { metadataIntentId } : {}),
        }),
      )
      await transaction(pool, async (client) => {
        await insertTransferReadResult(
          client,
          intentId,
          verified ? 'verified' : 'unavailable',
          status,
          journalResponse(responseBytes),
          receipt,
        )
      })
      if (!verified) {
        issues.push(
          issue(
            'known_attachment_changed',
            'A previously confirmed attachment is missing, changed or unavailable. It will not be uploaded again.',
          ),
        )
        break
      }
    }
  }
  return issues
}

export async function requirePartTransferReads(
  client: PoolClient,
  batchId: string,
  commandId: string,
  plan: EffectsPlan,
) {
  const reads = await selectTransferReads(client, batchId, commandId)
  const expected = plan.partAttachments.filter((transfer) => transfer.prior !== null)
  if (reads.length !== expected.length * 2) {
    throw new DecodeError('part_transfer_read_authority_missing')
  }
  for (const transfer of expected) {
    const prior = transfer.prior!
    const rows = reads.filter((row) => row.intent.transferKey === partTransferKey(transfer))
    const metadata = rows.find((row) => row.intent.kind === 'metadata')
    const file = rows.find((row) => row.intent.kind === 'file')
    if (!metadata || !file || file.intent.metadataParentId !== metadata.intent.id) {
      throw new DecodeError('part_transfer_read_parent_mismatch')
    }
    for (const row of rows) {
      const intent = row.intent
      if (
        row.outcome !== 'verified' ||
        intent.targetId !== plan.targetId ||
        intent.contextId !== plan.contextId ||
        intent.originalKey !== plan.originalSourceKey ||
        intent.partSubjectId !== transfer.partSubjectId ||
        intent.destinationKey !== transfer.destinationKey ||
        intent.versionId !== transfer.version.versionId ||
        intent.blobDigest.toString('hex') !== transfer.version.blobDigest ||
        intent.originalRunId !== prior.runId ||
        intent.originalOperationKey !== prior.operationKey ||
        intent.originalIntentId !== prior.intentId ||
        !row.responseDigest ||
        row.responseSize === null ||
        !row.receiptBytes ||
        !row.receiptDigest
      ) {
        throw new DecodeError('part_transfer_read_authority_changed')
      }
      verifyBytes(intent.requestBytes, intent.requestDigest)
      verifyBytes(row.receiptBytes, row.receiptDigest)
      const expectedReceipt = canonical({
        kind: intent.kind,
        pk: prior.pk,
        partPk: transfer.part,
        versionId: transfer.version.versionId,
        blobDigest: transfer.version.blobDigest,
        verified: true,
        ...(intent.kind === 'file' ? { metadataIntentId: metadata.intent.id } : {}),
      })
      if (row.receiptBytes.toString('utf8') !== expectedReceipt) {
        throw new DecodeError('part_transfer_read_receipt_changed')
      }
      if (
        intent.kind === 'file' &&
        (row.responseDigest.toString('hex') !== transfer.version.blobDigest ||
          String(row.responseSize) !== transfer.version.byteSize)
      ) {
        throw new DecodeError('part_transfer_read_content_changed')
      }
    }
  }
}
