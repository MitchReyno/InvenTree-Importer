import type { CaptureSnapshotDto, ConfidenceDto, SourceKindDto } from '@invimport/contracts'
import { type SourceTone } from '#/components/ui'

const KIND_WORDS: Record<SourceKindDto, string> = {
  label: 'Label',
  packing_slip: 'Packing slip',
  handwriting: 'Handwriting',
  distributor_page: 'Distributor page',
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

/** Who a reading comes from, the Examine step or the operator, and why it is as certain as it is. */
export function readingSource(observation: Observation) {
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
