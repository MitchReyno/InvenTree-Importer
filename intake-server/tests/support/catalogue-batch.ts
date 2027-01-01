import { randomUUID } from 'node:crypto'
import { assert, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  isDraftReference,
  type CapturePartSpecDto,
  type ManualPreparationResultDto,
  type ManualPreviewDto,
  type ManualWorkspaceDto,
  type PreparationTreeDto,
} from '@invimport/contracts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { applyInProcess } from './in-process-apply.ts'
import { observe } from './batch-routes.ts'
import { manualFixture } from './manual.ts'
import { approveOf } from './rounds.ts'

/** An existing category the batch's new one goes under. */
export const COMPONENTS = 81

/** The batch's drafts, each by the ID its test gave it. */
const drafts = () => ({
  memory: randomUUID(),
  grade: randomUUID(),
  gradeLink: randomUUID(),
  acme: randomUUID(),
})
type Drafts = ReturnType<typeof drafts>
type DraftName = keyof Drafts

/** Lots A and B, each a new Part in the new category `Memory`; A's also needs every other draft. */
export async function catalogueBatch(
  t: TestContext,
  version: 'fourth' | 'fifth' = 'fifth',
  designated = false,
  wrapMatchReader?: (reader: MatchReader) => MatchReader,
) {
  const fixture = await manualFixture({
    media: true,
    [version]: true,
    designated,
    orders: true,
    wrapMatchReader,
  })
  testCleanup(t).after(() => fixture.dispose())
  const { fake } = fixture
  await fake.seedMatch({ categories: [{ pk: COMPONENTS, name: 'Components' }] })
  const capture = await fixture.seedCapture()
  const path = `/batches/${capture.batch.id}`
  /** Reads an existing record into the batch, as choosing one in Review does. */
  const existing = <M extends 'category' | 'parameter_template'>(model: M, pk: string) =>
    observe(fixture, capture.batch.id, model, pk)
  const category = (pk: string) => existing('category', pk)
  const components = await category(String(COMPONENTS))
  const ids = drafts()
  const reference = (name: DraftName, kind: string) => ({ draft_id: ids[name], kind })
  const values = {
    memory: { kind: 'category', value: { name: 'Memory', parent: components } },
    grade: {
      kind: 'parameter_template',
      value: { name: 'Grade', units: null, choices: ['Commercial', 'Military'], checkbox: false },
    },
    gradeLink: {
      kind: 'category_parameter',
      value: {
        category: reference('memory', 'category'),
        template: reference('grade', 'parameter_template'),
      },
    },
    acme: { kind: 'manufacturer', value: { name: 'Acme' } },
  }
  const edit = (change: unknown) => capture.edit(change as never)
  await edit({
    kind: 'catalogue_draft',
    op: 'create',
    drafts: Object.entries(values).map(([name, value]) => ({
      draft_id: ids[name as DraftName],
      ...value,
    })),
  })
  const bare = {
    category: reference('memory', 'category'),
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  const create = (id: string, spec: object) =>
    edit({ kind: 'part', id, choice: { mode: 'create', spec: spec as CapturePartSpecDto } })
  const graded = {
    ...bare,
    name: 'NMC27C256',
    parameters: [
      {
        template: reference('grade', 'parameter_template'),
        category_mapping: reference('gradeLink', 'category_parameter'),
        value: 'Military',
      },
    ],
    manufacturer: { company: reference('acme', 'manufacturer'), mpn: 'NMC27C256Q' },
  }
  await create(capture.partId, graded)
  await edit({ kind: 'add_part', label: 'Second memory' })
  const second = capture.batch.parts.find((part) => part.id !== capture.partId)!.id
  await create(second, { ...bare, name: 'TMS2716' })
  await edit({ kind: 'lot', id: capture.b.id, part_subject_id: second })

  /** Adds a lot whose new Part goes in a category InvenTree already has, and returns its ID. */
  const addLotIn = async (pk: string) => {
    await edit({ kind: 'add_part', label: 'Third memory' })
    const third = capture.batch.parts.find((part) => part.label === 'Third memory')!.id
    await create(third, { ...bare, name: 'HM6116', category: await category(pk) })
    await edit({ kind: 'add_lot', label: 'Packet C', note: 'Counted 5.', part_subject_id: third })
    const { id } = capture.batch.lots.find((lot) => lot.label === 'Packet C')!
    await edit({ kind: 'lot', id, quantity: { mode: 'set', value: '5' } })
    return id
  }

  const links = new Map<string, string>()
  /** A value for a template InvenTree has, whose new link to the category is drafted once. */
  const templateValue = async (
    into: CapturePartSpecDto['category'],
    pk: string,
    value: string,
  ): Promise<CapturePartSpecDto['parameters'][number]> => {
    const template = await existing('parameter_template', pk)
    const key = `${isDraftReference(into) ? into.draft_id : into.pk} ${pk}`
    const draft_id = links.get(key) ?? randomUUID()
    const link = { draft_id, kind: 'category_parameter' as const }
    if (!links.has(key)) {
      links.set(key, draft_id)
      await edit({
        kind: 'catalogue_draft',
        op: 'create',
        drafts: [{ ...link, value: { category: into, template } }],
      })
    }
    return { template, category_mapping: link, value }
  }

  /** Gives A's Part a template InvenTree has in place of the drafted one. */
  const useTemplate = async (pk: string, value = 'Military') => {
    const memory = { draft_id: ids.memory, kind: 'category' as const }
    await create(capture.partId, {
      ...graded,
      parameters: [await templateValue(memory, pk, value)],
    })
  }

  /** Gives another lot's Part, which has no parameter, a template InvenTree has. */
  const useTemplateIn = async (lot: string, pk: string, value: string) => {
    const id = capture.batch.lots.find((item) => item.id === lot)!.part_subject_id!
    const { choice } = capture.batch.parts.find((part) => part.id === id)!
    const { spec } = choice as { spec: CapturePartSpecDto }
    await create(id, { ...spec, parameters: [await templateValue(spec.category, pk, value)] })
  }

  const scope = (lots: string[]) => ({
    expected_batch_revision: capture.batch.revision,
    selected_lot_ids: lots,
  })
  const review = (lots = [capture.a.id]) => fixture.http(`${path}/reviews`, scope(lots))
  const prepare = async (lots = [capture.a.id]) => {
    const reviewed = await review(lots)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const result = await fixture.http(`${path}/preparations`, scope(lots))
    assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    return result.value as ManualPreparationResultDto
  }
  const prepared = async (lots = [capture.a.id]) => {
    const result = await prepare(lots)
    assert(result.status === 'prepared', JSON.stringify(result))
    return result.preparation
  }
  const approve = approveOf(fixture)
  const applied = async (preview: ManualPreviewDto) => {
    const approved = await approve(preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const runId = approved.value.run_id as string
    const result = await applyInProcess(fixture, runId)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    return runId
  }
  /** What Review shows is wrong with one lot. */
  const reviewIssues = async (lot = capture.a.id) => {
    const { status, value } = await fixture.http(`${path}/manual`)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return (value as ManualWorkspaceDto).lots.find(({ lot_id: id }) => id === lot)!.issues
  }
  const tree = async (preview: ManualPreviewDto) => {
    const { status, value } = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.strictEqual(status, 200, JSON.stringify(value))
    return value as PreparationTreeDto
  }
  const issues = async (lots?: string[]) => {
    const result = await prepare(lots)
    return result.status === 'blocked'
      ? result.issues
      : assert.fail('expected a blocked preparation')
  }
  const sent = async (at: string) =>
    (await fake.records())
      .filter(({ method, path: to }) => method === 'POST' && to.split('?')[0] === at)
      .map(({ body }) => JSON.parse(body.toString('utf8')) as Record<string, unknown>)
  return {
    fixture,
    fake,
    capture,
    ids,
    edit,
    addLotIn,
    useTemplate,
    useTemplateIn,
    review,
    prepare,
    prepared,
    approve,
    applied,
    issues,
    reviewIssues,
    tree,
    sent,
  }
}
