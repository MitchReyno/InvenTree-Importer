import { assert, describe, test } from 'vitest'
import { validate, type ManualPreviewDto } from '@invimport/contracts'
import { id } from '#test/support/effects-run-plan.ts'
import { datasheetPlan, LARGE_BOOK, PAGES } from '#test/support/manufacturer-datasheets.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  changesPlan,
  manufacturerPartAddition,
  suppliedBy,
} from '#test/support/existing-part-changes.ts'
import { partAttachmentsPreview, supportedEffectsPreview } from '#/review/effects-preview.ts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'

const names = {
  template: (pk: string) => (pk === '201' ? 'Resistance' : undefined),
  record: (model: string, pk: string) =>
    model === 'company' && pk === '72' ? 'DigiKey' : undefined,
}

const treeOf = (...input: Parameters<typeof changesPlan>) => treeFor(changesPlan(...input).plan)

function treeFor(plan: EffectsPlan) {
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
    part_attachments: partAttachmentsPreview(plan, []),
  } as unknown as ManualPreviewDto
  const nodes = preparationTree(plan, preview, () => undefined, [], names)!
  return { plan, nodes }
}

describe('existing-part-tree', () => {
  test('shows each change under its Part, and what the Part gains', () => {
    const { plan, nodes } = treeOf()
    const parent = `part:pk:${plan.operations[0]!.part}`
    assert.deepEqual(
      nodes
        .filter(({ key }) => key.startsWith('existing_part:'))
        .map((node) => [node.kind, node.label, node.state, node.parent_key, node.changes]),
      [
        [
          'parameter',
          'Resistance: 4.7 kΩ',
          'update',
          parent,
          [{ field: 'Resistance', before: '10 kΩ', after: '4.7 kΩ' }],
        ],
        ['manufacturer_part', 'MPN-1 · Acme', 'new', parent, undefined],
        ['supplier_part', 'SKU-1 · DigiKey', 'new', parent, undefined],
      ],
    )
    const part = nodes.find(({ key }) => key === parent)!
    assert.strictEqual(part.state, 'update')
    assert.deepEqual(part.changes, [
      { field: 'Manufacturer part', before: null, after: 'MPN-1 · Acme' },
      { field: 'Supplier part', before: null, after: 'SKU-1 · DigiKey' },
    ])
    assert.isTrue(accountsForPlan(plan, nodes))
    assert.isFalse(accountsForPlan(plan, nodes.slice(0, -4)), 'approval waits for every write')
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: true,
    })
  })

  test('pages sent without their whole document say where it stays, on both records', () => {
    const details = (...input: Parameters<typeof datasheetPlan>) =>
      treeFor(datasheetPlan(...input).plan)
        .nodes.filter(({ kind }) => kind === 'attachment')
        .map(({ detail }) => detail)
    const kept =
      'The whole document isn’t sent: InvenTree takes files up to 10 MiB, so it stays only in this app.'
    assert.deepEqual(details('new', PAGES, null, LARGE_BOOK), [kept, kept])
    assert.deepEqual(details('held', PAGES, null, LARGE_BOOK), [kept])
    assert.deepEqual(details('new'), [null, null, null, null])
  })

  test('a manufacturer part’s datasheet is under it, whether it is new or already there', () => {
    for (const on of ['added', 'held'] as const) {
      const { plan, nodes } = treeFor(datasheetPlan(on).plan)
      const parent = nodes.find(({ kind }) => kind === 'manufacturer_part')!
      const files = nodes.filter(({ kind }) => kind === 'attachment')
      assert.deepEqual(
        files.map((node) => [node.label, node.state, node.parent_key]),
        [
          ['Datasheet · Datasheet PDF', 'new', parent.key],
          ['Datasheet (full document) · Datasheet PDF', 'new', parent.key],
        ],
      )
      assert.strictEqual(parent.parent_key, `part:pk:${plan.operations[0]!.part}`)
      if (on === 'held') {
        assert.deepInclude(parent, { label: 'Manufacturer part #88', state: 'update' })
        assert.lengthOf(parent.changes!, 2)
      }
      assert.isTrue(accountsForPlan(plan, nodes), on)
      assert.isFalse(
        accountsForPlan(
          plan,
          nodes.filter((node) => node !== files[1]),
        ),
      )
      validate('PreparationTree', {
        preparation_id: id(50),
        plan_version: plan.version,
        nodes,
        complete: true,
      })
    }
  })

  test('ten lots with their own companies on one Part still fit the tree', () => {
    const changes = Array.from({ length: 10 }, (_, index) => {
      const maker = manufacturerPartAddition({ company: { pk: String(800 + index) } })
      return [maker, suppliedBy(maker, { supplier: String(900 + index) })]
    }).flat()
    const { plan, nodes } = treeOf(changes)
    const part = nodes.find(({ kind }) => kind === 'part')!
    assert.lengthOf(part.changes!, 20)
    assert.include(
      part.changes!.map(({ after }) => after),
      'MPN-1 · Company 800',
    )
    assert.isTrue(accountsForPlan(plan, nodes))
  })
})
