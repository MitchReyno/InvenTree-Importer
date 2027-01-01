import {
  isDraftReference,
  type CatalogueDraftKind,
  type DraftReferenceDto,
  type PreparationNodeDto,
} from '@invimport/contracts'
import {
  catalogueTarget,
  type CatalogueBinding,
  type CatalogueRef,
} from '#/execution/effects/catalogue-plan.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'

/** Names a plan keeps only as keys. */
export interface CatalogueNames {
  /** The observation a mapped reference came from. */
  observation: (observationId: string) => string | undefined
  /** A record already in InvenTree that a draft, or a change to an existing Part, names. */
  record?: (model: 'category' | 'parameter_template' | 'company', pk: string) => string | undefined
  /** A draft the plan leaves out, since only a Part an earlier run made names it. */
  draft?: (draftId: string) => string | undefined
}

type Mapped = { observation_id: string; pk: string }
type Part = Pick<PreparationNodeDto, 'key' | 'label'>
type CatalogueNode = Part &
  Pick<PreparationNodeDto, 'kind' | 'state' | 'detail'> & { parent_key: string | null }

/** Each kind's node, the start of its key and what to call one whose name isn't known. */
const KINDS = {
  category: { node: 'category', key: 'category', noun: 'Category' },
  parameter_template: { node: 'parameter_template', key: 'template', noun: 'Template' },
  category_parameter: { node: 'category_parameter', key: 'link', noun: 'Category parameter' },
  manufacturer: { node: 'company', key: 'company', noun: 'Company' },
} as const satisfies Record<
  CatalogueDraftKind,
  { node: PreparationNodeDto['kind']; key: string; noun: string }
>

/** The node a create of a draft is shown under. */
export function newRecordKey(kind: CatalogueDraftKind, draftId: string) {
  return `${KINDS[kind].key}:new:${draftId}`
}

/** A record made by an earlier run is used by its PK, so it is keyed by that PK. */
function bindingKey({ kind, draftId, prior }: CatalogueBinding) {
  return prior ? `${KINDS[kind].key}:${prior.pk}` : newRecordKey(kind, draftId)
}

/** How a preparation's tree shows the catalogue records its Parts and drafts name. */
export function catalogueTree(plan: ExecutablePlan, names: CatalogueNames) {
  const catalogue = (isEffectsPlan(plan) && plan.catalogue) || []

  const companies = (isEffectsPlan(plan) && plan.companies) || []

  /** A new supplier of the plan, under the node its company has. */
  function supplierNode(draftId: string): Part | null {
    const binding = companies.find((item) => item.draftId === draftId)
    const key = binding?.prior
      ? `company:${binding.prior.pk}`
      : newRecordKey('manufacturer', draftId)
    return binding ? { key, label: binding.spec.name } : null
  }

  const bindingOf = (draftId: string) => catalogue.find((item) => item.draftId === draftId)

  /** The record a Part names: one InvenTree had, or a draft of the batch. */
  function named(kind: CatalogueDraftKind, reference: Mapped | DraftReferenceDto): Part {
    const { key, noun } = KINDS[kind]
    if (!isDraftReference(reference)) {
      const label = names.observation(reference.observation_id) || `${noun} ${reference.pk}`
      return { key: `${key}:${reference.pk}`, label }
    }
    const binding = bindingOf(reference.draft_id)
    return binding
      ? { key: bindingKey(binding), label: labelOf(binding) }
      : (supplierNode(reference.draft_id) ?? {
          key: `${key}:draft:${reference.draft_id}`,
          label: names.draft?.(reference.draft_id) || noun,
        })
  }

  /** The record a draft, or a change to an existing Part, names. */
  function namedBy(
    kind: 'category' | 'parameter_template' | 'manufacturer',
    reference: CatalogueRef,
  ): Part {
    if ('draftId' in reference) {
      return named(kind, { draft_id: reference.draftId, kind })
    }
    const { key, noun } = KINDS[kind]
    const model = kind === 'manufacturer' ? 'company' : kind
    const label = names.record?.(model, reference.pk) || `${noun} ${reference.pk}`
    return { key: `${key}:${reference.pk}`, label }
  }

  function labelOf(binding: CatalogueBinding): string {
    if (binding.kind !== 'category_parameter') {
      return binding.spec.name
    }
    const template = namedBy('parameter_template', binding.spec.template)
    return `${template.label} in ${namedBy('category', binding.spec.category).label}`
  }

  function detailOf(binding: CatalogueBinding) {
    if (binding.kind !== 'parameter_template' || binding.prior) {
      return null
    }
    const { units, choices, checkbox } = binding.spec
    const parts = [
      units && `Units: ${units}`,
      checkbox && 'Checkbox',
      choices.length > 0 && `Choices: ${choices.join(', ')}`,
    ].filter(Boolean)
    return parts.length ? parts.join(' · ') : null
  }

  function above(binding: CatalogueBinding): Part | null {
    if (binding.prior) {
      return null
    }
    if (binding.kind === 'category') {
      return binding.spec.parent && namedBy('category', binding.spec.parent)
    }
    return binding.kind === 'category_parameter' ? namedBy('category', binding.spec.category) : null
  }

  /** The plan's drafts, each after the category it goes in. */
  function nodes(): CatalogueNode[] {
    return catalogue.flatMap((binding) => {
      const parent = above(binding)
      const existing: CatalogueNode[] = parent
        ? [{ ...parent, kind: 'category', state: 'exists', detail: null, parent_key: null }]
        : []
      return [
        ...existing,
        {
          key: bindingKey(binding),
          label: labelOf(binding),
          kind: KINDS[binding.kind].node,
          state: binding.prior ? 'exists' : 'new',
          detail: detailOf(binding),
          parent_key: parent?.key ?? null,
        },
      ]
    })
  }

  /** What a parameter effect's input names its template by. */
  function templateId(reference: Mapped | DraftReferenceDto) {
    if (!isDraftReference(reference)) {
      return reference.pk
    }
    if (!bindingOf(reference.draft_id)) {
      return reference.draft_id
    }
    const target = catalogueTarget(catalogue, { draftId: reference.draft_id })
    return 'pk' in target ? target.pk : target.operationKey
  }

  return { named, namedBy, nodes, templateId }
}
