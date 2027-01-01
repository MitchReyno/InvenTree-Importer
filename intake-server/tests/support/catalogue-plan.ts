import type { CapturePartSpecDto, CatalogueDraftKind } from '@invimport/contracts'
import {
  catalogueCreateKey,
  catalogueSpecDigest,
  orderedCatalogue,
  type CatalogueBinding,
  type CatalogueRecord,
} from '#/execution/effects/catalogue-plan.ts'
import {
  logicalEffectKey,
  partSpecDigest,
  type CompanyBinding,
  type PartBinding,
  type RecordPrior,
} from '#/execution/effects/effects-plan.ts'
import { buildRealServerPlan } from '#/execution/effects/stage-effects-plan.ts'
import { linkEffectKey } from '#/execution/effects/stock-steps.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { ManualMaterial } from '#/review/model.ts'
import { id, part, SCOPE, SOURCE } from './effects-run-plan.ts'

/** A batch's catalogue drafts, by what each is called below. */
export const DRAFTS = {
  /** `Memory`, in a category InvenTree already has. */
  memory: {
    draftId: id(801),
    kind: 'category',
    spec: { name: 'Memory', parent: { pk: '81' } },
  },
  /** `EPROM`, in `Memory`. */
  eprom: {
    draftId: id(802),
    kind: 'category',
    spec: { name: 'EPROM', parent: { draftId: id(801) } },
  },
  resistance: {
    draftId: id(803),
    kind: 'parameter_template',
    spec: { name: 'Pull-up', units: 'ohm', choices: [], checkbox: false },
  },
  grade: {
    draftId: id(804),
    kind: 'parameter_template',
    spec: { name: 'Grade', units: null, choices: ['Commercial', 'Military'], checkbox: false },
  },
  resistanceLink: {
    draftId: id(805),
    kind: 'category_parameter',
    spec: { category: { draftId: id(802) }, template: { draftId: id(803) } },
  },
  gradeLink: {
    draftId: id(806),
    kind: 'category_parameter',
    spec: { category: { draftId: id(802) }, template: { draftId: id(804) } },
  },
  /** Joins a template InvenTree already has to a new category. */
  existingLink: {
    draftId: id(807),
    kind: 'category_parameter',
    spec: { category: { draftId: id(802) }, template: { pk: '11' } },
  },
  acme: { draftId: id(808), kind: 'manufacturer', spec: { name: 'Acme' } },
} as const satisfies Record<string, CatalogueRecord>
export type DraftName = keyof typeof DRAFTS

export const draftReference = <K extends CatalogueDraftKind>(record: {
  draftId: string
  kind: K
}) => ({ draft_id: record.draftId, kind: record.kind })

const mapped = part(id(401), 'New Part', null).spec
const BARE = { parameters: [], manufacturer: null, supplier: null }

/** A Part in the new category, with a new manufacturer and three parameters, two of them new. */
export const DRAFTED_SPEC: CapturePartSpecDto = {
  ...mapped,
  category: draftReference(DRAFTS.eprom),
  parameters: [
    {
      template: draftReference(DRAFTS.resistance),
      category_mapping: draftReference(DRAFTS.resistanceLink),
      value: '10',
    },
    {
      template: draftReference(DRAFTS.grade),
      category_mapping: draftReference(DRAFTS.gradeLink),
      value: 'Military',
    },
    {
      template: mapped.parameters[0]!.template,
      category_mapping: draftReference(DRAFTS.existingLink),
      value: '10k',
    },
  ],
  manufacturer: { company: draftReference(DRAFTS.acme), mpn: 'MPN-1' },
}

/** A Part that needs one kind of draft, for a run that costs less than the whole catalogue's. */
export const SMALL: Record<'memory' | 'resistance' | 'acme', CatalogueRecords> = {
  memory: {
    spec: { category: draftReference(DRAFTS.memory), ...BARE },
  },
  /** A new template on a category InvenTree already has, which its link names. */
  resistance: {
    spec: {
      ...BARE,
      category: mapped.category,
      parameters: [DRAFTED_SPEC.parameters[0]!],
    },
    drafts: {
      resistanceLink: {
        ...DRAFTS.resistanceLink,
        spec: { category: { pk: '81' }, template: { draftId: id(803) } },
      },
    },
  },
  acme: {
    spec: { ...BARE, category: mapped.category, manufacturer: DRAFTED_SPEC.manufacturer },
  },
}

export function partBinding(
  spec: CapturePartSpecDto,
  prior: RecordPrior | null = null,
  subjectId = id(401),
) {
  return { subjectId, spec, specDigest: partSpecDigest(spec), prior } as PartBinding
}

/** What a lot's effect says of the new Part it is of, as Review's material holds it. */
export const lotEffect = (lotId: string, { subjectId }: Pick<PartBinding, 'subjectId'>) =>
  ({
    lot_id: lotId,
    part_operation_key: logicalEffectKey(subjectId, 'create_part'),
  }) as ManualMaterial['effects'][number]

export interface CatalogueRecords {
  /** The drafts an earlier run of the source made. */
  priors?: Partial<Record<DraftName, RecordPrior>>
  /** Changes to the drafts themselves. */
  drafts?: Partial<Record<DraftName, CatalogueRecord>>
  /** What the Part is made from; a smaller spec brings fewer drafts. */
  spec?: Partial<CapturePartSpecDto>
  /** An earlier run's Part, whose stock alone is new. */
  partPrior?: RecordPrior
  /** Another Part of the batch, whose create a later round may still make. */
  subjectId?: string
  /** The plan's new suppliers. */
  companies?: CompanyBinding[]
  /** Moves the stock line to another key, as each approval of a source must. */
  lines?: number
}

/** The drafts as a plan binds them, each by its name in `DRAFTS`. */
export function draftBindings({ priors = {}, drafts = {} }: CatalogueRecords = {}) {
  const names = Object.keys(DRAFTS) as DraftName[]
  return new Map<string, CatalogueBinding>(
    names.map((name) => {
      const record: CatalogueRecord = drafts[name] ?? DRAFTS[name]
      const binding = { ...record, specDigest: catalogueSpecDigest(record.spec) }
      return [record.draftId, { ...binding, prior: priors[name] ?? null } as CatalogueBinding]
    }),
  )
}

/** The records those drafts name that InvenTree already has. */
export const EXISTING = {
  categories: [{ pk: 81, name: 'Components' }],
  templates: [{ pk: 11, name: 'Resistor value' }],
}

/** The Part of a plan, the drafts it needs, and the key its stock line names it by. */
export function draftedPart(records: CatalogueRecords = {}) {
  const { partPrior, spec = {}, subjectId } = records
  const binding = partBinding({ ...DRAFTED_SPEC, ...spec }, partPrior ?? null, subjectId)
  return {
    binding,
    catalogue: orderedCatalogue([binding], draftBindings(records)),
    part: partPrior?.pk ?? null,
    partOperationKey: partPrior ? null : logicalEffectKey(binding.subjectId, 'create_part'),
  }
}

/** A `/5` plan that makes a Part from the batch's catalogue drafts, and one stock line on it. */
export function cataloguePlan(records: CatalogueRecords = {}) {
  const { lines = 0 } = records
  const { binding, catalogue, part: held, partOperationKey } = draftedPart(records)
  const stock = id(101 + lines)
  const { plan } = buildRealServerPlan(
    {
      ...SCOPE,
      parts: [binding],
      partAttachments: [],
      locations: [],
      companies: records.companies ?? [],
      catalogue,
      operations: [
        {
          operationKey: stock,
          contributionKey: id(201 + lines),
          part: held,
          partOperationKey,
          location: null,
          locationOperationKey: null,
          quantity: '2.5',
          barcode: contributionBarcode(SOURCE, id(201 + lines)),
        },
      ],
      evidence: [],
      attachments: [],
      partImages: [],
      gapsFills: [],
    },
    'owned-fake-effects/5',
  )
  return { plan, keys: { ...plannedKeys(binding.subjectId), stock, link: linkEffectKey(stock) } }
}

/** Every operation the drafts and their Part can bring to a plan. */
export function plannedKeys(subjectId: string) {
  const creates = Object.fromEntries(
    Object.entries(DRAFTS).map(([name, record]) => [name, catalogueCreateKey(record)]),
  ) as Record<DraftName, string>
  const parameter = (template: string) => logicalEffectKey(subjectId, 'parameter', template)
  return {
    ...creates,
    createPart: logicalEffectKey(subjectId, 'create_part'),
    resistanceValue: parameter(DRAFTS.resistance.draftId),
    gradeValue: parameter(DRAFTS.grade.draftId),
    existingValue: parameter('11'),
    manufacturerPart: logicalEffectKey(subjectId, 'manufacturer'),
    supplierPart: logicalEffectKey(subjectId, 'supplier'),
  }
}
