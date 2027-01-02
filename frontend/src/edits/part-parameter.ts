import {
  isDraftReference,
  referenceKey,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type LinkReferenceDto,
  type TemplateReferenceDto,
} from '@invimport/contracts'
import { specOf } from '#/records/model'
import type { HeldChange } from './kinds'
import type { SavedValue } from './saved-value'

type Parameter = CapturePartSpecDto['parameters'][number]

/** The record a parameter is, by its template's PK or draft identity. */
export function parameterTarget(partId: string, template: TemplateReferenceDto) {
  return isDraftReference(template)
    ? { kind: 'parameter' as const, part_subject_id: partId, template_draft_id: template.draft_id }
    : { kind: 'parameter' as const, part_subject_id: partId, template_pk: template.pk }
}

const parameterOf = (batch: CaptureSnapshotDto, partId: string, key: string) =>
  specOf(batch, partId)?.parameters.find(({ template }) => referenceKey(template) === key)

const change = (partId: string, next: Parameter, base: Parameter | null): HeldChange => ({
  kind: 'record',
  target: parameterTarget(partId, next.template),
  operation: { op: 'set_parameter', ...next, base },
})

/**
 * The value of a parameter a Part has. Its mapping goes with the Part's category and not with this
 * form, so the save takes the one the batch has now.
 */
export const parameterValue = (
  partId: string,
  parameter: Parameter,
  label: string,
): SavedValue<string> => {
  const key = referenceKey(parameter.template)
  return {
    key: `part-parameter:${partId}:${key}`,
    label,
    read: (batch) => parameterOf(batch, partId, key)?.value,
    text: (value) => value,
    parse: (text) => text.trim(),
    change: (value, base, batch) => {
      const now = parameterOf(batch, partId, key) ?? parameter
      return change(partId, { ...now, value }, { ...now, value: base })
    },
  }
}

/** A parameter being added: `template` has the name it was chosen by, in case it is retired. */
export type AddedParameter = {
  template: { reference: TemplateReferenceDto; label: string } | null
  mapping: LinkReferenceDto | null
  value: string
}

export const NO_PARAMETER: AddedParameter = { template: null, mapping: null, value: '' }

const templateKey = ({ template }: AddedParameter) =>
  template ? referenceKey(template.reference) : ''

/** The parameter it stands for, or null for none. */
const parameterFrom = ({ template, mapping, value }: AddedParameter): Parameter | null =>
  template && mapping && { template: template.reference, category_mapping: mapping, value }

/** A parameter to add to a Part. What it replaces is the Part's own of the template chosen. */
export const addedParameter = (partId: string): SavedValue<AddedParameter> => ({
  key: `part-parameter-added:${partId}`,
  label: 'New parameter',
  subject: templateKey,
  read: (batch, held) => {
    if (!specOf(batch, partId)) {
      return undefined
    }
    const own = held?.template && parameterOf(batch, partId, templateKey(held))
    // The saved one's own reference, which the server compares whole. The same template can be read
    // into a batch more than once.
    return own
      ? {
          template: { ...held.template!, reference: own.template },
          mapping: own.category_mapping,
          value: own.value,
        }
      : NO_PARAMETER
  },
  text: ({ value }) => value,
  parse: (text, over) => ({ ...over, value: text.trim() }),
  change: (value, base) => change(partId, parameterFrom(value)!, parameterFrom(base)),
})
