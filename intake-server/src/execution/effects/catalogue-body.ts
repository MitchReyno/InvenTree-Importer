import { canonical } from '@invimport/contracts/json'
import type { InventoryPartSpecDto } from '@invimport/contracts'
import {
  OPERATION_KEY_SUFFIX,
  planDrafts,
  referencePk,
  resolvedPartSpec,
  type CatalogueBinding,
  type CatalogueRef,
  type CreatedPk,
} from './catalogue-plan.ts'
import type { EffectsPlan, PartBinding } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import { recordUsable } from './state-rules.ts'

type Body = Record<string, string | string[] | null | boolean>

/** The PK each create made a record under that later work may still use. */
export function usablePks(states: readonly SupportedState[]): CreatedPk {
  return (operationKey) => {
    const state = states.find((item) => item.operationKey === operationKey)
    return recordUsable(state) ? state.remotePks[0] : null
  }
}

/** The PK each create was attributed to, whatever its record's state now. */
export function attributedCreatePks(states: readonly SupportedState[]): CreatedPk {
  return (operationKey) => {
    const state = states.find((item) => item.operationKey === operationKey)
    return state?.remotePks.length === 1 ? state.remotePks[0] : null
  }
}

function pkOf(plan: EffectsPlan, reference: CatalogueRef, created: CreatedPk) {
  return referencePk(planDrafts(plan), reference, created)
}

/** A Part's spec with each draft replaced by the record it became; null while one has no PK. */
export function plannedPartSpec(
  plan: EffectsPlan,
  part: Pick<PartBinding, 'spec'>,
  created: CreatedPk,
): InventoryPartSpecDto | null {
  return resolvedPartSpec(part.spec, plan.contextId, (draftId) => pkOf(plan, { draftId }, created))
}

/** The category a Part is in, by the record its draft became; null while it has none. */
export function plannedCategoryPk(
  plan: EffectsPlan,
  part: Pick<PartBinding, 'spec'>,
  created: CreatedPk,
) {
  const { category } = part.spec
  return 'draft_id' in category ? pkOf(plan, { draftId: category.draft_id }, created) : category.pk
}

export function catalogueBinding(plan: EffectsPlan, draftId: string): CatalogueBinding {
  const binding = plan.catalogue?.find((item) => item.draftId === draftId)
  if (!binding) {
    throw new Error('catalogue_draft_missing')
  }
  return binding
}

/**
 * What a catalogue create sends, by InvenTree 1.5.0's names; null while a record it names has no
 * PK. What the draft leaves unset isn't sent, so it takes InvenTree's default.
 */
export function catalogueCreateBody(
  plan: EffectsPlan,
  draftId: string,
  created: CreatedPk,
): Body | null {
  const binding = catalogueBinding(plan, draftId)
  switch (binding.kind) {
    case 'category': {
      const { name, parent } = binding.spec
      if (!parent) {
        return { name }
      }
      const parentPk = pkOf(plan, parent, created)
      return parentPk === null ? null : { name, parent: parentPk }
    }
    case 'parameter_template': {
      const { name, units, choices, checkbox } = binding.spec
      return {
        name,
        ...(units === null ? {} : { units }),
        // InvenTree keeps choices as one text, separated by commas.
        ...(choices.length ? { choices: choices.join(',') } : {}),
        ...(checkbox ? { checkbox } : {}),
      }
    }
    case 'category_parameter': {
      const category = pkOf(plan, binding.spec.category, created)
      const template = pkOf(plan, binding.spec.template, created)
      return category && template ? { category, template } : null
    }
    case 'manufacturer':
      return { name: binding.spec.name, is_manufacturer: true, is_supplier: false }
  }
}

/** An effect's input with each record this run makes given by its PK, or null while one has none. */
export function resolvedInput(input: Readonly<Record<string, string>>, created: CreatedPk) {
  const entries: [string, string][] = []
  for (const [field, value] of Object.entries(input)) {
    if (!field.endsWith(OPERATION_KEY_SUFFIX)) {
      entries.push([field, value])
      continue
    }
    const made = created(value)
    if (made === null) {
      return null
    }
    entries.push([field.slice(0, -OPERATION_KEY_SUFFIX.length), made])
  }
  return Object.fromEntries(entries)
}

export function sameBody(left: Body, right: Body | null) {
  return right !== null && canonical(left) === canonical(right)
}
