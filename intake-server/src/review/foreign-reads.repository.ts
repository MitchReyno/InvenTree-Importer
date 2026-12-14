import type { PoolClient } from 'pg'
import { and, eq, inArray } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { captureObservations } from '#/capture/schema.ts'
import { mediaBatches, mediaEvidence } from '#/media/schema.ts'

// Carry-overs: other owners' single-owner reads, which wait here for those owners' PRs.

type EvidenceRefs = readonly { evidenceId: string }[]

/** Labels of oversized upload files, wherever their evidence lives. */
export function selectOversizedEvidenceLabels(
  client: PoolClient,
  oversized: readonly { version: { evidenceId: string } }[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(
        inArray(
          mediaEvidence.id,
          oversized.map((file) => file.version.evidenceId),
        ),
      ),
  )
}

/** Labels of a new plan's attachments, from the batch's evidence. */
export function selectAttachmentEvidenceLabels(
  client: PoolClient,
  batchId: string,
  plan: { attachments: EvidenceRefs },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(
        and(
          eq(mediaEvidence.batchId, batchId),
          inArray(
            mediaEvidence.id,
            plan.attachments.map((attachment) => attachment.evidenceId),
          ),
        ),
      ),
  )
}

/** Labels of a retained plan's attachments, from its batch's evidence. */
export function selectRetainedAttachmentLabels(
  client: PoolClient,
  row: { batch_id: string },
  plan: { attachments: EvidenceRefs },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(
        and(
          eq(mediaEvidence.batchId, row.batch_id),
          inArray(
            mediaEvidence.id,
            plan.attachments.map((attachment) => attachment.evidenceId),
          ),
        ),
      ),
  )
}

export function selectStageEvidenceLabels(
  client: PoolClient,
  batchId: string,
  evidenceIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaEvidence.id, label: mediaEvidence.label })
      .from(mediaEvidence)
      .where(
        and(
          eq(mediaEvidence.batchId, batchId),
          inArray(mediaEvidence.id, [...new Set(evidenceIds)]),
        ),
      ),
  )
}

export function selectTemplateLabels(
  client: PoolClient,
  batchId: string,
  templates: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ pk: captureObservations.pk, label: captureObservations.label })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.batchId, batchId),
          eq(captureObservations.model, 'parameter_template'),
          inArray(captureObservations.pk, [...new Set(templates)]),
        ),
      ),
  )
}

export function selectObservationLabels(
  client: PoolClient,
  row: { batch_id: string },
  ids: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureObservations.id, label: captureObservations.label })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.batchId, row.batch_id),
          inArray(captureObservations.id, [...new Set(ids)]),
        ),
      ),
  )
}

/** Whether the batch has retained media. */
export function selectRetainedMediaBatch(client: PoolClient, snapshot: { id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: mediaBatches.batchId })
      .from(mediaBatches)
      .where(eq(mediaBatches.batchId, snapshot.id)),
  )
}

/** The lot's current proposals under its outcome and identity, newest attempt first. */
export function selectLotProposals(
  client: PoolClient,
  lotId: string,
  facts: { outcome_revision: string; identity_revision: string },
) {
  return client.query<{ value_bytes: Buffer; value_digest: Buffer }>(
    `SELECT p.value_bytes, p.value_digest FROM public.processing_proposal p
     JOIN public.processing_proposal_match pm ON pm.proposal_id = p.id
     JOIN public.processing_message m ON m.id = p.message_id
     LEFT JOIN public.processing_attempt a ON a.id = p.attempt_id
     WHERE pm.lot_id = $1 AND pm.outcome_revision = $2 AND pm.identity_revision = $3
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id = p.id)
     ORDER BY a.number DESC NULLS LAST, m.sequence DESC, p.id DESC`,
    [lotId, facts.outcome_revision, facts.identity_revision],
  )
}
