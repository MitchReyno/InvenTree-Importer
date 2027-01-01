import { approvedTagNamesValid } from '#/inventory/tags.ts'
import {
  CatalogueDraftError,
  checkPartSpecDrafts,
  isDraftReference,
  referenceKey,
  type CaptureCatalogueDraftRecordDto,
  type CaptureObservationDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { IntakeError } from '#/errors/intake-error.ts'
import { PART_PARAMETER_MODEL } from '#/inventory/match-reads.ts'

export class PartSpecError extends IntakeError {
  constructor(public readonly code: string) {
    super(code)
  }
}

type Reference =
  | CapturePartSpecDto['category']
  | CapturePartSpecDto['parameters'][number]['template']
  | CapturePartSpecDto['parameters'][number]['category_mapping']
  | NonNullable<CapturePartSpecDto['manufacturer']>['company']
  | NonNullable<CapturePartSpecDto['supplier']>['company']
type Mapped = Extract<Reference, { pk: string }>

/** Whether a Part's parameter can use a template: it is enabled, and for Parts or any model. */
export const usableForParts = <T extends { enabled: boolean; model_type: string | null }>(
  template: T,
): template is T & { model_type: typeof PART_PARAMETER_MODEL | null } =>
  template.enabled && (template.model_type === null || template.model_type === PART_PARAMETER_MODEL)

/** The existing records a spec names; drafts are checked against the batch's drafts instead. */
export function partSpecReferences(spec: CapturePartSpecDto): Mapped[] {
  const references: Reference[] = [
    spec.category,
    ...spec.parameters.flatMap((parameter) => [parameter.template, parameter.category_mapping]),
    ...(spec.manufacturer ? [spec.manufacturer.company] : []),
    ...(spec.supplier ? [spec.supplier.company] : []),
  ]
  return references.filter((reference): reference is Mapped => !isDraftReference(reference))
}

/**
 * Mapping identity and semantic roles must come from complete target observations, and each
 * draft the spec names must be one of the batch's active drafts of the right kind.
 */
export function validatePartSpec(
  spec: CapturePartSpecDto,
  contextId: string,
  observations: readonly CaptureObservationDto[],
  drafts: readonly CaptureCatalogueDraftRecordDto[] = [],
  suppliers: Pick<CaptureSnapshotDto, 'reference_drafts'> = { reference_drafts: [] },
) {
  if (!approvedTagNamesValid(spec.tags)) {
    throw new PartSpecError('invalid_or_duplicate_tag_name')
  }
  try {
    checkPartSpecDrafts(spec, drafts, suppliers)
  } catch (error) {
    if (error instanceof CatalogueDraftError) {
      // TODO(#739): the contract error is dropped; keep it as the cause.
      throw new PartSpecError(error.code)
    }
    throw error
  }
  const category = isDraftReference(spec.category) ? null : spec.category.pk
  for (const reference of partSpecReferences(spec)) {
    const observed = observations.find((item) => item.id === reference.observation_id)
    if (
      !observed ||
      reference.target_context_id !== contextId ||
      observed.target_context_id !== contextId ||
      observed.model !== reference.model ||
      observed.pk !== reference.pk ||
      observed.mapping?.kind !== reference.model
    ) {
      throw new PartSpecError('mapping_observation_invalid')
    }
    if (observed.mapping.kind === 'parameter_template' && !usableForParts(observed.mapping)) {
      throw new PartSpecError('parameter_category_incompatible')
    }
    if (observed.mapping.kind === 'category_parameter') {
      // Every parameter citing this observation must use its template.
      const parameters = spec.parameters.filter(
        (item) =>
          !isDraftReference(item.category_mapping) &&
          item.category_mapping.observation_id === reference.observation_id,
      )
      const templateKey = `pk:${observed.mapping.template_id}`
      if (
        !parameters.length ||
        observed.mapping.category_id !== category ||
        parameters.some((parameter) => referenceKey(parameter.template) !== templateKey)
      ) {
        throw new PartSpecError('parameter_category_incompatible')
      }
    }
    if (observed.mapping.kind === 'company') {
      const usedBy = (company: Reference | undefined) =>
        company !== undefined &&
        !isDraftReference(company) &&
        company.observation_id === reference.observation_id

      const manufacturer = usedBy(spec.manufacturer?.company)
      const supplier = usedBy(spec.supplier?.company)
      if (
        (manufacturer && !observed.mapping.manufacturer) ||
        (supplier && !observed.mapping.supplier)
      ) {
        throw new PartSpecError('company_role_incompatible')
      }
    }
  }
}
