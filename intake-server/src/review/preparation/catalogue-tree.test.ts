import { assert, describe, test } from 'vitest'
import { validate, type ManualPreviewDto } from '@invimport/contracts'
import { cataloguePlan, DRAFTS, type CatalogueRecords } from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { supportedEffectsPreview } from '#/review/effects-preview.ts'
import { catalogueTree, newRecordKey } from './catalogue-tree.ts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const names = {
  observation: (observationId: string) => (observationId === id(72) ? 'DigiKey' : undefined),
  record: (_model: string, pk: string) => (pk === '81' ? 'Components' : undefined),
  draft: (draftId: string) => (draftId === DRAFTS.acme.draftId ? 'Acme' : undefined),
}

function treeOf(records: CatalogueRecords = {}) {
  const { plan } = cataloguePlan(records)
  const { nodes, named, templateId } = catalogueTree(plan, names)
  return { plan, named, templateId, nodes: nodes() }
}
const keyOf = (name: keyof typeof DRAFTS) => newRecordKey(DRAFTS[name].kind, DRAFTS[name].draftId)

describe('catalogue-tree', () => {
  test('new records are nested where InvenTree will hold them', () => {
    const { nodes } = treeOf()
    assert.deepEqual(
      nodes.map((node) => [node.kind, node.label, node.state, node.parent_key, node.detail]),
      [
        ['category', 'Components', 'exists', null, null],
        ['category', 'Memory', 'new', 'category:81', null],
        ['category', 'Memory', 'exists', null, null],
        ['category', 'EPROM', 'new', keyOf('memory'), null],
        ['parameter_template', 'Pull-up', 'new', null, 'Units: ohm'],
        ['category', 'EPROM', 'exists', null, null],
        ['category_parameter', 'Pull-up in EPROM', 'new', keyOf('eprom'), null],
        ['parameter_template', 'Grade', 'new', null, 'Choices: Commercial, Military'],
        ['category', 'EPROM', 'exists', null, null],
        ['category_parameter', 'Grade in EPROM', 'new', keyOf('eprom'), null],
        ['category', 'EPROM', 'exists', null, null],
        ['category_parameter', 'Template 11 in EPROM', 'new', keyOf('eprom'), null],
        ['company', 'Acme', 'new', null, null],
      ],
    )
  })

  test('a record an earlier run made is shown as existing, by its PK', () => {
    const { nodes, named, templateId, plan } = treeOf({ priors: { eprom: PRIOR, grade: PRIOR } })
    assert.deepInclude(nodes[0], { key: 'category:610', label: 'EPROM', state: 'exists' })
    const [part] = plan.parts
    assert.deepEqual(named('category', part!.spec.category), {
      key: 'category:610',
      label: 'EPROM',
    })
    assert.strictEqual(templateId(part!.spec.parameters[1]!.template), PRIOR.pk)
  })

  test('a Part an earlier run made still names the drafts its plan leaves out', () => {
    const { named, templateId, plan } = treeOf({ partPrior: PRIOR })
    const { manufacturer, parameters, supplier } = plan.parts[0]!.spec
    assert.deepEqual(named('manufacturer', manufacturer!.company), {
      key: `company:draft:${DRAFTS.acme.draftId}`,
      label: 'Acme',
    })
    assert.strictEqual(templateId(parameters[0]!.template), DRAFTS.resistance.draftId)
    assert.strictEqual(named('parameter_template', parameters[0]!.template).label, 'Template')
    assert.deepEqual(named('manufacturer', supplier!.company), {
      key: 'company:72',
      label: 'DigiKey',
    })
    assert.strictEqual(named('category', { observation_id: id(5), pk: '9' }).label, 'Category 9')
  })

  test('a preparation’s tree shows every create of its plan', () => {
    for (const records of [{}, { priors: { eprom: PRIOR } }, { partPrior: PRIOR }]) {
      const { plan, keys } = cataloguePlan(records)
      const lot = {
        lot_id: keys.stock,
        lot_label: 'Lot A',
        part_label: 'New Part',
        quantity: '2.5',
        location_label: 'No location',
        location_id: null,
        ...('partPrior' in records
          ? { part_id: PRIOR.pk }
          : { part_id: null, part_operation_key: keys.createPart }),
      }
      const preview = {
        effects: [lot],
        supported_effects: supportedEffectsPreview(plan),
      } as unknown as ManualPreviewDto
      const nodes = preparationTree(plan, preview, names.observation, [], names)
      assert.isTrue(accountsForPlan(plan, nodes))
      const keysShown = nodes!.map(({ key }) => key)
      assert.lengthOf(new Set(keysShown), keysShown.length, 'each record is shown once')
      for (const { parent_key: parent } of nodes!) {
        assert.isTrue(parent === null || keysShown.includes(parent), String(parent))
      }
      validate('PreparationTree', {
        preparation_id: id(50),
        plan_version: plan.version,
        nodes,
        complete: true,
      })
    }
  })

  test('a plan before `/5` has no drafts to show', () => {
    const { plan } = newRecordsPlan({ version: 4 })
    assert.isEmpty(catalogueTree(plan, names).nodes())
  })
})
