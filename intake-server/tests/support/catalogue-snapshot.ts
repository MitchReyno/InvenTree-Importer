import type {
  CapturePartSpecDto,
  CaptureSnapshotDto,
  InventoryMappingDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'
import { materialize } from '#/review/model.ts'
import { reviewVectorSnapshot, VECTOR_LOT_A, VECTOR_LOT_B } from './review-vectors.ts'

type Draft = NonNullable<CaptureSnapshotDto['catalogue_drafts']>[number]
type DraftValue<K extends Draft['kind']> = Extract<Draft, { kind: K }>['value']

const { target_context_id: CONTEXT, actor_id: ACTOR, revision, updated_at } = reviewVectorSnapshot
const saved = { version: revision, actor_id: ACTOR, created_at: updated_at }

const observed = <M extends string>(n: number, model: M, pk: string) => ({
  observation_id: testId('7', n),
  target_context_id: CONTEXT,
  model,
  pk,
})
/** A category and a template InvenTree already has, as Capture observed them. */
export const COMPONENTS = observed(81, 'category', '81')
export const RESISTANCE = observed(11, 'parameter_template', '11')

const observation = (
  reference: ReturnType<typeof observed>,
  label: string,
  mapping: InventoryMappingDto,
) => ({
  id: reference.observation_id,
  model: reference.model as 'category',
  pk: reference.pk,
  target_context_id: CONTEXT,
  label,
  observed_at: updated_at,
  mapping,
})

export const MEMORY = testId('d', 1)
export const EPROM = testId('d', 2)
export const GRADE = testId('d', 3)
export const GRADE_LINK = testId('d', 4)
export const RESISTANCE_LINK = testId('d', 5)
export const ACME = testId('d', 6)
/** Drafted, but used by no Part. */
export const UNUSED = testId('d', 7)

export interface DraftValues {
  memory?: Partial<DraftValue<'category'>>
  eprom?: Partial<DraftValue<'category'>>
  grade?: Partial<DraftValue<'parameter_template'>>
  acme?: Partial<DraftValue<'manufacturer'>>
}

const drafted = <K extends Draft['kind']>(kind: K, draftId: string) => ({ draft_id: draftId, kind })

function drafts({ memory, eprom, grade, acme }: DraftValues): Draft[] {
  const draft = <K extends Draft['kind']>(kind: K, draft_id: string, value: DraftValue<K>) =>
    ({ draft_id, kind, value, ...saved }) as Draft
  return [
    draft('category', MEMORY, { name: 'Memory', parent: COMPONENTS, ...memory }),
    draft('category', EPROM, { name: 'EPROM', parent: drafted('category', MEMORY), ...eprom }),
    draft('parameter_template', GRADE, {
      name: 'Grade',
      units: null,
      choices: ['Commercial', 'Military'],
      checkbox: false,
      ...grade,
    }),
    draft('category_parameter', GRADE_LINK, {
      category: drafted('category', EPROM),
      template: drafted('parameter_template', GRADE),
    }),
    draft('category_parameter', RESISTANCE_LINK, {
      category: drafted('category', EPROM),
      template: RESISTANCE,
    }),
    draft('manufacturer', ACME, { name: 'Acme', ...acme }),
    draft('manufacturer', UNUSED, { name: 'Nobody' }),
  ]
}

const SPEC: CapturePartSpecDto = {
  name: '27C256',
  category: drafted('category', EPROM),
  parameters: [
    {
      template: drafted('parameter_template', GRADE),
      category_mapping: drafted('category_parameter', GRADE_LINK),
      value: 'Military',
    },
    {
      template: RESISTANCE,
      category_mapping: drafted('category_parameter', RESISTANCE_LINK),
      value: '10k',
    },
  ],
  manufacturer: { company: drafted('manufacturer', ACME), mpn: '27C256-15' },
  supplier: null,
  tags: [],
}

/** The vector batch, whose two lots share a new Part made from the batch's catalogue drafts. */
export function catalogueSnapshot(
  values: DraftValues = {},
  spec: Partial<CapturePartSpecDto> = {},
): CaptureSnapshotDto {
  const snapshot = structuredClone(reviewVectorSnapshot)
  snapshot.catalogue_drafts = drafts(values)
  snapshot.parts[0]!.choice = { mode: 'create', spec: { ...SPEC, ...spec } }
  snapshot.observations.push(
    observation(COMPONENTS, 'Components', { kind: 'category' }),
    observation(RESISTANCE, 'Resistance', {
      kind: 'parameter_template',
      model_type: 'part.part',
      enabled: true,
    }),
  )
  return snapshot
}

/** What Review makes of the batch where the deployment can create catalogue records, or can't. */
export function catalogueMaterial(snapshot: CaptureSnapshotDto, createsCatalogue = true) {
  return materialize(
    snapshot,
    [VECTOR_LOT_A, VECTOR_LOT_B],
    new Map(),
    EMPTY_REVIEW_CONTEXT,
    new Set(),
    null,
    new Map(),
    new Map(),
    new Map(),
    createsCatalogue,
  )
}
