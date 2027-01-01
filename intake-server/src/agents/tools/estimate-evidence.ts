import type { BriefEntryDto } from '@invimport/contracts'

type Entries = readonly BriefEntryDto[]
type Of<Kind extends BriefEntryDto['kind']> = Extract<BriefEntryDto, { kind: Kind }>

function ofKind<Kind extends BriefEntryDto['kind']>(entries: Entries, kind: Kind) {
  return entries.filter((entry): entry is Of<Kind> => entry.kind === kind)
}

const observationsOf = (entries: Entries) =>
  ofKind(entries, 'observation').map((entry) => entry.observation)

/** What each side lists, and whether a photo or an observation could bear on the lot's count. */
function relevance(read: Entries, now: Entries, lotId: string) {
  const before = observationsOf(read)
  const after = observationsOf(now)
  const readPhotos = new Set([
    ...ofKind(read, 'evidence').map((entry) => entry.evidence_id),
    ...ofKind(read, 'note').map((entry) => entry.evidence_id),
  ])
  const readObservations = new Set(before.map((observation) => observation.id))
  const listed = new Set(ofKind(now, 'evidence').map((entry) => entry.evidence_id))
  const lotNow = new Map(after.map((observation) => [observation.id, observation.lot_id]))
  const versions = new Map<string, Set<string>>()
  for (const entry of [...ofKind(read, 'evidence'), ...ofKind(now, 'evidence')]) {
    versions.set(
      entry.evidence_id,
      (versions.get(entry.evidence_id) ?? new Set()).add(entry.version_id),
    )
  }

  /** The lots of the photo's observations now, or as last read when it has none left. */
  const lotsOn = (evidenceId: string) => {
    const on = (observations: typeof after) =>
      observations
        .filter((item) => versions.get(evidenceId)?.has(item.evidence_version_id))
        .map((item) => item.lot_id)

    const current = on(after)
    return current.length ? current : on(before)
  }

  return {
    photo: (evidenceId: string) => {
      const lots = lotsOn(evidenceId)
      const elsewhere = lots.length > 0 && lots.every((lot) => lot !== null && lot !== lotId)
      return !elsewhere && (readPhotos.has(evidenceId) || !listed.has(evidenceId))
    },
    observation: (id: string, lot: string | null) => {
      const current = lotNow.has(id) ? lotNow.get(id) : lot
      return current === lotId || (current === null && readObservations.has(id))
    },
  }
}

/**
 * What a count of the lot could rest on, as brief entries list it. Everything the session read
 * counts unless it is known to be another lot's: a photo or observation no lot has may be where
 * the count came from. One listed since the read counts only once it is the lot's. Null when the
 * entries do not list the lot.
 */
function evidenceOf(entries: Entries, lotId: string, relevant: ReturnType<typeof relevance>) {
  const lot = ofKind(entries, 'lot').find((entry) => entry.lot_id === lotId)
  if (!lot) {
    return null
  }
  const subjects = new Set([null, lotId, lot.part_subject_id])
  const items = [
    ...lot.observation_ids.map((id) => `member ${id}`),
    ...observationsOf(entries)
      .filter((item) => relevant.observation(item.id, item.lot_id))
      .map((item) => `observation ${item.id} ${item.revision} ${item.same_item_as ?? ''}`),
    ...ofKind(entries, 'evidence')
      .filter((entry) => relevant.photo(entry.evidence_id))
      .map((entry) => `photo ${entry.evidence_id}`),
    ...ofKind(entries, 'note')
      .filter(
        (entry) =>
          subjects.has(entry.subject_id) &&
          (entry.evidence_id === null || relevant.photo(entry.evidence_id)),
      )
      .map((entry) => `note ${entry.note_id} ${entry.text_sha256}`),
    ...ofKind(entries, 'answer')
      .filter((entry) => subjects.has(entry.subject_id))
      .map((entry) => `answer ${entry.answer_id}`),
    ...ofKind(entries, 'setting_note').map((entry) => `setting ${entry.scope} ${entry.version}`),
    ...ofKind(entries, 'instruction').map((entry) => `instruction ${entry.instruction_id}`),
  ]
  return [...new Set(items)].sort().join('\n')
}

/**
 * Whether what an estimate of the lot could rest on differs between the brief the session last
 * `read` and the brief as it is `now`. A lot the session has not read has moved.
 */
export function estimateEvidenceMoved(read: Entries, now: Entries, lotId: string) {
  const relevant = relevance(read, now, lotId)
  const before = evidenceOf(read, lotId, relevant)
  return before === null || before !== evidenceOf(now, lotId, relevant)
}
