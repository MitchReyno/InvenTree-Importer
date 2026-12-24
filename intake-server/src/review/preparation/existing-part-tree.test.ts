import { assert, describe, test } from 'vitest'
import { validate, type ManualPreviewDto } from '@invimport/contracts'
import { id } from '#test/support/effects-run-plan.ts'
import {
  changesPlan,
  manufacturerPartAddition,
  suppliedBy,
} from '#test/support/existing-part-changes.ts'
import { supportedEffectsPreview } from '#/review/effects-preview.ts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'

const names = {
  template: (pk: string) => (pk === '201' ? 'Resistance' : undefined),
  record: (model: string, pk: string) =>
    model === 'company' && pk === '72' ? 'DigiKey' : undefined,
}

function treeOf(...input: Parameters<typeof changesPlan>) {
  const { plan } = changesPlan(...input)
  const preview = {
    effects: [
      {
        lot_id: id(103),
        lot_label: 'Lot A',
        part_label: '10k resistor',
        part_id: '144',
        quantity: '2.5',
        location_label: 'No location',
        location_id: null,
      },
    ],
    supported_effects: supportedEffectsPreview(plan),
  } as unknown as ManualPreviewDto
  const nodes = preparationTree(plan, preview, () => undefined, [], names)!
  return { plan, nodes }
}

describe('existing-part-tree', () => {
  test('shows each change once, under its Part', () => {
    const { plan, nodes } = treeOf()
    const parent = `part:pk:${plan.operations[0]!.part}`
    assert.deepEqual(
      nodes
        .filter(({ key }) => key.startsWith('existing_part:'))
        .map((node) => [node.kind, node.label, node.state, node.parent_key, node.changes]),
      [
        [
          'parameter',
          'Resistance',
          'update',
          parent,
          [{ field: 'Resistance', before: '10 kΩ', after: '4.7 kΩ' }],
        ],
        ['manufacturer_part', 'MPN-1 · Acme', 'new', parent, undefined],
        ['supplier_part', 'SKU-1 · DigiKey', 'new', parent, undefined],
      ],
    )
    const part = nodes.find(({ key }) => key === parent)!
    // InvenTree changes nothing on the Part itself for a new part of it.
    assert.strictEqual(part.state, 'exists')
    assert.isUndefined(part.changes)
    assert.isTrue(accountsForPlan(plan, nodes))
    assert.isFalse(accountsForPlan(plan, nodes.slice(0, -4)), 'approval waits for every write')
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: true,
    })
  })

  test('ten lots with their own companies on one Part still fit the tree', () => {
    const changes = Array.from({ length: 10 }, (_, index) => {
      const maker = manufacturerPartAddition({ company: { pk: String(800 + index) } })
      return [maker, suppliedBy(maker, { supplier: String(900 + index) })]
    }).flat()
    const { plan, nodes } = treeOf(changes)
    const added = nodes.filter(({ key }) => key.startsWith('existing_part:'))
    assert.lengthOf(added, 20)
    assert.include(
      added.map(({ label }) => label),
      'MPN-1 · Company 800',
    )
    assert.isTrue(accountsForPlan(plan, nodes))
  })
})
