import type { ManualEffectDto, ResolvedTarget } from '@invimport/contracts'

import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'

/**
 * The Part a selected lot's stock actually goes to, the one rule preparation, approval and the
 * plan use: the existing Part Capture chose, else the Part an earlier run of this intake created
 * for the lot's draft (`knownPartBindings`), else a Part this run creates.
 */
export function resolvedTarget(
  effect: ManualEffectDto,
  parts: readonly PartBinding[],
): ResolvedTarget {
  if (effect.part_id !== null) {
    return { kind: 'existing', pk: effect.part_id }
  }
  const operationKey = 'part_operation_key' in effect ? effect.part_operation_key : null
  const part = parts.find(
    (binding) => logicalEffectKey(binding.subjectId, 'create_part') === operationKey,
  )
  return part?.prior ? { kind: 'prior', pk: part.prior.pk } : { kind: 'new' }
}

/** The InvenTree Part a resolved target names, or null for one this run creates. */
export function resolvedPartPk(resolved: ResolvedTarget) {
  return resolved.kind === 'new' ? null : resolved.pk
}
