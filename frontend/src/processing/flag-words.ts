import type { LotFlagDto } from '@invimport/contracts'
import { processingStepFor } from '#/navigation/batch-route'
import { STEP_LABELS } from '#/records/model'

const FIELD_WORDS: Record<LotFlagDto['fields'][number], string> = {
  markings: 'markings',
  identity: 'MPN and manufacturer',
  quantity: 'quantity',
  research: 'part details',
  images: 'images',
}

/** Which agent flagged it and what about the lot it touches. */
export function flagSource({ stage, fields }: Pick<LotFlagDto, 'stage' | 'fields'>) {
  const step = processingStepFor(stage)
  const about = fields.map((field) => FIELD_WORDS[field]).join(', ')
  return `From the ${STEP_LABELS[step] ?? step} agent, about ${about}`
}
