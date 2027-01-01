import {
  CATALOGUE_NAME_MAX_CHARACTERS,
  MAX_CATALOGUE_DRAFTS,
  TEMPLATE_CHOICE_MAX_CHARACTERS,
  TEMPLATE_CHOICES_MAX,
  TEMPLATE_UNITS_MAX_CHARACTERS,
  isDraftReference,
  type CatalogueDraftKind,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { id, pk } from '#/execution/plan.ts'
import { readsAsHtml, storedText } from '#/inventory/stored-text.ts'
import {
  catalogueRecordKey,
  catalogueSpecDigest,
  companyRecordKey,
  orderedCatalogue,
  plannedReference,
  type CatalogueBinding,
  type CatalogueRecord,
  type CatalogueRef,
} from './catalogue-plan.ts'
import { planRecord as record, recordPrior } from './effects-keys.ts'
import type { CompanyBinding, PartBinding } from './effects-plan.ts'

function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    [...value].length <= max &&
    value === storedText(value) &&
    !readsAsHtml(value)
  )
}

function decodeRef(value: unknown): CatalogueRef {
  if (value && typeof value === 'object' && 'pk' in value) {
    pk(record(value, ['pk']).pk)
  } else {
    id(record(value, ['draftId']).draftId)
  }
  return value as CatalogueRef
}

function templateValid(spec: Record<string, unknown>) {
  const { name, units, choices, checkbox } = spec
  return (
    text(name, CATALOGUE_NAME_MAX_CHARACTERS) &&
    (units === null || text(units, TEMPLATE_UNITS_MAX_CHARACTERS)) &&
    typeof checkbox === 'boolean' &&
    Array.isArray(choices) &&
    choices.length <= TEMPLATE_CHOICES_MAX &&
    new Set(choices).size === choices.length &&
    choices.every((item) => text(item, TEMPLATE_CHOICE_MAX_CHARACTERS) && !item.includes(',')) &&
    // InvenTree refuses a checkbox template with units or choices.
    (!checkbox || (units === null && choices.length === 0))
  )
}

function specValid(kind: unknown, value: unknown) {
  switch (kind) {
    case 'category': {
      const spec = record(value, ['name', 'parent'])
      if (spec.parent !== null) {
        decodeRef(spec.parent)
      }
      return text(spec.name, CATALOGUE_NAME_MAX_CHARACTERS)
    }
    case 'parameter_template':
      return templateValid(record(value, ['name', 'units', 'choices', 'checkbox']))
    case 'category_parameter': {
      const spec = record(value, ['category', 'template'])
      decodeRef(spec.category)
      decodeRef(spec.template)
      return true
    }
    case 'manufacturer':
      return text(record(value, ['name']).name, CATALOGUE_NAME_MAX_CHARACTERS)
    default:
      return false
  }
}

function decodeBinding(item: unknown, subjects: Set<string>) {
  const binding = record(item, ['draftId', 'kind', 'spec', 'specDigest', 'prior'])
  id(binding.draftId)
  if (
    !specValid(binding.kind, binding.spec) ||
    binding.specDigest !== catalogueSpecDigest(binding.spec as CatalogueRecord['spec']) ||
    subjects.has(binding.draftId)
  ) {
    throw new Error('unsupported_catalogue_spec')
  }
  subjects.add(binding.draftId)
  recordPrior(binding.prior)
  return binding as unknown as CatalogueBinding
}

/** Checks a `/5` plan's catalogue drafts by themselves; `checkCatalogueUse` checks who uses them. */
export function decodeCatalogue(value: unknown, subjects: Set<string>): CatalogueBinding[] {
  if (!Array.isArray(value) || value.length > MAX_CATALOGUE_DRAFTS) {
    throw new Error('invalid_effects_scope')
  }
  return value.map((item) => decodeBinding(item, subjects))
}

const DRAFT_KINDS = {
  category: 'category',
  template: 'parameter_template',
  parent: 'category',
} as const satisfies Record<string, CatalogueDraftKind>

/**
 * Refuses a plan whose drafts aren't exactly the ones its Parts and existing Parts' changes
 * (`changeDrafts`) use, in creation order, or whose
 * references name another kind, or whose link pairs another category or template than the Part's.
 */
export function checkCatalogueUse(
  parts: readonly Pick<PartBinding, 'spec' | 'prior'>[],
  catalogue: readonly CatalogueBinding[],
  companies: readonly CompanyBinding[],
  changeDrafts: readonly string[] = [],
) {
  const drafts = new Map(catalogue.map((binding) => [binding.draftId, binding]))
  const ordered = orderedCatalogue(parts, drafts, changeDrafts).map((binding) => binding.draftId)
  if (canonical(ordered) !== canonical(catalogue.map((binding) => binding.draftId))) {
    throw new Error('catalogue_index_mismatch')
  }

  for (const binding of catalogue.filter((item) => !item.prior)) {
    const named = Object.entries(DRAFT_KINDS).every(([field, kind]) => {
      const reference = (binding.spec as Record<string, unknown>)[field] as CatalogueRef | undefined
      return !reference || 'pk' in reference || drafts.get(reference.draftId)?.kind === kind
    })
    if (!named) {
      throw new Error('catalogue_reference_invalid')
    }
  }
  const keys = [
    ...catalogue
      .filter((binding) => !binding.prior)
      .map((binding) => catalogueRecordKey(catalogue, binding)),
    ...companies
      .filter((binding) => !binding.prior)
      .map((binding) => companyRecordKey(binding.spec.name)),
  ]
  if (new Set(keys).size !== keys.length) {
    throw new Error('duplicate_catalogue_record')
  }
  for (const part of parts) {
    checkPartLinks(part, catalogue)
  }
}

/**
 * Each kind a Part names is the draft's own, and each drafted link is for its category and
 * template. A Part an earlier run made brings only its category.
 */
function checkPartLinks(
  { spec, prior }: Pick<PartBinding, 'spec' | 'prior'>,
  catalogue: readonly CatalogueBinding[],
) {
  const draftOf = (reference: object, kind: CatalogueDraftKind) => {
    const binding = isDraftReference(reference)
      ? catalogue.find((item) => item.draftId === reference.draft_id)
      : undefined
    if (binding && binding.kind !== kind) {
      throw new Error('catalogue_reference_invalid')
    }
    return binding
  }

  const category = draftOf(spec.category, 'category')
  if (prior) {
    return
  }
  if (spec.manufacturer) {
    draftOf(spec.manufacturer.company, 'manufacturer')
  }
  for (const { template, category_mapping } of spec.parameters) {
    const drafted = draftOf(template, 'parameter_template')
    const link = draftOf(category_mapping, 'category_parameter')
    if (link?.kind !== 'category_parameter') {
      if (category || drafted) {
        throw new Error('catalogue_link_incompatible')
      }
      continue
    }
    const pair = { category: plannedReference(spec.category), template: plannedReference(template) }
    if (canonical(link.spec) !== canonical(pair)) {
      throw new Error('catalogue_link_incompatible')
    }
  }
}
