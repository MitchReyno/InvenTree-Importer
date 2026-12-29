import type {
  ManualEffectDto,
  ManualPartAttachmentDto,
  ManualPreviewDto,
  SupportedEffectPreviewDto,
} from '@invimport/contracts'
import type { EffectsPlan, EffectKind, EffectOperation } from '#/execution/effects/effects-plan.ts'
import { RECORD_FILE_MODELS } from '#/execution/record-files/model.ts'
import { recordFileCounts } from '#/execution/record-files/targets.ts'
import { evidencePreview } from './media/media-preview.ts'

/** How many records of each kind a plan's provenance files can go on, for a plan with them. */
export function recordFileCountsPreview(plan: EffectsPlan): ManualPreviewDto['record_file_counts'] {
  if (!plan.recordFiles) {
    return undefined
  }
  const counts = recordFileCounts(plan)
  return RECORD_FILE_MODELS.flatMap((model) => {
    const count = counts[model]
    return count ? [{ model, count: String(count) }] : []
  })
}

const labels: Record<EffectKind, string> = {
  create_part: 'Create one shared Part',
  parameter: 'Create mapped parameter',
  manufacturer: 'Create manufacturer relationship',
  supplier: 'Create supplier relationship',
  part_attachment: 'Attach selected file to Part',
  create_location: 'Create new stock location',
  create_company: 'Create new supplier company',
  create_category: 'Create new category',
  create_template: 'Create new parameter template',
  create_category_link: 'Add the parameter to the category',
  create_manufacturer: 'Create new manufacturer company',
  part_image: 'Set the Part image',
  datasheet_fill: 'Add the datasheet to the Part',
  parameter_fill: 'Fill a missing key parameter',
  parameter_change: 'Change a parameter’s value',
  add_manufacturer_part: 'Add a manufacturer part to the Part',
  add_supplier_part: 'Add a supplier part to the Part',
  manufacturer_datasheet: 'Attach the datasheet to the manufacturer part',
  create_order: 'Create the purchase order',
  order_note: 'Add the order’s notes',
  create_order_line: 'Add the lot’s line to the order',
  issue_order: 'Issue the order',
  complete_order: 'Complete the order',
  link_stock_barcode: 'Link the stock item to its intake barcode',
  stock_tags: 'Set the stock item’s tags',
  stock_note: 'Add the stock item’s notes',
  stock_attachment: 'Attach selected photo to the stock item',
}

export function supportedEffectsPreview(plan: EffectsPlan): SupportedEffectPreviewDto[] {
  return plan.effects.map((effect) => ({
    operation_key: effect.operationKey,
    part_subject_id: effect.partSubjectId,
    kind: effect.kind,
    label: effectLabel(effect),
    dependencies: effect.dependencies,
    inputs: effect.input,
    ...templateChoices(plan, effect),
  }))
}

/** What the row says it does; a `/5` file says which document it attaches. */
function effectLabel({ kind, input }: EffectOperation) {
  if (kind === 'part_attachment' && input.comment) {
    return `Attach “${input.comment}” to the Part`
  }
  return kind === 'manufacturer_datasheet'
    ? `Attach “${input.comment}” to the manufacturer part`
    : labels[kind]
}

/** A new template's choices, which its effect input holds only by count and digest. */
function templateChoices(plan: EffectsPlan, effect: EffectOperation) {
  const draft = plan.catalogue?.find((item) => item.draftId === effect.partSubjectId)
  return effect.kind === 'create_template' &&
    draft?.kind === 'parameter_template' &&
    draft.spec.choices.length
    ? { choices: draft.spec.choices }
    : {}
}

export function partAttachmentsPreview(
  plan: EffectsPlan,
  effects: ManualEffectDto[],
): ManualPartAttachmentDto[] {
  return plan.partAttachments.map((transfer) => {
    const binding = plan.parts.find((part) => part.subjectId === transfer.partSubjectId)
    const label =
      binding?.spec.name ??
      effects.find((effect) => effect.part_id === transfer.part)?.part_label ??
      `Part #${transfer.part}`
    const fields = {
      ...evidencePreview(transfer.version),
      artifact_key: transfer.artifactKey,
      part_subject_id: transfer.partSubjectId,
      part_label: label,
      destination: 'part_attachment' as const,
      prior_run_id: transfer.prior?.runId ?? null,
      prior_remote_pk: transfer.prior?.pk ?? null,
    }
    return transfer.part !== null
      ? { ...fields, part_id: transfer.part }
      : { ...fields, part_id: null, part_operation_key: transfer.partOperationKey! }
  })
}
