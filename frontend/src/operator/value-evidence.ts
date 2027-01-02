import type {
  CaptureSnapshotDto,
  ConfidenceDto,
  RecordSourcesDto,
  SourceKindDto,
} from '@invimport/contracts'
import type { PixelObservation } from '#/media/images'
import type { SourcesCount, SourceTone } from '#/components/ui'

const KIND_WORDS: Record<SourceKindDto, string> = {
  label: 'Label',
  packing_slip: 'Packing slip',
  handwriting: 'Handwriting',
  distributor_page: 'Distributor page',
  manufacturer_page: 'Manufacturer page',
  datasheet: 'Datasheet',
}

const CONFIDENCE: Record<ConfidenceDto, { certainty: string; tone: SourceTone }> = {
  high: { certainty: 'Sure', tone: 'default' },
  medium: { certainty: 'Likely', tone: 'likely' },
  low: { certainty: 'Unsure', tone: 'likely' },
}

const DISAGREE = { certainty: 'Sources disagree', tone: 'conflict' as const }

/**
 * A value's source kind and level in words, so uncertainty reads without a score; sources that
 * give other values outrank the level.
 */
export function evidenceWords(said: {
  source_kind?: SourceKindDto
  confidence?: ConfidenceDto
  sources?: { conflict: boolean }
}): {
  kind?: string
  certainty?: string
  tone: SourceTone
} {
  const level = said.sources?.conflict
    ? DISAGREE
    : said.confidence
      ? CONFIDENCE[said.confidence]
      : undefined
  return {
    ...(said.source_kind ? { kind: KIND_WORDS[said.source_kind] } : {}),
    ...(level ? { certainty: level.certainty } : {}),
    tone: level?.tone ?? 'default',
  }
}

type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]

const CONFIDENCE_WHY: Record<ConfidenceDto, string> = {
  high: 'Examine read it plainly from the evidence.',
  medium: 'Examine read it, but part of it was unclear; check it against the evidence.',
  low: 'Examine was unsure of this reading; check it against the evidence.',
}

/**
 * Whether the reading is the operator's: one they made or changed that has no level. A reading
 * with a level is Examine's, whether moved, regrouped or accepted from its suggestion.
 */
export function operatorReading(
  observation: Pick<Observation, 'origin' | 'operator_edited' | 'readings'>,
) {
  return (
    !observation.readings.confidence &&
    (observation.origin === 'operator' || observation.operator_edited)
  )
}

/** Who a reading comes from, the Examine step or the operator, and why it is as certain as it is. */
export function readingSource(
  observation: Pick<Observation, 'origin' | 'operator_edited' | 'region' | 'readings'>,
) {
  if (observation.origin === 'operator' || observation.operator_edited) {
    return {
      source: 'You',
      certainty: 'Your edit',
      tone: 'user' as const,
      why: 'You entered or corrected this reading.',
    }
  }
  const said = evidenceWords(observation.readings)
  // Line regions are a document's lines; pixel regions are part of a photo.
  const document = observation.region.kind === 'lines'
  return {
    source: said.kind ? `Examine · ${said.kind}` : 'Examine',
    certainty: said.certainty ?? (document ? 'Read from the document' : 'Read from the photo'),
    tone: said.tone,
    why: observation.readings.confidence
      ? CONFIDENCE_WHY[observation.readings.confidence]
      : `Examine read it from the ${document ? 'document' : 'photo'}.`,
  }
}

/** Why a reading is as certain as it is, with what it was read from: a confidence mark's title. */
export function readingTitle(
  readings: Pick<Observation['readings'], 'source_kind' | 'confidence'>,
) {
  const kind = readings.source_kind ? KIND_WORDS[readings.source_kind] : undefined
  const why = readings.confidence ? CONFIDENCE_WHY[readings.confidence] : ''
  return kind ? `Read from ${kind.toLowerCase()}. ${why}`.trim() : why
}

/** What a source list needs from the batch to name each source and link to it. */
export type KnownSources = {
  batchId: string
  observations: { id: string; revision: string; words: string; crop: PixelObservation | null }[]
  notes: { id: string; text: string }[]
}

type Readings = Observation['readings']

function markingsRead(readings: Readings) {
  return readings.markings.filter((marking) => marking.trim())
}

/**
 * What a reading shows, one part standing in when the other is empty; empty when it has neither.
 * The lists of a batch's readings lead with markings. Session history and a value's sources lead
 * with text, which can say more than the markings.
 */
function shownReading(readings: Readings, first: 'markings' | 'text') {
  const markings = markingsRead(readings).join(' · ').trim()
  const text = readings.text?.trim() ?? ''
  return first === 'markings' ? markings || text : text || markings
}

const NOTHING_READ = 'No markings read'

/** An observation's reading in words, as session history and a value's sources show it. */
export function readingWords(readings: Readings) {
  return shownReading(readings, 'text') || NOTHING_READ
}

/** An observation's reading in full, as Examine's and Review's lists show it. */
export function readingLine(readings: Readings) {
  return shownReading(readings, 'markings') || NOTHING_READ
}

/** Characters of a reading kept in a name when it is shown by its text, which can run to 2,048. */
const NAME_TEXT_CHARACTERS = 80

/** The same reading on one line, to name its controls and crop; empty when it has none. */
export function readingName(readings: Readings) {
  const line = shownReading(readings, 'markings').replace(/\s+/g, ' ')
  const characters = [...line]
  if (markingsRead(readings).length || characters.length <= NAME_TEXT_CHARACTERS) {
    return line
  }
  return `${characters.slice(0, NAME_TEXT_CHARACTERS).join('').trimEnd()}…`
}

/** A region's short label on its photo: its first marking, else its text on one line, else its number. */
export function regionLabel(readings: Readings, index: number) {
  return markingsRead(readings)[0] ?? (readingName(readings) || `Region ${index + 1}`)
}

/** An observation as a value's sources name it. */
export function knownObservation(
  observation: Pick<Observation, 'id' | 'revision' | 'region' | 'readings'> &
    Partial<Pick<Observation, 'evidence_version_id' | 'page'>>,
): KnownSources['observations'][number] {
  const { region } = observation
  return {
    id: observation.id,
    revision: observation.revision,
    words: readingWords(observation.readings),
    // Only a region of a photo has a crop; a document's lines do not.
    crop:
      region.kind === 'pixels'
        ? {
            id: observation.id,
            evidence_version_id: observation.evidence_version_id,
            page: observation.page,
            region,
          }
        : null,
  }
}

/** The batch's observations and notes, as a value's sources name them. */
export function knownSources(batch: CaptureSnapshotDto): KnownSources {
  return {
    batchId: batch.id,
    observations: batch.evidence_observations.map(knownObservation),
    notes: batch.notes.map((note) => ({ id: note.id, text: note.text })),
  }
}

/** The counts a value chip shows from a sources summary. */
export function sourcesCount(sources: RecordSourcesDto): SourcesCount {
  return { count: sources.count, conflicting: sources.conflicting }
}
