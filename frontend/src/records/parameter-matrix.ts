import {
  specReferenceLabel,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type CapturePartSpecDto,
  type ConfidenceDto,
  type RecordOriginDto,
  type RecordSourcesDto,
} from '@invimport/contracts'

type Parameter = CapturePartSpecDto['parameters'][number]

/** A column or group key: an existing record's PK, or `draft:<id>` for a draft. */
function keyOf(reference: { pk: string } | { draft_id: string }) {
  return 'pk' in reference ? reference.pk : `draft:${reference.draft_id}`
}

type StepOrigin = Extract<RecordOriginDto, { kind: 'step' }>
type Said = Pick<StepOrigin, 'source_kind' | 'confidence'>

type AgentSaid = {
  step: StepOrigin['step']
  confidence: ConfidenceDto
  sources: RecordSourcesDto
  /** The agent's own reason. */
  why?: string
}

/** What the step said of a value, for its chip, when it gave a level and sources. */
function saidBy(origin: StepOrigin): { said?: AgentSaid } {
  const { step, confidence, sources } = origin
  const why = origin.chosen_because ?? origin.stated_reason

  return confidence && sources
    ? { said: { step, confidence, sources, ...(why ? { why } : {}) } }
    : {}
}

/** A value its step's sources disagree on: what it used, the others and why. */
export type MatrixConflict = {
  used: Said & { value: string }
  alternatives: NonNullable<StepOrigin['alternatives']>
  because?: string
  step: StepOrigin['step']
  /** What "Use <value>" sends back with the chosen alternative. */
  template: Parameter['template']
  categoryMapping: Parameter['category_mapping']
  /** The parameter as read, sent as the base when it names a draft. */
  read: Parameter
}

export type MatrixCell = {
  value?: string
  /** The parameter record to open for this Part and template. */
  recordKey?: string
  /** Another Part in the category has this template, or the category needs it, and this Part does not. */
  missing: boolean
  /** The operator set this value. */
  added: boolean
  /** The category needs this template; the step found no value for it. */
  required?: boolean
  /** Why the step found no value, when it said. */
  reason?: string | null
  conflict?: MatrixConflict
  /** The step's level and sources summary, when it gave them. */
  said?: AgentSaid
  /** An agent's value that fills the Part itself: as accepted, or unconfirmed and why. */
  outcome?: Pick<StepOrigin, 'used' | 'reasons'>
}

export type MatrixGroup = {
  category: string
  templates: { pk: string; label: string; required?: boolean }[]
  rows: { partId: string; label: string; cells: Record<string, MatrixCell> }[]
}

/** Records › Parameters as one Part × template matrix per category, for the batch's new Parts. */
export function parameterMatrix(
  batch: CaptureSnapshotDto,
  records: BatchRecordDto[],
): MatrixGroup[] {
  const parameterRecord = (partId: string, key: string) =>
    records.find((record) => {
      const target = record.target
      if (target?.kind !== 'parameter' || target.part_subject_id !== partId) {
        return false
      }
      return 'template_pk' in target
        ? target.template_pk === key
        : `draft:${target.template_draft_id}` === key
    })

  const groups = new Map<string, MatrixGroup>()
  for (const part of batch.parts) {
    if (part.choice.mode !== 'create') {
      continue
    }
    const { spec } = part.choice
    const category = keyOf(spec.category)
    const group = groups.get(category) ?? {
      category: specReferenceLabel(batch, spec.category) ?? `Category #${category}`,
      templates: [],
      rows: [],
    }
    for (const parameter of spec.parameters) {
      const pk = keyOf(parameter.template)
      if (!group.templates.some((template) => template.pk === pk)) {
        group.templates.push({
          pk,
          label: specReferenceLabel(batch, parameter.template) ?? `Template #${pk}`,
        })
      }
    }
    const cells: Record<string, MatrixCell> = {}
    for (const parameter of spec.parameters) {
      const record = parameterRecord(part.id, keyOf(parameter.template))
      const origin = record?.fields.find((field) => field.name === 'value')?.origin
      cells[keyOf(parameter.template)] = {
        value: parameter.value,
        recordKey: record?.key,
        missing: false,
        added: record?.fields.some((field) => field.origin.kind === 'operator') ?? false,
        ...(origin?.kind === 'step' && differingAlternatives(origin).length
          ? { conflict: conflictOf(parameter, origin) }
          : {}),
        ...(origin?.kind === 'step' ? saidBy(origin) : {}),
      }
    }
    const partRecord = records.find(
      (item) => item.target?.kind === 'part' && item.target.part_subject_id === part.id,
    )
    // An agent's values fill the Part without being in its captured spec.
    for (const record of records) {
      const { target } = record
      const value = record.fields.find((field) => field.name === 'value')
      if (
        target?.kind !== 'parameter' ||
        target.part_subject_id !== part.id ||
        !('template_pk' in target) ||
        cells[target.template_pk] ||
        value?.origin.kind !== 'step'
      ) {
        continue
      }
      const pk = target.template_pk
      const { used, reasons } = value.origin
      if (!group.templates.some((template) => template.pk === pk)) {
        const known = records.find(
          (item) => item.type === 'parameter_template' && item.mapped?.pk === pk,
        )
        // An unconfirmed value's template is no record of the batch's, so its proposal names it.
        const proposed = partRecord?.proposed_values?.find((item) => item.template_pk === pk)
        group.templates.push({ pk, label: known?.label ?? proposed?.label ?? `Template #${pk}` })
      }
      cells[pk] = {
        value: value.value ?? undefined,
        recordKey: record.key,
        missing: false,
        added: false,
        ...saidBy(value.origin),
        ...(used ? { outcome: { used, reasons } } : {}),
      }
    }
    // Templates the category needs that the Part's step found no value for.
    const required = partRecord?.required_missing
    for (const missing of required ?? []) {
      const known = group.templates.find((template) => template.pk === missing.template_pk)
      if (known) {
        known.required = true
      } else {
        group.templates.push({ pk: missing.template_pk, label: missing.name, required: true })
      }
      cells[missing.template_pk] ??= {
        missing: true,
        added: false,
        required: true,
        reason: missing.reason,
      }
    }
    group.rows.push({ partId: part.id, label: part.label, cells })
    groups.set(category, group)
  }

  for (const group of groups.values()) {
    for (const row of group.rows) {
      for (const template of group.templates) {
        row.cells[template.pk] ??= {
          missing: true,
          added: false,
          ...(template.required ? { required: true } : {}),
        }
      }
    }
  }

  return [...groups.values()]
}

/**
 * The step's alternatives that disagree with its value. With a sources summary, only those the
 * summary counts as a different value do, not one equal to it.
 */
function differingAlternatives(origin: StepOrigin) {
  const alternatives = origin.alternatives ?? []
  if (!origin.sources) {
    return alternatives
  }
  const different = new Set(
    origin.sources.others
      .filter((other) => other.from.some((from) => from.alternative))
      .map((other) => other.value),
  )
  return alternatives.filter((alternative) => different.has(alternative.value))
}

function conflictOf(parameter: Parameter, origin: StepOrigin): MatrixConflict {
  return {
    used: {
      value: parameter.value,
      ...(origin.source_kind ? { source_kind: origin.source_kind } : {}),
      ...(origin.confidence ? { confidence: origin.confidence } : {}),
    },
    alternatives: differingAlternatives(origin),
    ...(origin.chosen_because ? { because: origin.chosen_because } : {}),
    step: origin.step,
    template: parameter.template,
    categoryMapping: parameter.category_mapping,
    read: parameter,
  }
}
