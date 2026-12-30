import { assert, describe, test } from 'vitest'
import {
  EXISTING_PART,
  REUSED_PART,
  everyEffectPlan,
  supportedState,
} from '#test/support/effects-run-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  ORDER_DRAFT,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
import type { TargetRecord } from './deleted-records.ts'
import type { SupportedState } from './effects-state.service.ts'
import { orderStepKey } from './purchase-order-plan.ts'
import {
  createdRecord,
  deletedNeed,
  dependencyMet,
  neverMade,
  neverSent,
  recordUsable,
  resumable,
  rulingStep,
  withDeletedTargets,
  withUnconfirmedDependencies,
  withUnmadeNeeds,
  writtenTo,
  type RuledOutBy,
} from './state-rules.ts'

describe('state-rules', () => {
  const { plan, keys } = everyEffectPlan()
  const PART: TargetRecord = { model: 'Part', pk: '900' }
  const ITEM: TargetRecord = { model: 'StockItem', pk: '7101' }
  const existing: TargetRecord = { model: 'Part', pk: EXISTING_PART }
  const reused: TargetRecord = { model: 'Part', pk: REUSED_PART }

  /** Every effect of the plan, unsent but for the fields `sent` gives by operation key. */
  function run(sent: Record<string, Partial<SupportedState>> = {}): SupportedState[] {
    return [
      ...plan.effects,
      ...plan.operations.map(({ operationKey }) => ({ operationKey, kind: 'create_stock' })),
    ].map(({ operationKey, kind }) => supportedState({ operationKey, kind, ...sent[operationKey] }))
  }

  const madePart: Partial<SupportedState> = { certainty: 'confirmed', remotePks: [PART.pk] }
  const madeItem: Partial<SupportedState> = { certainty: 'confirmed', remotePks: [ITEM.pk] }

  function stateOf(states: readonly SupportedState[], key: string) {
    return states.find((state) => state.operationKey === key)!
  }

  function deleted(...records: TargetRecord[]) {
    return {
      has: (target: TargetRecord | null) =>
        records.some((record) => record.model === target?.model && record.pk === target.pk),
    }
  }

  /** The keys of the effects marked as written to a deleted record. */
  function marked(states: SupportedState[], ...records: TargetRecord[]) {
    return withDeletedTargets(plan, states, deleted(...records))
      .filter((state) => state.targetDeleted)
      .map((state) => state.operationKey)
      .sort()
  }

  const MAKER: TargetRecord = { model: 'ManufacturerPart', pk: '9102' }
  const DRAWER: TargetRecord = { model: 'StockLocation', pk: '12001' }
  const SELLER: TargetRecord = { model: 'Company', pk: '9103' }

  test('a create later effects need made its one record, and no other effect made one', () => {
    const records = {
      create_part: PART,
      create_stock: ITEM,
      manufacturer: MAKER,
      create_location: DRAWER,
      create_company: SELLER,
    }
    for (const [kind, record] of Object.entries(records)) {
      assert.deepEqual(createdRecord({ kind, remotePks: [record.pk] }), record)
    }
    for (const remotePks of [[], ['900', '901']]) {
      assert.strictEqual(createdRecord({ kind: 'create_part', remotePks }), null)
      assert.strictEqual(createdRecord({ kind: 'create_stock', remotePks }), null)
    }
    for (const kind of new Set(plan.effects.map((effect) => effect.kind))) {
      if (!Object.hasOwn(records, kind)) {
        assert.strictEqual(createdRecord({ kind, remotePks: ['900'] }), null, kind)
      }
    }
  })

  test('each effect is written to the Part or stock item its plan entry names', () => {
    const states = run({ [keys.createPart]: madePart, [keys.createdStock]: madeItem })
    const targets: Record<keyof typeof keys, TargetRecord | null> = {
      createPart: null,
      createLocation: null,
      createCompany: null,
      parameter: PART,
      manufacturer: PART,
      supplier: PART,
      createdAttachment: PART,
      reusedAttachment: reused,
      createdImage: PART,
      existingImage: existing,
      datasheetFill: existing,
      parameterFill: existing,
      createdStock: PART,
      reusedStock: reused,
      existingStock: existing,
      // Its own item read settles a link whose item is gone.
      link: null,
      stockAttachment: ITEM,
    }
    for (const [name, target] of Object.entries(targets)) {
      const state = stateOf(states, keys[name as keyof typeof keys])
      assert.deepEqual(writtenTo(plan, state, states), target, name)
    }
  })

  test('an effect on a record not yet created is written to none', () => {
    const waiting = [
      keys.parameter,
      keys.manufacturer,
      keys.supplier,
      keys.createdAttachment,
      keys.createdImage,
      keys.createdStock,
      keys.stockAttachment,
    ]
    // A create answered with two rows is left unknown, and the run sends nothing after it.
    const ambiguous: Partial<SupportedState> = { certainty: 'unknown', remotePks: ['900', '901'] }
    for (const states of [run(), run({ [keys.createPart]: ambiguous })]) {
      for (const key of waiting) {
        const state = stateOf(states, key)
        assert.strictEqual(writtenTo(plan, state, states), null, state.kind)
      }
    }
  })

  test('a deleted new Part stops every unsent effect written to it, and nothing else', () => {
    const states = run({ [keys.createPart]: madePart })
    assert.deepEqual(
      marked(states, PART),
      [
        keys.parameter,
        keys.manufacturer,
        keys.supplier,
        keys.createdAttachment,
        keys.createdImage,
        keys.createdStock,
      ].sort(),
    )
  })

  test('a deleted reused or existing Part stops the effects naming it', () => {
    assert.deepEqual(marked(run(), reused), [keys.reusedAttachment, keys.reusedStock].sort())
    assert.deepEqual(
      marked(run(), existing),
      [keys.existingImage, keys.datasheetFill, keys.parameterFill, keys.existingStock].sort(),
    )
  })

  test('a deleted stock item stops its attachment, and a Part with its PK does not', () => {
    const states = run({ [keys.createdStock]: madeItem })
    assert.deepEqual(marked(states, ITEM), [keys.stockAttachment])
    assert.deepEqual(marked(states, { model: 'Part', pk: ITEM.pk }), [])
  })

  test('a deleted manufacturer Part stops the supplier Part that names it', () => {
    const made = { [keys.createPart]: madePart }
    for (const certainty of ['confirmed', 'none'] as const) {
      const settled = certainty === 'none' ? { conflict: 'own_record_missing' as const } : {}
      const manufacturer = { certainty, remotePks: [MAKER.pk], ...settled }
      const states = run({ ...made, [keys.manufacturer]: manufacturer })
      assert.deepEqual(marked(states, MAKER), [keys.supplier])
    }
    assert.deepEqual(marked(run(made), MAKER), [])
  })

  test('a deleted location stops the stock lines placed in it', () => {
    const drawer: Partial<SupportedState> = { certainty: 'confirmed', remotePks: [DRAWER.pk] }
    const made = { [keys.createLocation]: drawer }
    assert.deepEqual(marked(run(made), DRAWER), [keys.createdStock])
    assert.deepEqual(marked(run(), DRAWER), [])
    const placed = {
      ...plan,
      operations: plan.operations.map((line) =>
        line.operationKey === keys.existingStock ? { ...line, location: '43' } : line,
      ),
    }
    const barred = withDeletedTargets(placed, run(), deleted({ model: 'StockLocation', pk: '43' }))
    assert.deepEqual(
      barred.filter((state) => state.targetDeleted).map((state) => state.operationKey),
      [keys.existingStock],
    )
  })

  test('an earlier plan’s stock line names the new location that lost its parent', () => {
    const states = withDeletedTargets(plan, run(), deleted({ model: 'StockLocation', pk: '12' }))
    const needs = states.map((state) => deletedNeed(plan, states, state)?.operationKey)
    assert.deepEqual([...new Set(needs)], [undefined, keys.createLocation])
  })

  test('nothing is marked while no record is proven deleted', () => {
    const states = run({ [keys.createPart]: madePart, [keys.createdStock]: madeItem })
    assert.deepEqual(withDeletedTargets(plan, states, deleted()), states)
  })

  test('an effect already sent, or settled by a conflict, keeps its own result', () => {
    const states = run({
      [keys.datasheetFill]: { certainty: 'unknown', remotePks: ['13001'] },
      [keys.existingImage]: { certainty: 'confirmed', remotePks: [EXISTING_PART] },
      [keys.parameterFill]: { conflict: 'parameter_present' },
    })
    assert.deepEqual(marked(states, existing), [keys.existingStock])
  })

  test('only a confirmed effect written to a deleted record says its parent went', () => {
    const states = run({
      [keys.createPart]: madePart,
      [keys.parameter]: { certainty: 'confirmed', remotePks: ['5001'] },
      [keys.manufacturer]: { certainty: 'unknown', remotePks: ['5002'] },
      [keys.datasheetFill]: { certainty: 'confirmed', remotePks: ['13001'] },
    })
    const parentless = withDeletedTargets(plan, states, deleted(PART))
      .filter((state) => state.parentDeleted)
      .map((state) => state.operationKey)
    assert.deepEqual(parentless, [keys.parameter])
  })

  test('only an unsent effect with nothing against it may be resumed', () => {
    assert.ok(resumable(supportedState()))
    for (const fields of [
      { certainty: 'unknown' },
      { certainty: 'confirmed' },
      { conflict: 'image_present' },
      { dependencyUnconfirmed: true },
      { targetDeleted: true },
    ] as const) {
      assert.ok(!resumable(supportedState(fields)), JSON.stringify(fields))
    }
  })

  const UNATTRIBUTED = [
    ['no create', undefined],
    ['an unsent create', supportedState()],
    ['an unknown create', supportedState({ certainty: 'unknown', remotePks: ['900'] })],
    ['two records', supportedState({ certainty: 'unknown', remotePks: ['900', '901'] })],
  ] as const

  const UNUSABLE = [
    { verification: 'missing_or_changed' },
    { verification: 'unavailable' },
    { recordDeleted: true },
  ] as const

  test('a created record is usable once confirmed as one record that no check found wrong', () => {
    assert.ok(recordUsable(supportedState(madePart)))
    assert.ok(recordUsable(supportedState({ ...madePart, verification: 'matches' })))
    for (const [name, create] of UNATTRIBUTED) {
      assert.ok(!recordUsable(create), name)
    }
    for (const fields of UNUSABLE) {
      assert.ok(!recordUsable(supportedState({ ...madePart, ...fields })), JSON.stringify(fields))
    }
  })

  test('a link and tags need their records attributed; a note and a stock attachment need it usable too', () => {
    for (const [name, dependency] of UNATTRIBUTED) {
      assert.ok(!dependencyMet('link_stock_barcode', dependency), name)
      assert.ok(!dependencyMet('stock_tags', dependency), name)
      assert.ok(!dependencyMet('stock_attachment', dependency), name)
      assert.ok(!dependencyMet('stock_note', dependency), name)
    }
    for (const fields of UNUSABLE) {
      const line = supportedState({ ...madeItem, ...fields })
      assert.ok(dependencyMet('link_stock_barcode', line), JSON.stringify(fields))
      assert.ok(dependencyMet('stock_tags', line), JSON.stringify(fields))
      assert.ok(!dependencyMet('stock_attachment', line), JSON.stringify(fields))
      assert.ok(!dependencyMet('stock_note', line), JSON.stringify(fields))
    }
  })

  test('a stock attachment waits while its line’s item is deleted, though the link does not', () => {
    const states = run({
      [keys.createdStock]: { ...madeItem, recordDeleted: true },
      [keys.link]: madeItem,
    })
    const waiting = withUnconfirmedDependencies(plan, states)
    assert.ok(stateOf(waiting, keys.stockAttachment).dependencyUnconfirmed)
    assert.ok(!stateOf(waiting, keys.link).dependencyUnconfirmed)
  })

  test('tags wait for their line’s link, and are written to the item the line made', () => {
    const fifth = newRecordsPlan({ version: 5, makes: 'stock', stockTags: ['NOS'] })
    const line = supportedState({
      operationKey: fifth.keys.newStock,
      kind: 'create_stock',
      ...madeItem,
    })
    const link = supportedState({ operationKey: fifth.keys.newLink, kind: 'link_stock_barcode' })
    const tags = supportedState({ operationKey: fifth.keys.newTags, kind: 'stock_tags' })
    const waits = (linked: SupportedState) =>
      stateOf(withUnconfirmedDependencies(fifth.plan, [line, linked, tags]), tags.operationKey)
        .dependencyUnconfirmed
    assert.ok(waits(link))
    assert.ok(!waits({ ...link, ...madeItem }))
    assert.deepEqual(writtenTo(fifth.plan, tags, [line, link, tags]), ITEM)
    assert.strictEqual(writtenTo(fifth.plan, tags, [link, tags]), null)
    const gone = withDeletedTargets(fifth.plan, [line, link, tags], deleted(ITEM))
    assert.ok(stateOf(gone, tags.operationKey).targetDeleted)
  })

  test('only a step that certainly made nothing and never will may be made by a later run', () => {
    const sent = { createIntentId: 'sent' }
    for (const state of [
      { ...sent, rejected: true },
      { ...sent, conflict: 'create_not_made' },
      { conflict: 'part_missing' },
      { conflict: 'earlier_stock_found' },
      { ruledOutBy: 'not_made' },
      { targetDeleted: true },
      { ...sent, kind: 'create_stock', conflict: 'order_settings_changed' },
      { ...sent, kind: 'create_stock', conflict: 'order_line_differs' },
      { ...sent, kind: 'create_stock', conflict: 'order_status_changed' },
      { ...sent, kind: 'create_stock', conflict: 'order_differs' },
      { ...sent, kind: 'create_stock', conflict: 'part_virtual' },
      { ...sent, kind: 'create_order', conflict: 'order_differs' },
      { ...sent, kind: 'create_order', conflict: 'order_not_unique' },
    ] as const) {
      assert.isTrue(neverMade(supportedState(state)), JSON.stringify(state))
    }
    for (const state of [
      {},
      { dependencyUnconfirmed: true },
      sent,
      { ...sent, certainty: 'unknown' },
      { ...sent, certainty: 'confirmed', recordDeleted: true },
      { ...sent, conflict: 'record_kept_as_found' },
      { ...sent, conflict: 'part_missing' },
      { ...sent, conflict: 'own_record_missing' },
      { ...sent, kind: 'create_stock', conflict: 'order_line_received' },
      { ...sent, kind: 'create_stock', conflict: 'attribution_key_taken' },
      { ...sent, kind: 'create_order_line', conflict: 'order_line_differs' },
      { ...sent, kind: 'issue_order', conflict: 'order_differs' },
    ] as const) {
      assert.isFalse(neverMade(supportedState(state)), JSON.stringify(state))
    }
  })

  describe('a create that settled without a usable record', () => {
    const NOT_MADE: readonly Partial<SupportedState>[] = [
      { rejected: true },
      { conflict: 'create_not_made' },
    ]
    const KEPT: Partial<SupportedState> = { conflict: 'record_kept_as_found', remotePks: ['900'] }

    /** The keys of the steps `sent` rules out, by why. */
    function ruledOut(sent: Record<string, Partial<SupportedState>>, cause: RuledOutBy) {
      return withUnmadeNeeds(plan, run(sent))
        .filter((state) => state.ruledOutBy === cause)
        .map((state) => state.operationKey)
    }
    const NEEDS_PART = [
      keys.parameter,
      keys.manufacturer,
      keys.supplier,
      keys.createdAttachment,
      keys.createdImage,
      keys.createdStock,
      keys.link,
      keys.stockAttachment,
    ]

    test('rules out all that needs it, on a plan with no catalogue and to its last step', () => {
      for (const settled of NOT_MADE) {
        assert.sameMembers(ruledOut({ [keys.createPart]: settled }, 'not_made'), NEEDS_PART)
        assert.sameMembers(ruledOut({ [keys.createdStock]: settled }, 'not_made'), [
          keys.link,
          keys.stockAttachment,
        ])
        assert.sameMembers(ruledOut({ [keys.createLocation]: settled }, 'not_made'), [
          keys.createdStock,
          keys.link,
          keys.stockAttachment,
        ])
      }
      assert.sameMembers(ruledOut({ [keys.createPart]: KEPT }, 'kept_as_found'), NEEDS_PART)
    })

    test('is named to each step it ruled out, and to no other', () => {
      const sent = {
        [keys.createPart]: { conflict: 'record_kept_as_found' as const, remotePks: ['900'] },
        [keys.createLocation]: { rejected: true },
      }
      const states = withUnmadeNeeds(plan, run(sent))
      const ruling = (key: string) => rulingStep(plan, states, stateOf(states, key))?.operationKey

      assert.strictEqual(ruling(keys.parameter), keys.createPart)
      // The line needs both, and a record never made comes first.
      assert.strictEqual(ruling(keys.createdStock), keys.createLocation)
      assert.isUndefined(ruling(keys.createLocation))
      assert.isUndefined(ruling(keys.existingStock))
    })

    test('a stock line that stopped before its create rules out its own steps', () => {
      const taken = { [keys.createdStock]: { conflict: 'attribution_key_taken' as const } }

      assert.sameMembers(ruledOut(taken, 'not_made'), [keys.link, keys.stockAttachment])
    })

    test('a link stopped by another barcode made no record to miss, so its photo stays held', () => {
      const stopped = { [keys.link]: { conflict: 'attribution_conflict' as const } }

      assert.isEmpty(ruledOut(stopped, 'not_made'))
    })

    test('leaves what was already sent, and what doesn’t need it', () => {
      const states = withUnmadeNeeds(
        plan,
        run({
          [keys.createPart]: { rejected: true },
          [keys.parameter]: { certainty: 'unknown' },
          [keys.supplier]: { conflict: 'part_missing' },
          [keys.manufacturer]: { rejected: true },
        }),
      )

      for (const key of [keys.parameter, keys.supplier, keys.manufacturer, keys.existingStock]) {
        assert.isNull(stateOf(states, key).ruledOutBy)
      }
    })

    test('one never made is the reason given where a kept one is too', () => {
      const sent = { [keys.createPart]: KEPT, [keys.createLocation]: { rejected: true } }

      assert.include(ruledOut(sent, 'not_made'), keys.createdStock)
      assert.notInclude(ruledOut(sent, 'kept_as_found'), keys.createdStock)
    })

    test('a deletion or a lost create rules nothing out here', () => {
      const others: readonly Partial<SupportedState>[] = [
        { conflict: 'own_record_missing', remotePks: ['900'] },
        { certainty: 'unknown' },
        madePart,
      ]
      for (const settled of others) {
        assert.isEmpty(ruledOut({ [keys.createPart]: settled }, 'not_made'))
      }
    })

    test('no such step, and no refused create, is ever offered again', () => {
      assert.isTrue(resumable(supportedState()))
      assert.isFalse(resumable(supportedState({ rejected: true })))
      for (const fields of [{ ruledOutBy: 'not_made' }, { targetDeleted: true }] as const) {
        assert.isTrue(neverSent(supportedState(fields)))
        assert.isFalse(resumable(supportedState(fields)))
      }
    })
  })

  describe('a purchase order', () => {
    const order = orderPlan(
      orderOf({
        lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)],
        finishes: true,
      }),
    ).plan
    const [first, second] = order.operations.map(({ operationKey }) => operationKey) as [
      string,
      string,
    ]
    const own = (kind: Parameters<typeof orderStepKey>[1], of: string = ORDER_DRAFT) =>
      orderStepKey(of, kind)
    const ORDER = own('create_order')
    const ISSUE = own('issue_order')
    const COMPLETE = own('complete_order')
    const [firstLine, secondLine] = [first, second].map((lot) => own('create_order_line', lot)) as [
      string,
      string,
    ]
    const made = (pk: string): Partial<SupportedState> => ({
      certainty: 'confirmed',
      remotePks: [pk],
    })
    const NOT_MADE: Partial<SupportedState> = { conflict: 'create_not_made' }

    const orderRun = (sent: Record<string, Partial<SupportedState>>) =>
      [
        ...order.effects,
        ...order.operations.map(({ operationKey }) => ({ operationKey, kind: 'create_stock' })),
      ].map(({ operationKey, kind }) =>
        supportedState({ operationKey, kind, ...sent[operationKey] }),
      )
    const onOrder = [ORDER, firstLine, secondLine, ISSUE, first, second, COMPLETE]
    const keysOf = (states: SupportedState[], marked: (state: SupportedState) => unknown) =>
      states
        .filter(marked)
        .flatMap(({ operationKey }) => (onOrder.includes(operationKey) ? [operationKey] : []))
    const unmade = (sent: Record<string, Partial<SupportedState>>) =>
      keysOf(withUnmadeNeeds(order, orderRun(sent)), ({ ruledOutBy }) => ruledOutBy)
    const waits = (sent: Record<string, Partial<SupportedState>>) =>
      keysOf(
        withUnconfirmedDependencies(order, orderRun(sent)),
        ({ dependencyUnconfirmed }) => dependencyUnconfirmed,
      )

    test('one never made rules out everything on it', () => {
      const all = onOrder.filter((key) => key !== ORDER)
      assert.sameMembers(unmade({ [ORDER]: { rejected: true } }), all)
      assert.sameMembers(unmade({ [ORDER]: NOT_MADE }), all)
    })

    test('a line never made rules out its own lot, and the order’s end', () => {
      assert.sameMembers(unmade({ [ORDER]: made('61'), [firstLine]: NOT_MADE }), [first, COMPLETE])
      const neither = { [firstLine]: NOT_MADE, [secondLine]: { rejected: true } }
      assert.sameMembers(unmade({ [ORDER]: made('61'), ...neither }), [
        ISSUE,
        first,
        second,
        COMPLETE,
      ])
    })

    test('one never issued receives nothing', () => {
      const left: Partial<SupportedState> = { conflict: 'order_left_as_is', remotePks: ['61'] }
      const sent = { [ORDER]: made('61'), [firstLine]: made('84'), [secondLine]: made('85') }
      assert.sameMembers(unmade({ ...sent, [ISSUE]: left }), [first, second, COMPLETE])
    })

    test('stock waits until every line has settled and the order is issued', () => {
      const part = Object.fromEntries(
        order.effects
          .filter(({ kind }) => ['create_part', 'manufacturer', 'supplier'].includes(kind))
          .map(({ operationKey }, index) => [operationKey, made(String(900 + index))]),
      )
      const ordered = { ...part, [ORDER]: made('61'), [secondLine]: made('85') }
      assert.sameMembers(waits({ ...part, [ORDER]: { certainty: 'unknown' } }), [
        firstLine,
        secondLine,
        ISSUE,
        first,
        second,
        COMPLETE,
      ])
      assert.sameMembers(waits(ordered), [ISSUE, first, second, COMPLETE])
      const lines = { ...ordered, [firstLine]: made('84') }
      assert.sameMembers(waits(lines), [first, second, COMPLETE])
      const issued = { ...lines, [ISSUE]: made('61') }
      assert.sameMembers(waits(issued), [COMPLETE])
      assert.isEmpty(waits({ ...issued, [first]: made('7101'), [second]: made('7102') }))
    })

    test('a deleted order or line stops what needed it', () => {
      const sent = { [ORDER]: made('61'), [firstLine]: made('84'), [secondLine]: made('85') }
      const stopped = (record: TargetRecord) =>
        keysOf(
          withDeletedTargets(order, orderRun(sent), deleted(record)),
          ({ targetDeleted }) => targetDeleted,
        )
      assert.includeMembers(stopped({ model: 'PurchaseOrder', pk: '61' }), [ISSUE, first, second])
      const line = stopped({ model: 'PurchaseOrderLineItem', pk: '84' })
      assert.include(line, first)
      assert.notInclude(line, second)
    })
  })
})
