import { randomUUID } from 'node:crypto'
import { assert, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type {
  CapturePartSpecDto,
  ManualPreparationResultDto,
  ManualPreviewDto,
  ManualWorkspaceDto,
  PreparationTreeDto,
} from '@invimport/contracts'
import { applyInProcess } from './in-process-apply.ts'
import { manualFixture } from './manual.ts'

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
) {
  const fixture = await manualFixture({ media: true, [version]: true, designated })
  testCleanup(t).after(() => fixture.dispose())
  const { fake } = fixture
  await fake.seedMatch({ categories: [{ pk: COMPONENTS, name: 'Components' }] })
  const capture = await fixture.seedCapture()
  const path = `/batches/${capture.batch.id}`
  /** Reads an existing record into the batch, as choosing one in Review does. */
  const existing = async (model: 'category' | 'parameter_template', pk: string) => {
    const observed = await fixture.http(`${path}/observations`, { model, pk })
    assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
    const { id: observation_id, target_context_id } = observed.value
    return { observation_id, target_context_id, model, pk }
  }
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

  /** Gives A's Part a template InvenTree has in place of the drafted one, with the same value. */
  const useTemplate = async (pk: string) => {
    const template = await existing('parameter_template', pk)
    const draft_id = randomUUID()
    const value = { category: reference('memory', 'category'), template }
    await edit({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id, kind: 'category_parameter', value }],
    })
    const category_mapping = { draft_id, kind: 'category_parameter' }
    const [parameter] = graded.parameters
    await create(capture.partId, {
      ...graded,
      parameters: [{ ...parameter, template, category_mapping }],
    })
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
  const approve = (preview: ManualPreviewDto) =>
    fixture.http(
      `/preparations/${preview.id}/approvals`,
      {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      },
      randomUUID(),
    )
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
