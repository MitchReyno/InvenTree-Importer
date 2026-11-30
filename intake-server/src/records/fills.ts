import type { PoolClient } from 'pg'
import type { FillSourceDto, MediaSnapshotDto } from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { mediaSnapshot } from '#/media/read.ts'
import { fillTargetOf } from '#/processing/match/read.ts'

/** A lot's confirmed fills of what its fill-what's-missing Part lacks, as preparation plans them. */
export interface ConfirmedFill {
  lotId: string
  /** The existing Part the lot's Match decision fills. */
  partPk: string
  /** Each key parameter the operator confirmed, of the templates Match found missing. */
  parameters: { templatePk: string; value: string; source: FillSourceDto }[]
  /** The PDF selected as the lot's, or its Part's, Part attachment: the confirmed datasheet. */
  datasheet: { versionId: string } | null
}

/**
 * The PDF evidence version selected as each subject's Part attachment, by subject (a lot or a
 * Part proposal): what Review and preparation both read as a confirmed datasheet.
 */
export function datasheetVersions(media: MediaSnapshotDto) {
  const pdfs = new Set(
    media.evidence.flatMap((evidence) =>
      evidence.versions
        .filter((version) => version.media_type === 'application/pdf')
        .map((version) => version.id),
    ),
  )
  const bySubject = new Map<string, string>()
  for (const selection of media.attachments) {
    const pdf =
      selection.mode === 'selected' &&
      selection.destination === 'part_attachment' &&
      selection.version_id !== null &&
      pdfs.has(selection.version_id)
    if (pdf && selection.version_id) {
      bySubject.set(selection.subject_id, selection.version_id)
    }
  }
  return bySubject
}

interface ConfirmationRow {
  lot_id: string
  part_pk: string
  template_pk: string
  value: string | null
  source_kind: 'proposal' | 'operator'
  source_proposal_id: string | null
}

/** The latest fill confirmation per lot, Part and template, a cleared one included. */
async function latestConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  const latest = await client.query<ConfirmationRow>(
    `SELECT DISTINCT ON (lot_id, part_pk, template_pk)
       lot_id, part_pk::text, template_pk::text, value, source_kind, source_proposal_id
     FROM public.capture_fill_confirmation
     WHERE batch_id=$1 AND lot_id = ANY($2::uuid[])
     ORDER BY lot_id, part_pk, template_pk, revision DESC`,
    [batchId, lotIds],
  )
  return latest.rows
}

/**
 * The batch's current key parameter fill confirmations, cleared ones left out, for the records
 * read; it matches them to each lot's Match decision itself.
 */
export async function fillConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  const rows = await latestConfirmations(client, batchId, lotIds)
  return rows.flatMap((row) =>
    row.value === null
      ? []
      : [
          {
            lot_id: row.lot_id,
            part_pk: row.part_pk,
            template_pk: row.template_pk,
            value: row.value,
            source: sourceOf(row),
          },
        ],
  )
}

function sourceOf(row: ConfirmationRow): FillSourceDto {
  return row.source_kind === 'proposal' && row.source_proposal_id
    ? { kind: 'proposal', proposal_id: row.source_proposal_id }
    : { kind: 'operator' }
}

/**
 * Each of these lots decided as fill what's missing, with its confirmed key parameters (the
 * latest confirmation per template, for the decision's Part and a template Match still lists
 * missing; a cleared one is left out) and its confirmed datasheet. Other lots are left out. Runs
 * in the caller's transaction, which also reads Match and media.
 */
export async function confirmedFills(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  lotIds: readonly string[],
): Promise<ConfirmedFill[]> {
  if (!lotIds.length) {
    return []
  }
  const targets = new Map<string, NonNullable<Awaited<ReturnType<typeof fillTargetOf>>>>()
  for (const lotId of [...lotIds].sort()) {
    const target = await fillTargetOf(client, lotId)
    if (target) {
      targets.set(lotId, target)
    }
  }
  if (!targets.size) {
    return []
  }
  const latest = await latestConfirmations(client, batchId, [...targets.keys()])
  const parts = await client.query<{ id: string; part_subject_id: string | null }>(
    'SELECT id, part_subject_id FROM public.capture_lot WHERE batch_id=$1 AND id = ANY($2::uuid[])',
    [batchId, [...targets.keys()]],
  )
  const datasheets = datasheetVersions(await mediaSnapshot(client, binding, batchId))
  return [...targets].map(([lotId, target]) => {
    const parameters = latest
      .filter(
        (row) =>
          row.lot_id === lotId &&
          row.part_pk === target.partPk &&
          row.value !== null &&
          target.missingTemplates.includes(row.template_pk),
      )
      .map((row) => ({
        templatePk: row.template_pk,
        value: row.value!,
        source: sourceOf(row),
      }))
    const part = parts.rows.find((row) => row.id === lotId)?.part_subject_id
    const version = datasheets.get(lotId) ?? (part ? datasheets.get(part) : undefined)
    return {
      lotId,
      partPk: target.partPk,
      parameters,
      datasheet: version ? { versionId: version } : null,
    }
  })
}
