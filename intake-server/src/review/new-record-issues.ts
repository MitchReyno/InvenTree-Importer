import {
  COMPANY_PART_NUMBER_MAX_CHARACTERS,
  isDraftReference,
  specReferenceLabel,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type ManualIssueDto,
} from '@invimport/contracts'
import type { CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import {
  logicalEffectKey,
  type CompanyBinding,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import { newValueRefusal, type TemplateValues } from '#/inventory/parameter-values.ts'
import { readsAsHtml } from '#/inventory/stored-text.ts'
import { draftIssue, draftName, shortened } from './catalogue-material.ts'
import { HTML_TEXT_ADVICE, issue } from './issue.ts'
import type { ManualMaterial } from './model.ts'

/** InvenTree's limit for a Part's name (part/models.py in InvenTree 1.5.0 and 1.7.8). */
const PART_NAME_MAX_CHARACTERS = 100

type Effects = Pick<ManualMaterial, 'effects'>
type Parameter = CapturePartSpecDto['parameters'][number]
type Snapshot = Pick<CaptureSnapshotDto, 'observations' | 'catalogue_drafts' | 'reference_drafts'>

/** Each new Part's plan with each lot that needs it. One an earlier run made is sent nothing. */
function newPartLots({ effects }: Effects, parts: readonly PartBinding[]) {
  return parts
    .filter((part) => !part.prior)
    .flatMap(({ subjectId, spec }) =>
      effects
        .filter(
          (effect) =>
            'part_operation_key' in effect &&
            effect.part_operation_key === logicalEffectKey(subjectId, 'create_part'),
        )
        .map((effect) => ({ spec, lotId: effect.lot_id })),
    )
}

/** Why InvenTree wouldn't take text a plan holds, or null. An optional field may be empty. */
function textRefusal(text: string, optional = false) {
  if (readsAsHtml(text)) {
    return `would be read as HTML. ${HTML_TEXT_ADVICE}`
  }
  return text === '' && !optional ? 'holds only characters InvenTree removes. Type it again.' : null
}

/** Why InvenTree wouldn't take text as long as this, or null. It counts characters, not units. */
function lengthRefusal(text: string, most: number) {
  const { length } = [...text]
  return length > most
    ? `has ${length} characters, and InvenTree takes at most ${most}. Shorten it.`
    : null
}

/**
 * The text of new Parts that InvenTree would refuse. Capture already keeps a description and a
 * parameter's value within InvenTree's limits.
 */
export function partTextIssues(
  material: Effects,
  parts: readonly PartBinding[],
  snapshot: Snapshot,
): ManualIssueDto[] {
  const valueOf = ({ template }: Parameter) =>
    `value for “${shortened(specReferenceLabel(snapshot, template) ?? 'a parameter', 40)}”`

  return newPartLots(material, parts).flatMap(({ spec, lotId }) => {
    const number = COMPANY_PART_NUMBER_MAX_CHARACTERS
    const texts: [field: string, text: string, most?: number][] = [
      ['name', spec.name, PART_NAME_MAX_CHARACTERS],
      ...(spec.description === undefined
        ? []
        : [['description', spec.description] as [string, string]]),
      ...spec.parameters.map((item): [string, string] => [valueOf(item), item.value]),
      ...(spec.manufacturer
        ? [['MPN', spec.manufacturer.mpn, number] as [string, string, number]]
        : []),
      ...(spec.supplier ? [['SKU', spec.supplier.sku, number] as [string, string, number]] : []),
    ]
    return texts.flatMap(([field, text, most]) => {
      const reason = textRefusal(text) ?? (most ? lengthRefusal(text, most) : null)
      return reason
        ? [issue('part_text_unsupported', `This lot’s new Part: its ${field} ${reason}`, lotId)]
        : []
    })
  })
}

/** The text of the batch's new location and suppliers that InvenTree would refuse. */
export function batchRecordTextIssues(
  { locations }: Pick<ManualMaterial, 'locations'>,
  companies: readonly Pick<CompanyBinding, 'spec' | 'onlyForParts'>[],
): ManualIssueDto[] {
  const inSettings = (kind: string) => `The new ${kind} in Batch settings`

  const records = [
    ...locations.map(({ spec }) => ({ called: inSettings('location'), spec })),
    ...companies.map(({ spec, onlyForParts }) => ({
      called: onlyForParts
        ? `The new supplier “${shortened(spec.name, 40)}” that Parts use`
        : inSettings('supplier'),
      spec,
    })),
  ]
  return records.flatMap(({ called, spec }) =>
    [
      { field: 'name', reason: textRefusal(spec.name) },
      { field: 'description', reason: textRefusal(spec.description, true) },
    ].flatMap(({ field, reason }) =>
      reason ? [issue('batch_record_text_unsupported', `${called}: its ${field} ${reason}`)] : [],
    ),
  )
}

function valueIssue(
  { value }: Parameter,
  name: string,
  template: TemplateValues,
  lotId: string,
  draft: CatalogueBinding | null,
): ManualIssueDto[] {
  const refusal = newValueRefusal(template, value)
  if (!refusal) {
    return []
  }
  const quoted = `“${shortened(value, 40)}”`
  const reason = {
    choices: `InvenTree would refuse ${quoted}: it isn’t one of the choices of ${name}.`,
    units: `InvenTree would refuse ${quoted}: it has no number, and ${name} is measured in ${shortened(template.units ?? '', 20)}.`,
    checkbox: `InvenTree wouldn’t keep ${quoted}: ${name} is a checkbox, which takes True or False.`,
  }[refusal]
  const code = 'catalogue_value_refused'
  return [
    draft
      ? draftIssue(code, `${reason} Change the value or the draft.`, draft, lotId)
      : issue(code, `${reason} Change the value.`, lotId),
  ]
}

/** The values of new Parts that a template this run would create wouldn't take. */
export function draftedValueIssues(
  material: Effects,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
) {
  return newPartLots(material, parts).flatMap(({ spec, lotId }) =>
    spec.parameters.flatMap((parameter) => {
      const { template } = parameter
      const draft =
        isDraftReference(template) && catalogue.find((item) => item.draftId === template.draft_id)
      return draft && draft.kind === 'parameter_template' && !draft.prior
        ? valueIssue(
            parameter,
            draftName(draft),
            { ...draft.spec, selectionList: null, unique: 'none' },
            lotId,
            draft,
          )
        : []
    }),
  )
}

/** A new Part's values for templates InvenTree has, and each lot that needs the Part. */
export interface NewPartValues {
  subjectId: string
  name: string
  lotIds: string[]
  values: { template: string; value: string }[]
}

export function newPartValues(
  material: Effects,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
): NewPartValues[] {
  return parts.flatMap((part) => {
    const lotIds = newPartLots(material, [part]).map(({ lotId }) => lotId)
    const values = part.spec.parameters.flatMap((parameter) => {
      const template = templatePk(parameter, catalogue)
      return template ? [{ template, value: parameter.value }] : []
    })
    const { subjectId, spec } = part
    return lotIds.length && values.length ? [{ subjectId, name: spec.name, lotIds, values }] : []
  })
}

/** A template InvenTree has, as preparation has just read it. */
export interface ReadTemplate {
  label: string
  values: TemplateValues
}

/** The PK of a parameter's template, or undefined while it is still to be made. */
function templatePk({ template }: Parameter, catalogue: readonly CatalogueBinding[]) {
  return isDraftReference(template)
    ? catalogue.find((item) => item.draftId === template.draft_id)?.prior?.pk
    : template.pk
}

/**
 * New Parts that give one parameter twice: by a template's draft, and by the template an earlier
 * run made of it. Capture compares only how each is named, so it takes both.
 */
export function repeatedParameterIssues(
  material: Effects,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
  snapshot: Snapshot,
): ManualIssueDto[] {
  const named = ({ template }: Parameter) =>
    `“${shortened(specReferenceLabel(snapshot, template) ?? 'a parameter')}”`

  return newPartLots(material, parts).flatMap(({ spec, lotId }) => {
    const first = new Map<string, Parameter>()
    return spec.parameters.flatMap((parameter) => {
      const pk = templatePk(parameter, catalogue)
      const earlier = pk && first.get(pk)
      if (pk && !earlier) {
        first.set(pk, parameter)
      }
      return earlier
        ? [
            issue(
              'part_parameter_repeated',
              `This lot’s new Part gives one parameter twice: ${named(earlier)} and ${named(parameter)} are the same template in InvenTree, which an earlier round made. Remove one.`,
              lotId,
            ),
          ]
        : []
    })
  })
}

/** The values of new Parts that a template InvenTree already has wouldn't take. */
export function existingTemplateIssues(
  material: Effects,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
  templates: ReadonlyMap<string, ReadTemplate>,
) {
  return newPartLots(material, parts).flatMap(({ spec, lotId }) =>
    spec.parameters.flatMap((parameter) => {
      // One that couldn't be read has its own issue.
      const read = templates.get(templatePk(parameter, catalogue) ?? '')
      return read
        ? valueIssue(
            parameter,
            `the parameter “${shortened(read.label)}”`,
            read.values,
            lotId,
            null,
          )
        : []
    }),
  )
}
