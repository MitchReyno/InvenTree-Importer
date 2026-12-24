import {
  CATALOGUE_CREATES,
  OPERATION_KEY_SUFFIX,
  catalogueCreateKey,
  referencePk,
  type CreatedPk,
} from './catalogue-plan.ts'
import type { TargetModel, TargetRecord } from './deleted-records.ts'
import type { EffectOperation, EffectsPlan, PartBinding } from './effects-plan.ts'

/** The model of the record each input field names. */
const INPUT_MODELS: Readonly<Record<string, TargetModel>> = {
  parent: 'PartCategory',
  category: 'PartCategory',
  template: 'ParameterTemplate',
  manufacturer: 'Company',
  supplier: 'Company',
  manufacturer_part: 'ManufacturerPart',
}
const NAMING_KINDS: readonly string[] = [
  ...Object.values(CATALOGUE_CREATES),
  'create_part',
  'parameter',
  'manufacturer',
  'supplier',
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
]

/**
 * Every record besides its Part a `/5` effect needs in InvenTree when it is sent, already there or
 * made by this run: what its input names and, for a Part, all its spec names, since its create
 * reads each.
 */
export function namedCatalogueRecords(
  plan: EffectsPlan,
  effect: EffectOperation,
  created: CreatedPk,
): TargetRecord[] {
  if (!plan.catalogue || !NAMING_KINDS.includes(effect.kind)) {
    return []
  }
  const named = Object.entries(INPUT_MODELS).flatMap(([field, model]) => {
    const key = effect.input[`${field}${OPERATION_KEY_SUFFIX}`]
    const pk = key === undefined ? effect.input[field] : created(key)
    return pk ? [{ model, pk }] : []
  })
  const part =
    effect.kind === 'create_part'
      ? plan.parts.find((item) => item.subjectId === effect.partSubjectId)
      : undefined
  return part ? [...named, ...partRecords(plan, part, created)] : named
}

function partRecords(plan: EffectsPlan, { spec }: PartBinding, created: CreatedPk) {
  const references: [TargetModel, { draft_id: string } | { pk: string }][] = [
    ...spec.parameters.flatMap(({ template, category_mapping }) => [
      ['ParameterTemplate', template] as [TargetModel, typeof template],
      ['PartCategoryParameterTemplate', category_mapping] as [TargetModel, typeof category_mapping],
    ]),
    ...(spec.manufacturer
      ? [['Company', spec.manufacturer.company] as [TargetModel, typeof spec.manufacturer.company]]
      : []),
    ...(spec.supplier
      ? [['Company', spec.supplier.company] as [TargetModel, typeof spec.supplier.company]]
      : []),
  ]
  return references.flatMap(([model, reference]) => {
    const pk =
      'draft_id' in reference
        ? referencePk(plan.catalogue ?? [], { draftId: reference.draft_id }, created)
        : reference.pk
    return pk ? [{ model, pk }] : []
  })
}

/**
 * The creates of this run's catalogue drafts that an effect needs: those it depends on, and those
 * its input names, which a parameter or manufacturer part reaches only through its Part.
 */
export function neededCatalogueCreates(plan: EffectsPlan, effect: EffectOperation) {
  const keys = [...effect.dependencies, ...Object.values(effect.input)]
  return (plan.catalogue ?? [])
    .filter((binding) => !binding.prior)
    .map((binding) => catalogueCreateKey(binding))
    .filter((key) => keys.includes(key))
}
