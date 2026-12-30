import {
  citedEntry,
  recordSources,
  type CategoryCheckDto,
  type ConfidenceDto,
  type MediaKinds,
  type OtherValue,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
} from '@invimport/contracts'
import { categoryCheckText } from '#/records/category-check'
import { tagCheckText } from '#/records/suggested-tags'
import type { ExamineField } from './examine-fields'

type Cited = Parameters<typeof citedEntry>[0]

/** A value that cites its own sources, as every Research value does. */
interface Given {
  value: string
  confidence: ConfidenceDto
  sources: readonly Cited[]
  alternatives?: readonly { value: string; confidence: ConfidenceDto; sources: readonly Cited[] }[]
  why?: string
}

type Field = (key: string, label: string, given: Given) => ExamineField

/** A catalogue choice of a company or category: a new one by name, or an existing record. */
type Choice =
  { choice: 'proposed_new'; name: string } | { choice: 'existing'; reference: { pk: string } }

/** A new choice by its name; an existing one by its InvenTree record, since only its pk is kept. */
export function choiceName(choice: Choice, model: 'company' | 'category') {
  if (choice.choice === 'proposed_new') {
    return `${choice.name} (new)`
  }
  return `Existing InvenTree ${model} #${choice.reference.pk}`
}

/** Builds one proposal's fields, its alternatives credited to it. */
function fieldOf(proposalId: string, media: MediaKinds): Field {
  const entries = (sources: readonly Cited[]) => sources.map((source) => citedEntry(source, media))

  return (key, label, { value, confidence, sources, alternatives = [], why }) => ({
    key,
    label,
    kind: 'value',
    value,
    confidence,
    sources: recordSources({
      value,
      compare: 'exact',
      entries: entries(sources),
      alternatives: alternatives.map((other): OtherValue => ({
        value: other.value,
        text: other.value,
        from: {
          step: 'research',
          proposal_id: proposalId,
          alternative: true,
          confidence: other.confidence,
          sources: entries(other.sources),
        },
      })),
    }),
    ...(why ? { why } : {}),
  })
}

const RELATION = {
  equivalent: 'equivalent',
  replacement: 'replacement',
  similar: 'similar part',
} as const

function identityFields(record: ResearchIdentityV1Dto, field: Field): ExamineField[] {
  const { mpn, mpn_evidence, manufacturer, manufacturer_evidence, tried } = record
  const fields: ExamineField[] = []
  if (manufacturer && manufacturer_evidence) {
    fields.push(
      field('manufacturer', 'Manufacturer', { ...manufacturer_evidence, value: manufacturer }),
    )
  }
  if (mpn && mpn_evidence) {
    fields.push(field('mpn', 'MPN', { ...mpn_evidence, value: mpn }))
  } else if (record.resolution === 'unresolved' && tried) {
    fields.push({
      key: 'mpn',
      label: 'MPN',
      kind: 'undetermined',
      why: `Tried: ${tried.join('; ')}`,
    })
  }
  for (const [index, alias] of (record.aliases ?? []).entries()) {
    fields.push(field(`alias:${index}`, 'Alias', alias))
  }
  for (const [index, reference] of (record.cross_references ?? []).entries()) {
    const { confidence, sources, relation } = reference
    const part = [reference.mpn, reference.manufacturer].filter(Boolean).join(' · ')
    const value = `${part} (${RELATION[relation]})`
    fields.push(
      field(`cross_reference:${index}`, 'Cross-reference', { value, confidence, sources }),
    )
  }
  return fields
}

/** What InvenTree searches showed of a Research output's new category and its tags. */
export interface NameChecks {
  category_check?: CategoryCheckDto
  tag_checks?: readonly CategoryCheckDto[]
}

function partFields(record: ResearchV1Dto, field: Field, checks: NameChecks): ExamineField[] {
  const { category, name, type, manufacturer, description, parameters } = record
  const fields: ExamineField[] = []
  if (manufacturer) {
    const { company, ...part } = manufacturer
    fields.push(
      field('manufacturer', 'Manufacturer', {
        ...company,
        value: choiceName(company, 'company'),
        why: company.reason,
      }),
      field('mpn', 'MPN', { ...part, value: part.mpn }),
    )
  }
  if (category) {
    const value = choiceName(category, 'category')
    const note = categoryCheckText(checks.category_check)
    fields.push({
      ...field('category', 'Category', { ...category, value, why: category.reason }),
      ...(note ? { note } : {}),
    })
  }
  if (name) {
    fields.push(field('name', 'Name', { ...name, value: name.text }))
  }
  if (type) {
    fields.push(field('type', 'Type', { ...type, value: type.text }))
  }
  if (description) {
    fields.push(field('description', 'Description', { ...description, value: description.text }))
  }
  for (const [index, parameter] of (parameters ?? []).entries()) {
    fields.push(
      field(`parameter:${index}`, parameter.name, { ...parameter, why: parameter.chosen_because }),
    )
  }
  for (const [index, tag] of (record.tags ?? []).entries()) {
    const note = tagCheckText(checks.tag_checks?.[index])
    fields.push({
      ...field(`tag:${index}`, 'Suggested tag', { ...tag, value: tag.name, why: tag.reason }),
      ...(note ? { note } : {}),
    })
  }
  return fields
}

/** A Research record's values, each with its level and the sources it cites; none for others. */
export function researchFields(
  value: { schema_version: string },
  proposalId: string,
  media: MediaKinds,
  checks: NameChecks = {},
): ExamineField[] | undefined {
  const field = fieldOf(proposalId, media)
  if (value.schema_version === 'research-identity/1') {
    return identityFields(value as ResearchIdentityV1Dto, field)
  }
  if (value.schema_version === 'research/1') {
    return partFields(value as ResearchV1Dto, field, checks)
  }
  return undefined
}
