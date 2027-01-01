import type { MediaSnapshotDto } from './media.ts'
import type { ProcessingRelianceDto, ProcessingSourceDto, WebPageSourceDto } from './processing.ts'
import type { RecordSourceEntryDto, RecordSourcesDto } from './records.ts'
import { summariseSources, type ValueComparison } from './sources-summary.ts'
import type { ConfidenceDto, ValueSourceReferenceDto } from './value-evidence.ts'

/** Whether each evidence version the read can see is a photo or a document, by version id. */
export type MediaKinds = ReadonlyMap<string, 'photo' | 'document'>

const VALUE_MAX_CHARACTERS = 256

/** Each version's kind, a removed file's too: an image is a photo, anything else a document. */
export function mediaKindsOf(media: Pick<MediaSnapshotDto, 'evidence' | 'removed'>): MediaKinds {
  const versions = [
    ...media.evidence.flatMap((item) => item.versions),
    ...(media.removed ?? []).flatMap((item) => item.removed_versions ?? []),
  ]
  return new Map(
    versions.map((version) => [
      version.id,
      version.media_type.startsWith('image/') ? 'photo' : 'document',
    ]),
  )
}

/** A version the read can't see is not known to be a photo, so it counts as a document. */
function versionKind(media: MediaKinds, versionId: string) {
  return media.get(versionId) ?? 'document'
}

/** A source a value cites itself, as Research's values do. */
export function citedEntry(
  source: ProcessingSourceDto | WebPageSourceDto,
  media: MediaKinds,
): RecordSourceEntryDto {
  switch (source.kind) {
    case 'note':
      return { kind: 'note', note_id: source.note_id }
    case 'media_version':
      return {
        kind: versionKind(media, source.version_id),
        evidence_id: source.evidence_id,
        version_id: source.version_id,
      }
    case 'web_page':
      return {
        kind: 'web_page',
        url: source.url,
        ...(source.title ? { title: source.title } : {}),
      }
  }
}

type RelianceSource = ProcessingRelianceDto['sources'][number]

/** The reliance entry a reference names, as a record source; none for an unknown reference. */
function referencedEntry(
  reference: ValueSourceReferenceDto,
  reliance: readonly RelianceSource[],
  media: MediaKinds,
): RecordSourceEntryDto | undefined {
  switch (reference.kind) {
    case 'evidence_observation': {
      const found = reliance.find(
        (entry) =>
          entry.kind === 'evidence_observation' &&
          entry.evidence_observation_id === reference.evidence_observation_id,
      )
      return found?.kind === 'evidence_observation'
        ? {
            kind: 'observation',
            evidence_observation_id: found.evidence_observation_id,
            revision: found.revision,
          }
        : undefined
    }
    case 'media_version': {
      const found = reliance.find(
        (entry) => entry.kind === 'media_version' && entry.version_id === reference.version_id,
      )
      return found?.kind === 'media_version' ? citedEntry(found, media) : undefined
    }
    case 'note': {
      const found = reliance.find(
        (entry) => entry.kind === 'note' && entry.note_id === reference.note_id,
      )
      return found ? { kind: 'note', note_id: reference.note_id } : undefined
    }
    case 'inbox_item': {
      const found = reliance.find(
        (entry) => entry.kind === 'inbox_item' && entry.inbox_item_id === reference.inbox_item_id,
      )
      // An answer and an operator's reply are both the operator's words to the session.
      return found ? { kind: 'answer', inbox_item_id: reference.inbox_item_id } : undefined
    }
  }
}

/**
 * An Examine value's sources: each reference replaced by the entry of its proposal's reliance it
 * names. Publishing refuses a reference that names none, so none is dropped in practice.
 */
export function referencedEntries(
  references: readonly ValueSourceReferenceDto[] | undefined,
  reliance: ProcessingRelianceDto,
  media: MediaKinds,
): RecordSourceEntryDto[] {
  return (references ?? []).flatMap((reference) => {
    const entry = referencedEntry(reference, reliance.sources, media)
    return entry ? [entry] : []
  })
}

type Giver = RecordSourcesDto['others'][number]['from'][number]

/** Another value given for the field: its text as shown, and who gave it. */
export interface OtherValue {
  value: unknown
  text: string
  from: Giver
}

const clip = (text: string) =>
  [...text].length > VALUE_MAX_CHARACTERS
    ? `${[...text].slice(0, VALUE_MAX_CHARACTERS - 1).join('')}…`
    : text

/** What a source is, whatever else it was cited with: a page is its URL. */
function sourceKey(entry: RecordSourceEntryDto) {
  switch (entry.kind) {
    case 'observation':
      return `observation:${entry.evidence_observation_id}`
    case 'photo':
    case 'document':
      return `version:${entry.version_id}`
    case 'note':
      return `note:${entry.note_id}`
    case 'answer':
      return `answer:${entry.inbox_item_id}`
    case 'web_page':
      return `web_page:${entry.url}`
  }
}

/** A value's sources as a record holds them; a field joining several values keeps the first. */
const MAX_SOURCES = 32

/** Each source once, as first cited, so a page read twice counts as one. */
function distinct(entries: readonly RecordSourceEntryDto[]) {
  const seen = new Set<string>()
  return entries
    .filter((entry) => {
      const key = sourceKey(entry)
      return seen.has(key) ? false : (seen.add(key), true)
    })
    .slice(0, MAX_SOURCES)
}

/**
 * A value's sources summary for its record: its sources counted by kind, and each different
 * value its alternatives or an earlier stage gave, once, with everyone who gave it.
 */
export function recordSources(input: {
  value: unknown
  compare: ValueComparison
  entries: readonly RecordSourceEntryDto[]
  alternatives?: readonly OtherValue[]
  earlier?: readonly OtherValue[]
}): RecordSourcesDto {
  const given = (other: OtherValue) => ({ value: other.value, from: other })

  const summary = summariseSources({
    value: input.value,
    compare: input.compare,
    sources: distinct(input.entries),
    alternatives: (input.alternatives ?? []).map(given),
    earlier: (input.earlier ?? []).map(given),
  })
  return {
    count: summary.count,
    kinds: summary.kinds,
    entries: summary.sources,
    conflict: summary.conflict,
    conflicting: summary.conflicting,
    others: summary.others.map((group) => ({
      value: clip(group.from[0].text),
      from: group.from.map((other) => other.from),
    })),
  }
}

/** A value's level, sources summary and the agent's reason, as a record value or origin has them. */
export function said(
  confidence: ConfidenceDto | undefined,
  sources: RecordSourcesDto,
  reason?: string,
) {
  return {
    ...(confidence ? { confidence } : {}),
    sources,
    ...(reason ? { stated_reason: reason } : {}),
  }
}

const LEVELS = ['low', 'medium', 'high'] as const

/** Several tags' sources and conflicts together, at the lowest level; no one reason fits. */
export function joinedEvidence<E extends Partial<ReturnType<typeof said>>>(
  tags: readonly string[],
  used: readonly { evidence: E }[],
): E | ReturnType<typeof said> {
  // One tag keeps its own summary, conflicts included.
  if (used.length === 1) {
    return used[0].evidence
  }
  const levels = used.map((item) => item.evidence.confidence)
  const confidence = levels.every((level) => level !== undefined)
    ? LEVELS.find((level) => levels.includes(level))
    : undefined
  const sources = recordSources({
    value: tags.join(', '),
    compare: 'exact',
    entries: used.flatMap((item) => item.evidence.sources?.entries ?? []),
  })
  // Each tag's other values stay listed, as the tag's own summary listed them.
  const others = used.flatMap((item) => item.evidence.sources?.others ?? []).slice(0, 8)
  return said(confidence, {
    ...sources,
    conflict: others.length > 0,
    conflicting: others.length ? Math.min(9, others.length + 1) : 0,
    others,
  })
}
