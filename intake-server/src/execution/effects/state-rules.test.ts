import { assert, describe, test } from 'vitest'
import {
  EXISTING_PART,
  REUSED_PART,
  everyEffectPlan,
  supportedState,
} from '#test/support/effects-run-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import type { TargetRecord } from './deleted-records.ts'
import type { SupportedState } from './effects-state.service.ts'
import {
  createdRecord,
  dependencyMet,
  recordUsable,
  resumable,
  withDeletedTargets,
  withUnconfirmedDependencies,
  writtenTo,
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

  test('a Part or stock create made its one record, and no other effect made one', () => {
    assert.deepEqual(createdRecord({ kind: 'create_part', remotePks: ['900'] }), PART)
    assert.deepEqual(createdRecord({ kind: 'create_stock', remotePks: ['7101'] }), ITEM)
    for (const remotePks of [[], ['900', '901']]) {
      assert.strictEqual(createdRecord({ kind: 'create_part', remotePks }), null)
      assert.strictEqual(createdRecord({ kind: 'create_stock', remotePks }), null)
    }
    for (const kind of new Set(plan.effects.map((effect) => effect.kind))) {
      if (kind !== 'create_part') {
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

  test('a link and tags need their records attributed; a stock attachment needs it usable too', () => {
    for (const [name, dependency] of UNATTRIBUTED) {
      assert.ok(!dependencyMet('link_stock_barcode', dependency), name)
      assert.ok(!dependencyMet('stock_tags', dependency), name)
      assert.ok(!dependencyMet('stock_attachment', dependency), name)
    }
    for (const fields of UNUSABLE) {
      const line = supportedState({ ...madeItem, ...fields })
      assert.ok(dependencyMet('link_stock_barcode', line), JSON.stringify(fields))
      assert.ok(dependencyMet('stock_tags', line), JSON.stringify(fields))
      assert.ok(!dependencyMet('stock_attachment', line), JSON.stringify(fields))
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
})
