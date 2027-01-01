import { describe, expect, it } from 'vitest'
import type { PreparationNodeDto } from '@invimport/contracts'
import {
  byType,
  categoryTree,
  flatten,
  issueFilter,
  issuesToSettle,
  leftOutLots,
  locationTree,
  nodeLines,
  onRecord,
  readyLotIds,
  summary,
  withTicks,
} from './model'

const node = (value: Partial<PreparationNodeDto> & Pick<PreparationNodeDto, 'key' | 'kind'>) =>
  ({
    label: value.key,
    state: 'new',
    parent_key: null,
    location_key: null,
    lot_id: null,
    part_subject_id: null,
    detail: null,
    ...value,
  }) as PreparationNodeDto

const lot = (n: number) => `00000000-0000-4000-8000-00000000010${n}`

const subject = '00000000-0000-4000-8000-000000000010'

const nodes: PreparationNodeDto[] = [
  node({ key: 'category:81', kind: 'category', label: 'Resistors', state: 'exists' }),
  node({ key: 'company:12', kind: 'company', label: 'Yageo', state: 'exists' }),
  node({ key: 'location:43', kind: 'location', label: 'Bin 43', state: 'exists' }),
  node({ key: 'location:new:x', kind: 'location', label: 'Shelf B' }),
  node({ key: 'part:pk:29', kind: 'part', label: 'Existing', state: 'exists' }),
  node({
    key: `part:${subject}`,
    kind: 'part',
    label: 'New resistor',
    parent_key: 'category:81',
    part_subject_id: subject,
  }),
  node({
    key: 'parameter:1',
    kind: 'parameter',
    parent_key: `part:${subject}`,
    part_subject_id: subject,
  }),
  node({
    key: 'supplier_part:1',
    kind: 'supplier_part',
    parent_key: `part:${subject}`,
    part_subject_id: subject,
  }),
  node({
    key: `stock:${lot(1)}`,
    kind: 'stock_item',
    label: 'Lot 1 · 10',
    parent_key: `part:${subject}`,
    location_key: 'location:43',
    lot_id: lot(1),
  }),
  node({
    key: `stock:${lot(2)}`,
    kind: 'stock_item',
    label: 'Lot 2 · 5',
    parent_key: 'part:pk:29',
    location_key: 'location:new:x',
    lot_id: lot(2),
  }),
  node({
    key: `stock:${lot(3)}`,
    kind: 'stock_item',
    label: 'Lot 3 · 1',
    parent_key: 'part:pk:29',
    lot_id: lot(3),
  }),
  node({
    key: 'attachment:a',
    kind: 'attachment',
    label: 'Bag photo',
    parent_key: `stock:${lot(1)}`,
    lot_id: lot(1),
  }),
]

const countBy = (list: PreparationNodeDto[]) =>
  list.reduce<Record<string, number>>((counts, item) => {
    const key = `${item.kind}:${item.state}`
    counts[key] = (counts[key] ?? 0) + 1
    return counts
  }, {})

describe('preparation views', () => {
  it('the tree and By type count the same records in each state', () => {
    const typed = byType(nodes)
    const fromTypes = countBy(typed.flatMap((section) => section.nodes))
    const inCategoryTree = flatten(categoryTree(nodes))
    expect(countBy(nodes)).toEqual(fromTypes)
    // The category view leaves out companies and locations, which it names on their rows.
    for (const [key, count] of Object.entries(countBy(inCategoryTree))) {
      expect(fromTypes[key]).toBe(count)
    }
    expect(inCategoryTree).toHaveLength(
      nodes.filter((item) => item.kind !== 'company' && item.kind !== 'location').length,
    )
    const inLocationTree = flatten(locationTree(nodes)).filter((item) => item.kind !== 'location')
    expect(inLocationTree.map((item) => item.key).sort()).toEqual(
      nodes
        .filter((item) => item.kind === 'stock_item' || item.lot_id)
        .map((item) => item.key)
        .sort(),
    )
  })

  it('says an update once: its values where the row names the field, one line a change', () => {
    const update = (label: string, changes: PreparationNodeDto['changes']) =>
      nodeLines(node({ key: 'x', kind: 'part', label, state: 'update', changes }))

    expect(update('Tolerance', [{ field: 'Tolerance', before: '5%', after: '1%' }])).toEqual([
      '5% → 1%',
    ])
    expect(update('Power', [{ field: 'Power', before: null, after: '0.1 W' }])).toEqual([
      'none → 0.1 W',
    ])
    // What is added isn't in place of anything: the Part may have others.
    expect(
      update('RES-0144', [
        { field: 'Image', before: null, after: 'Tube label' },
        { field: 'Power', before: null, after: '0.1 W' },
        { field: 'Tolerance', before: '5%', after: '1%' },
        { field: 'Grade', before: 'Military', after: null },
      ]),
    ).toEqual([
      'Adds Image: Tube label\nAdds Power: 0.1 W\nTolerance: 5% → 1%\nGrade: Military → none',
    ])
  })

  it('names the existing Part By type rows belong to', () => {
    const existing = node({ key: 'part:pk:29', kind: 'part', label: 'RES-0144', state: 'exists' })
    const created = node({ key: 'part:new', kind: 'part', label: 'New resistor' })

    const under = (value: Partial<PreparationNodeDto>) =>
      onRecord(node({ key: 'x', kind: 'supplier_part', parent_key: existing.key, ...value }), [
        existing,
        created,
      ])

    expect(under({})).toBe('on RES-0144')
    expect(under({ kind: 'parameter', state: 'update' })).toBe('on RES-0144')
    expect(under({ parent_key: created.key })).toBeNull()
    expect(under({ state: 'exists' })).toBeNull()
    expect(under({ kind: 'stock_item' })).toBeNull()
  })

  it('names the record each file goes on, new or not', () => {
    const records = [
      node({ key: 'part', kind: 'part', label: 'NH5550D' }),
      node({ key: 'maker', kind: 'manufacturer_part', label: 'NH5550D · TI' }),
      node({
        key: 'held',
        kind: 'manufacturer_part',
        label: 'Manufacturer part #88',
        state: 'update',
      }),
      node({ key: 'stock', kind: 'stock_item', label: 'Lot A · 5' }),
    ]
    const on = records.map(({ key }) =>
      onRecord(node({ key: 'x', kind: 'attachment', parent_key: key }), records),
    )
    expect(on).toEqual([
      'on Part NH5550D',
      'on manufacturer part NH5550D · TI',
      'on manufacturer part #88',
      'on stock item Lot A · 5',
    ])
    expect(onRecord(node({ key: 'x', kind: 'attachment' }), records)).toBeNull()
  })

  it('groups By type in the operator’s order and totals new and updated records', () => {
    expect(byType(nodes).map((section) => [section.title, section.nodes.length])).toEqual([
      ['Stock items', 3],
      ['Parts', 2],
      ['Categories', 1],
      ['Companies', 1],
      ['Supplier parts', 1],
      ['Parameters', 1],
      ['Images and attachments', 1],
      ['Locations', 2],
    ])
    expect(summary(nodes)).toEqual({ new: 8, update: 0 })
  })

  it('lists a purchase order and its lines, which a lot takes with it', () => {
    const line = (n: number) =>
      node({ key: `order_line:${n}`, kind: 'order_line', parent_key: 'order:1', lot_id: lot(n) })

    const order = node({ key: 'order:1', kind: 'purchase_order', state: 'exists' })
    const all = [order, line(1), line(2), ...nodes]
    expect(byType(all).map((section) => section.title)).toEqual([
      'Purchase order',
      'Order lines',
      ...byType(nodes).map((section) => section.title),
    ])
    const last = categoryTree(all).at(-1)!
    expect(last.node.key).toBe('order:1')
    expect(last.children).toHaveLength(2)
    expect(locationTree(all)).toHaveLength(locationTree(nodes).length)
    const left = withTicks(all, [lot(1), lot(2)], [lot(1)])
    expect(left.slice(0, 3).map(({ state }) => state)).toEqual(['exists', 'new', 'not_ticked'])
  })

  it('nests the category view under categories and the location view under locations', () => {
    const tree = categoryTree(nodes)
    expect(tree.map((item) => item.node.key)).toEqual(['category:81', 'part:pk:29'])
    expect(tree[0].children[0].children.map((item) => item.node.kind)).toEqual([
      'parameter',
      'supplier_part',
      'stock_item',
    ])
    expect(tree[0].children[0].children[2].node.label).toBe('Lot 1 · 10 · Bin 43')
    expect(tree[1].children.map((item) => item.node.label)).toEqual([
      'Lot 2 · 5 · Shelf B',
      'Lot 3 · 1 · No location',
    ])
    const byPlace = locationTree(nodes)
    expect(byPlace.map((item) => item.node.label)).toEqual(['Bin 43', 'Shelf B', 'No location'])
    const lost = locationTree([
      ...nodes.filter((item) => item.kind !== 'location' || item.key !== 'location:new:x'),
    ])
    expect(lost.at(-1)?.children.map((item) => item.node.key)).toEqual([
      `stock:${lot(2)}`,
      `stock:${lot(3)}`,
    ])
    expect(byPlace[0].children[0].children.map((item) => item.node.label)).toEqual(['Bag photo'])
  })
})

describe('lots for Ready to add', () => {
  const workspace = {
    lots: [
      { lot_id: lot(1), reviewed: true, issues: [] },
      { lot_id: lot(2), reviewed: false, issues: [] },
      {
        lot_id: lot(3),
        reviewed: true,
        issues: [{ code: 'quantity_required', message: 'Set it', lot_id: lot(3), run_id: null }],
      },
      {
        lot_id: lot(4),
        reviewed: true,
        issues: [
          {
            code: 'original_contribution_already_approved',
            message: 'Done',
            lot_id: lot(4),
            run_id: null,
          },
        ],
      },
      {
        lot_id: lot(5),
        reviewed: true,
        issues: [
          {
            code: 'warning_unresolved',
            message: 'Check the warning',
            lot_id: lot(5),
            run_id: null,
          },
        ],
      },
      {
        lot_id: lot(6),
        reviewed: true,
        issues: [
          {
            code: 'source_history_unsettled',
            message: 'An earlier run blocks it',
            lot_id: lot(6),
            run_id: null,
          },
        ],
      },
    ],
  }

  it('leaves an excluded lot out with its reason, linked to the Excluded filter', () => {
    const excluded = {
      lots: [
        {
          lot_id: lot(7),
          reviewed: false,
          issues: [
            {
              code: 'lot_excluded',
              message: 'Excluded: Bent leads. Include it again to add it.',
              lot_id: lot(7),
              run_id: null,
            },
          ],
        },
      ],
    } as never
    expect(leftOutLots(excluded)).toEqual([
      {
        lotId: lot(7),
        reason: 'Excluded: Bent leads. Include it again to add it.',
        filter: 'excluded',
      },
    ])
  })

  it('offers reviewed lots without problems, and names why others are left out', () => {
    expect(readyLotIds(workspace)).toEqual([lot(1)])
    expect(leftOutLots(workspace)).toEqual([
      { lotId: lot(2), reason: 'Not reviewed', filter: 'needs_review' },
      { lotId: lot(3), reason: 'Set it', filter: 'blocking' },
      { lotId: lot(5), reason: 'Check the warning', filter: 'warnings' },
      { lotId: lot(6), reason: 'An earlier run blocks it', filter: 'all' },
    ])
  })

  it('lists every issue to settle, but not a lot that is excluded, changed or already added', () => {
    const found = (code: string, id = lot(1)) => ({ code, message: code, lot_id: id, run_id: null })

    const lots = [
      {
        issues: [
          found('field_unanswered'),
          found('value_unconfirmed'),
          found('changed_after_review'),
        ],
      },
      { issues: [found('lot_excluded'), found('quantity_required')] },
      { issues: [found('original_contribution_already_approved'), found('quantity_required')] },
      { issues: [found('changed_after_review')] },
      { issues: [] },
    ]
    expect(issuesToSettle({ lots } as never).map(({ code }) => code)).toEqual([
      'field_unanswered',
      'value_unconfirmed',
    ])
  })
})

it('opens a lot an agent’s question or problem holds under Blocking', () => {
  expect(issueFilter('question_unanswered')).toBe('blocking')
  expect(issueFilter('agent_problem_open')).toBe('blocking')
})

it('opens a lot under Blocking for a draft problem Review lists, and under All for one it can’t', () => {
  expect(issueFilter('catalogue_draft_refused')).toBe('blocking')
  expect(issueFilter('catalogue_draft_unplanned')).toBe('blocking')
  // Preparation finds this one, so Review has no problem to list.
  expect(issueFilter('catalogue_record_exists')).toBe('all')
})
