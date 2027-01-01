import type { PoolClient } from 'pg'
import type { ExpectedParameterDto, FillSourceDto, MediaSnapshotDto } from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { fillTargetOf } from '#/processing/match/read.service.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { currentResearch } from '#/processing/research-datasheet.service.ts'
import { latestFillConfirmations, lotParts } from '#/capture/reads.service.ts'
import { selectProposalForFill } from './fills.repository.ts'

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

/** The subjects whose Part attachment is chosen, as a file or as none; an unset one isn't. */
export function partAttachmentModes(media: Pick<MediaSnapshotDto, 'attachments'>) {
  return new Map(
    media.attachments.flatMap(({ destination, mode, subject_id: subject }) =>
      destination === 'part_attachment' && mode !== 'unset' ? [[subject, mode] as const] : [],
    ),
  )
}

interface ConfirmationRow {
  lot_id: string
  part_pk: string
  template_pk: string
  value: string | null
  source_kind: 'proposal' | 'operator'
  source_proposal_id: string | null
  /** The parameter a new value replaces; both null for a fill of an empty one. */
  expected_row_pk: string | null
  expected_data: string | null
}

/** Whether a research/1 output gives this value for the template. */
function givesValue(
  output: { schema_version?: unknown; parameters?: unknown } | undefined,
  fill: { templatePk: string; value: string },
) {
  const parameters = Array.isArray(output?.parameters) ? output.parameters : []
  return (
    output?.schema_version === 'research/1' &&
    parameters.some(
      (item: { template?: { pk?: string } | null; value?: string }) =>
        item.template?.pk === fill.templatePk && item.value === fill.value,
    )
  )
}

/**
 * Whether a proposal backs a key parameter value for a lot's fill: a current research/1 the lot's
 * Research published under the lot's Match outcome, identity revision and Capture binding now,
 * not stale by the rule proposed values follow, giving that value for the template. One a newer
 * output replaced backs it only while the newer one is current and gives the same value.
 */
export async function proposalBacksFill(
  client: PoolClient,
  batchId: string,
  fill: { lotId: string; proposalId: string; templatePk: string; value: string },
) {
  const found = await selectProposalForFill(client, fill.proposalId, batchId, fill.lotId)
  if (!givesValue(found.rows[0]?.value, fill)) {
    return false
  }
  const newest = await currentResearch(client, fill.lotId)
  if (!newest || !givesValue(newest.value, fill)) {
    return false
  }
  const ids = [...new Set([fill.proposalId, newest.id])]
  const facts = await proposalCurrentnessFacts(client, batchId, ids)
  // A proposal relying on nothing has no currentness facts, and reads as current, as in Review.
  return ids.every((id) => (facts.get(id)?.stale ?? null) === null)
}

/**
 * Confirmations that still stand: an operator's value, or a proposal's while that proposal still
 * backs it. One whose proposal went stale waits for the operator again.
 */
async function standing(client: PoolClient, batchId: string, rows: ConfirmationRow[]) {
  const kept: ConfirmationRow[] = []
  for (const row of rows) {
    const backed =
      row.source_kind !== 'proposal' ||
      row.value === null ||
      (row.source_proposal_id !== null &&
        (await proposalBacksFill(client, batchId, {
          lotId: row.lot_id,
          proposalId: row.source_proposal_id,
          templatePk: row.template_pk,
          value: row.value,
        })))
    if (backed) {
      kept.push(row)
    }
  }
  return kept
}

/** The latest parameter confirmation per lot, Part and template, a cleared one included. */
async function latestConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  const latest = await latestFillConfirmations(client, batchId, lotIds)
  return latest.rows
}

/**
 * The batch's current key parameter confirmations, cleared ones left out: one a template at most, a
 * fill of an empty parameter or, with `expected`, a value replacing the one it names.
 */
export async function parameterConfirmations(
  client: PoolClient,
  batchId: string,
  lotIds: string[],
) {
  const rows = await standing(client, batchId, await latestConfirmations(client, batchId, lotIds))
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
            expected: expectedOf(row),
          },
        ],
  )
}

/** The current fills alone, for the records read; it matches them to each Match decision itself. */
export async function fillConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  return fillsOf(await parameterConfirmations(client, batchId, lotIds))
}

export type ParameterConfirmation = Awaited<ReturnType<typeof parameterConfirmations>>[number]

/** The confirmations that fill an empty parameter, leaving out those that replace a value. */
export function fillsOf(confirmed: readonly ParameterConfirmation[]) {
  return confirmed.flatMap(({ expected, ...fill }) => (expected ? [] : [fill]))
}

function expectedOf(row: ConfirmationRow): ExpectedParameterDto | null {
  return row.expected_row_pk === null
    ? null
    : { row_pk: row.expected_row_pk, data: row.expected_data! }
}

function sourceOf(row: ConfirmationRow): FillSourceDto {
  return row.source_kind === 'proposal' && row.source_proposal_id
    ? { kind: 'proposal', proposal_id: row.source_proposal_id }
    : { kind: 'operator' }
}

/**
 * Each of these lots decided as fill what's missing, with its confirmed key parameters (the
 * latest confirmation per template, for the decision's Part; a cleared one is left out) and its
 * confirmed datasheet. Other lots are left out. A template Match no longer lists missing stays
 * in, so preparation can name the stale confirmation. Runs in the caller's transaction, which
 * also reads Match and media.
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
  const latest = await standing(
    client,
    batchId,
    await latestConfirmations(client, batchId, [...targets.keys()]),
  )
  const parts = await lotParts(client, batchId, [...targets.keys()])
  const datasheets = datasheetVersions(await mediaSnapshot(client, binding, batchId))
  return [...targets].map(([lotId, target]) => {
    const parameters = latest
      .filter(
        (row) =>
          row.lot_id === lotId &&
          row.part_pk === target.partPk &&
          row.value !== null &&
          expectedOf(row) === null,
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
