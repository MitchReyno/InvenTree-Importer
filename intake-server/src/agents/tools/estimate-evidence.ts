import type { BriefEntryDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'

type Entries = readonly BriefEntryDto[]

/** The evidence item each version the entries list belongs to. */
function photosOf(entries: Entries) {
  return entries.flatMap((entry): [string, string][] =>
    entry.kind === 'evidence' ? [[entry.version_id, entry.evidence_id]] : [],
  )
}

/**
 * What a count of the lot rests on, as brief entries list it: each member observation at its
 * revision, and every note or instruction that could say something of the lot. Only a note known to
 * be about another photo or another subject is left out. Null when the entries do not list the lot.
 */
function evidenceOf(entries: Entries, lotId: string, photos: ReadonlyMap<string, string>) {
  const lot = entries.find((entry) => entry.kind === 'lot' && entry.lot_id === lotId)
  if (lot?.kind !== 'lot') {
    return null
  }
  const ids = new Set(lot.observation_ids)
  const members = entries.flatMap((entry) =>
    entry.kind === 'observation' && ids.has(entry.observation.id) ? [entry.observation] : [],
  )
  const memberPhotos = new Set(members.map((member) => photos.get(member.evidence_version_id)))
  const known = new Set(photos.values())
  const subjects = new Set([lotId, lot.part_subject_id])
  const notes = entries.flatMap((entry) => {
    if (entry.kind === 'setting_note') {
      return [`${entry.scope} ${entry.version}`]
    }
    if (entry.kind === 'instruction') {
      return [entry.instruction_id]
    }
    if (entry.kind !== 'note') {
      return []
    }
    const elsewhere =
      (entry.evidence_id !== null &&
        known.has(entry.evidence_id) &&
        !memberPhotos.has(entry.evidence_id)) ||
      (entry.subject_id !== null && !subjects.has(entry.subject_id))
    return elsewhere ? [] : [`${entry.note_id} ${entry.text_sha256}`]
  })
  return canonicalRecord({
    members: [...ids].sort(),
    readings: members
      .map((member) => `${member.id} ${member.revision} ${member.same_item_as ?? ''}`)
      .sort(),
    notes: notes.sort(),
  })
}

/**
 * Whether what an estimate of the lot rests on differs between the brief the session last `read`
 * and the brief as it is `now`. A lot the session has not read has moved.
 */
export function estimateEvidenceMoved(read: Entries, now: Entries, lotId: string) {
  const photos = new Map([...photosOf(read), ...photosOf(now)])
  const before = evidenceOf(read, lotId, photos)
  return before === null || before !== evidenceOf(now, lotId, photos)
}
