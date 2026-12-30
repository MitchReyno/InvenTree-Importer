import type { ManualEvidenceArchiveDto } from '@invimport/contracts'
import {
  archiveOwed,
  endedBecause,
  mayBeThere,
  provenanceOwed,
  whyNotAttached,
  type RecordFiles,
} from '#/changes/provenance-files'
import { PROMISES } from '#/changes/promises'

const MIB = 1024 * 1024

/** A file's size as the page gives it. A small one is never shown as none. */
export const mebibytes = (bytes: string) => `${Math.max(Number(bytes) / MIB, 0.1).toFixed(1)} MiB`

const filed = (count: string) =>
  count === '1' ? '1 photo or document' : `${count} photos and documents`

/** What Ready to add says of the zip an approval attaches to the order. */
export function plannedArchive(archive: ManualEvidenceArchiveDto): string {
  const { chosen, held_already: held, file_count: count, byte_size: size } = archive
  if (held) {
    return PROMISES.never_again(
      'sent',
      'An earlier round already attached these files to the order, so they aren’t',
    )
  }
  if (!chosen) {
    return 'The order gets only its provenance file.'
  }
  const holds =
    count === '0'
      ? 'None of them fits in InvenTree’s 10 MiB upload limit, so the zip only names them.'
      : `They go in one zip of ${filed(count)}, ${mebibytes(size)}.`
  return `${holds} Anyone who can open the order in InvenTree can open it.`
}

/** What became of a round's zip, and what sends it again; null for a round without one. */
export function archiveOutcome(files: RecordFiles): { line: string; again: string | null } | null {
  const { round_archive: archive, state, can_attach: canAttach } = files
  if (!archive) {
    return null
  }
  const { result, file_count: count } = archive
  if (result === 'held_already') {
    // Told as history: the order, or the zip on it, may have been deleted since.
    return {
      line: 'Another round already attached the zip of these photos and documents.',
      again: null,
    }
  }
  if (result === 'attached') {
    const holds = count === '0' ? 'naming the batch’s photos and documents' : `of ${filed(count)}`
    return { line: `A zip ${holds} is attached to the order.`, again: null }
  }
  // A file on its way reads as not known until its reply is kept.
  if (state !== 'ended' && (result === 'not_sent' || result === 'not_known')) {
    return { line: 'The order’s zip of photos and documents is still to be attached.', again: null }
  }
  // The provenance files' own line says why sending ended, unless they are all there.
  const ended = result === 'not_sent' && !provenanceOwed(files) ? endedBecause(files) : ''
  const why = ended || ` ${whyNotAttached(result, true, files.ended)}`
  return {
    line: `The order’s zip of photos and documents isn’t attached.${why}`,
    again:
      canAttach && archiveOwed(files) && !files.unattached.length
        ? PROMISES.provenance_again(mayBeThere(result))
        : null,
  }
}
