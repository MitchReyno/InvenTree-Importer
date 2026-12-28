import { PARAMETER_VALUE_MAX_CHARACTERS, validParameterFillValue } from '@invimport/contracts'
import { readsAsHtml, storedText } from './stored-text.ts'

/** What a parameter template restricts its values to. */
export interface TemplateValues {
  checkbox: boolean
  /** The values it takes; empty when it takes any. */
  choices: string[]
  /** Its choices come from a selection list, which the template's own read doesn't give. */
  selectionList: boolean
}

/** Why InvenTree wouldn't store a value exactly as approved. */
export type ValueRefusal = 'text' | 'checkbox' | 'choices' | 'selection_list'

/** A template detail's rules, or null when it doesn't state them. */
export function templateValues(row: Record<string, unknown>): TemplateValues | null {
  const { checkbox, choices, selectionlist } = row
  if (typeof checkbox !== 'boolean' || (choices !== null && typeof choices !== 'string')) {
    return null
  }
  if (selectionlist === undefined) {
    return null
  }
  return {
    checkbox,
    // `ParameterTemplate.get_choices` (common/models.py in InvenTree 1.5.0).
    choices: (choices ?? '')
      .split(',')
      .map((choice) => choice.trim())
      .filter((choice) => choice !== ''),
    selectionList: selectionlist !== null,
  }
}

/** Whether InvenTree stores the text as it is, without trimming, cleaning or refusing it. */
export function storesExactly(text: string) {
  return text !== '' && text === storedText(text) && !readsAsHtml(text)
}

/**
 * Why a template wouldn't store a value as approved, or null. `Parameter.save` rewrites a
 * checkbox's value to `True` or `False`, and `Parameter.clean` takes only a listed choice, in the
 * same case (common/models.py in InvenTree 1.5.0).
 * TODO(#1380): a value the template's units can't convert isn't caught here.
 */
export function valueRefusal(template: TemplateValues, value: string): ValueRefusal | null {
  if (!storesExactly(value)) {
    return 'text'
  }
  if (template.selectionList) {
    return 'selection_list'
  }
  if (template.checkbox) {
    return value === 'True' || value === 'False' ? null : 'checkbox'
  }
  return template.choices.length === 0 || template.choices.includes(value) ? null : 'choices'
}

/** The words InvenTree reads as each of a checkbox's values (`str2bool`, InvenTree/helpers.py). */
const CHECKBOX_WORDS = new Map<unknown, readonly string[]>([
  ['True', ['1', 'y', 'yes', 't', 'true', 'ok', 'on']],
  ['False', ['0', 'n', 'no', 'none', 'f', 'false', 'off']],
])

/**
 * Whether a parameter InvenTree 1.5.0 answers holds the value sent. A checkbox's is stored as
 * `True` or `False` (`Parameter.save`, common/models.py), whichever word was sent for it. It also
 * stores `False` for a word it doesn't know, which isn't what was sent.
 */
export function holdsValue(parameter: Record<string, unknown>, sent: string) {
  const { data, template_detail: template } = parameter
  if (data === sent) {
    return true
  }
  const checkbox = (template as { checkbox?: unknown } | null | undefined)?.checkbox === true
  return checkbox && (CHECKBOX_WORDS.get(data) ?? []).includes(sent.toLowerCase())
}

/** Whether InvenTree keeps this new parameter value as it is, before its template's own rules. */
export function validChangedValue(value: unknown): value is string {
  return validParameterFillValue(value) && storesExactly(value)
}

/** Whether a parameter holds a value a change may replace; an empty one is a gaps fill. */
export function populatedValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    [...value].length <= PARAMETER_VALUE_MAX_CHARACTERS
  )
}
