import { assert, describe, test } from 'vitest'
import { validate, type ManualPreviewDto } from '@invimport/contracts'
import { id } from '#test/support/effects-run-plan.ts'
import { BOOK, datasheetPlan, LARGE_BOOK, PAGES } from '#test/support/manufacturer-datasheets.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  changesPlan,
  manufacturerPartAddition,
  suppliedBy,
} from '#test/support/existing-part-changes.ts'
import { partAttachmentsPreview, supportedEffectsPreview } from '#/review/effects-preview.ts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'

const names = {
  evidence: (evidenceId: string) => (evidenceId === BOOK.evidenceId ? 'timers.pdf' : undefined),
  pages: (versionId: string) => (versionId === PAGES.versionId ? 'pages 140–142' : undefined),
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

  test('a new Part’s two files are named and in order, on the Part and its manufacturer part', () => {
    const { nodes } = treeFor(datasheetPlan('new').plan)
    const files = nodes.filter(({ kind }) => kind === 'attachment')
    const on = (kind: string) =>
      nodes.find((node) => node.kind === kind && node.state === 'new')!.key
    const labels = [
      'Datasheet · timers.pdf · pages 140–142',
      'Datasheet (full document) · timers.pdf',
    ]
    assert.deepEqual(
      files.map((node) => [node.label, node.parent_key]),
      ['part', 'manufacturer_part'].flatMap((kind) => labels.map((name) => [name, on(kind)])),
    )
  })

  test('a manufacturer part’s datasheet is under it, whether it is new or already there', () => {
    for (const on of ['added', 'held'] as const) {
      const { plan, nodes } = treeFor(datasheetPlan(on).plan)
      const parent = nodes.find(({ kind }) => kind === 'manufacturer_part')!
      const files = nodes.filter(({ kind }) => kind === 'attachment')
      assert.deepEqual(
        files.map((node) => [node.label, node.state, node.parent_key]),
        [
          ['Datasheet · timers.pdf · pages 140–142', 'new', parent.key],
          ['Datasheet (full document) · timers.pdf', 'new', parent.key],
        ],
      )
      assert.strictEqual(parent.parent_key, `part:pk:${plan.operations[0]!.part}`)
      if (on === 'held') {
        assert.deepInclude(parent, { label: 'Manufacturer part #88', state: 'update' })
        assert.deepEqual(parent.changes, [
          { field: 'Datasheet', before: null, after: 'timers.pdf · pages 140–142' },
          { field: 'Datasheet (full document)', before: null, after: 'timers.pdf' },
        ])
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
    const added = nodes.filter(({ key }) => key.startsWith('existing_part:'))
    assert.lengthOf(added, 20)
    assert.include(
      added.map(({ label }) => label),
      'MPN-1 · Company 800',
    )
    assert.isTrue(accountsForPlan(plan, nodes))
  })
})
