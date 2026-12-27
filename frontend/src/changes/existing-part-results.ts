import type { CaptureSnapshotDto, SupportedEffectResultDto } from '@invimport/contracts'

type Effect = SupportedEffectResultDto
type Kind = Pick<Effect, 'kind'>

/** The company part an effect adds to an existing Part, in Review's words. */
const COMPANY_PARTS: Partial<Record<Effect['kind'], { noun: string; role: string }>> = {
  add_manufacturer_part: { noun: 'manufacturer part', role: 'manufacturer' },
  add_supplier_part: { noun: 'supplier part', role: 'supplier' },
}

export const addedCompanyPart = ({ kind }: Kind) => COMPANY_PARTS[kind]?.noun ?? null

/** Whether an effect changes what an existing Part already has, which only `/5` plans do. */
export const isPartChange = ({ kind }: Kind) =>
  kind === 'parameter_change' || COMPANY_PARTS[kind] !== undefined

/** What the parameter held instead. A null value may be too long to send, so it isn't called empty. */
function changedValue({ existing_record: found, inputs }: Effect) {
  const replaced = `the “${inputs.expected}” it was to replace`
  if (!found) {
    return `the parameter no longer held ${replaced}`
  }
  const row = `(parameter #${found.pk})`
  if (found.value === null) {
    return `the parameter no longer held ${replaced} ${row}`
  }
  return found.value === ''
    ? `the parameter was empty in InvenTree ${row}, and no longer held ${replaced}`
    : `the parameter held “${found.value}” in InvenTree ${row}, not ${replaced}`
}

function presentPart({ existing_record: found, inputs }: Effect, noun: string) {
  if (!found) {
    return `the Part already had a ${noun} from this company`
  }
  if (found.value === null) {
    return `the Part already had a ${noun} from this company (#${found.pk})`
  }
  return found.value === (inputs.MPN ?? inputs.SKU)
    ? `the Part already had this ${noun} (#${found.pk})`
    : `the Part already had the ${noun} “${found.value}” from this company (#${found.pk})`
}

/** Why a change to an existing Part was stopped, where its kind or what was found says more. */
export function changeConflict(effect: Effect): string | null {
  const { conflict } = effect
  const added = COMPANY_PARTS[effect.kind]
  if (!isPartChange(effect)) {
    return null
  }
  if (conflict === 'existing_value_changed') {
    return changedValue(effect)
  }
  if (conflict === 'parameter_missing') {
    return 'the parameter it was to change is gone from InvenTree, or now has another template'
  }
  if (!added) {
    return null
  }
  if (conflict === 'manufacturer_part_present' || conflict === 'supplier_part_present') {
    return presentPart(effect, added.noun)
  }
  return conflict === 'company_role_missing'
    ? `the company was no longer a ${added.role} in InvenTree`
    : null
}

/** What a confirmed change did to the Part. */
export function changeMade(effect: Effect) {
  const added = addedCompanyPart(effect)
  return added
    ? `Added to the Part as ${added} #${effect.remote_pks[0]}`
    : `Changed from “${effect.inputs.expected}” to “${effect.inputs.data}”`
}

/** What a change whose result isn't known may have done, and for a value what settles it. */
export function changeUnknown(effect: Effect, sending: boolean) {
  const added = addedCompanyPart(effect)
  if (added) {
    return `This ${added} may have been added to the Part. This round never sends it again.`
  }
  const { expected, data } = effect.inputs
  const unknown = `It isn’t known whether the value changed from “${expected}” to “${data}”.`
  return sending
    ? unknown
    : `${unknown} An inspection reads what the parameter holds now, so entering “${data}” yourself in InvenTree settles this too. This round never sends it again.`
}

/** The InvenTree Part a change is on, by the batch's latest read of it. */
export function changedPart(effect: Effect, batch: CaptureSnapshotDto) {
  const pk = effect.inputs.part
  if (!isPartChange(effect) || !pk) {
    return undefined
  }
  const read = batch.observations.findLast((item) => item.model === 'part' && item.pk === pk)
  return { pk, name: read?.label ?? `Part ${pk}` }
}

/** Whether an effect puts a file on a manufacturer part, which only `/5` plans do. */
export const isMakerFile = ({ kind }: Kind) => kind === 'manufacturer_datasheet'

/**
 * What a new supplier part or a manufacturer part's file needs from its own round: the manufacturer
 * part, or for a whole document whose manufacturer part was made, the pages it goes beside.
 */
export function neededPart(effect: Effect, effects: readonly Effect[]) {
  const needed = effects.filter((item) => effect.dependencies.includes(item.operation_key))
  if (isMakerFile(effect)) {
    // The manufacturer part comes before the files on it, so it is blamed first.
    return needed.find((item) => item.certainty !== 'confirmed')
  }
  return effect.kind === 'add_supplier_part'
    ? needed.find((item) => item.kind === 'add_manufacturer_part')
    : undefined
}
