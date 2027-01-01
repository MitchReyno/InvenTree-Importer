import {
  MAX_RECORD_KEPT_OUTPUTS,
  type BatchRecordDto,
  type RecordKeptOutputDto,
} from './records.ts'
import type { ProcessingSnapshotDto } from './processing.ts'

/** Every output in a read that was kept from an earlier one, by its ID. */
export function keptOutputs(processing: ProcessingSnapshotDto | undefined) {
  const kept = new Map<string, RecordKeptOutputDto>()
  for (const job of processing?.jobs ?? []) {
    for (const { id, kept_from, kept_under, patched_fields } of job.proposals) {
      if (kept_from && job.subject_id && (job.stage === 'research' || job.stage === 'images')) {
        kept.set(id, {
          proposal_id: id,
          step: job.stage,
          lot_id: job.subject_id,
          job_id: job.id,
          kept_from,
          ...(kept_under ? { kept_under } : {}),
          ...(patched_fields ? { patched_fields } : {}),
        })
      }
    }
  }
  return kept
}

/** The outputs a record's values come from, whether they fill it, wait or are proposed. */
function outputsOf({ fields, proposed_values, identity }: BatchRecordDto) {
  const origins = fields.flatMap(({ origin }) => (origin.kind === 'step' ? [origin] : []))
  const named = [...origins, ...(proposed_values ?? []), identity?.mpn, identity?.manufacturer]
  return new Set(named.flatMap((value) => value?.proposal_id ?? []))
}

/** The record, naming each output its values come from that was kept from an earlier one. */
export function withKeptOutputs(
  record: BatchRecordDto,
  kept: ReadonlyMap<string, RecordKeptOutputDto>,
): BatchRecordDto {
  const own = [...outputsOf(record)]
    .flatMap((id) => kept.get(id) ?? [])
    .slice(0, MAX_RECORD_KEPT_OUTPUTS)
  return own.length ? { ...record, kept_outputs: own } : record
}
