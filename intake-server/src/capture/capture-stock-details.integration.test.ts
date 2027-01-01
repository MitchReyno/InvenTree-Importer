import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  effectiveLotStock,
  lotStockSelections,
  projectRecords,
  stockDefaults,
  validate,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type RestructureDto,
} from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService, lockCaptureForOperatorCommand } from '#/capture/capture.service.ts'
import { applyRestructure } from '#/capture/operator-commands.service.ts'
import { transaction } from '#/db/database.ts'
import { CaptureError } from '#/capture/model.ts'

useSystemClock()

describe('capture-stock-details', () => {
  type Repo = ReturnType<typeof captureService>

  async function checked(value: Promise<unknown>): Promise<CaptureSnapshotDto> {
    const result = await value
    validate('CaptureSnapshot', result)
    return result as CaptureSnapshotDto
  }

  async function setup() {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    const repo = captureService(db.pool, binding)
    let batch = await checked(repo.create(randomUUID(), { title: 'Stock details', note: '' }))
    for (const label of ['Tube A', 'Tube B']) {
      batch = await checked(
        repo.edit(batch.id, randomUUID(), {
          expected_revision: batch.revision,
          change: { kind: 'add_lot', label, note: '', part_subject_id: null },
        }),
      )
    }
    return { db, identity, binding, repo, batch, lots: batch.lots.map((lot) => lot.id) }
  }

  type Binding = Awaited<ReturnType<typeof setup>>['binding']

  /** Splits or merges lots as Review's restructure command does, in one transaction. */
  async function restructure(
    pool: Parameters<typeof transaction>[0],
    binding: Binding,
    batch: CaptureSnapshotDto,
    change: RestructureDto['change'],
  ) {
    return checked(
      transaction(pool, async (client) => {
        const scope = await lockCaptureForOperatorCommand(client, binding, batch.id, batch.revision)
        const input = { expected_revision: batch.revision, preview: false as const, change }
        await applyRestructure(client, scope, input)
        return scope.commit(input)
      }),
    )
  }

  async function operatorEdited(pool: { query: Function }, lotId: string) {
    const rows = await pool.query('SELECT operator_edited FROM capture_lot WHERE id=$1', [lotId])
    return rows.rows[0].operator_edited as boolean
  }

  type Selections = Record<string, unknown>

  /** The selections `stock` sends, as `read` holds them: what a client that read it saw. */
  function baseOf(stock: Selections, read: Selections) {
    const base: Selections = {}
    for (const field of Object.keys(read)) {
      if (stock[field] !== undefined || (field === 'tags' && stock.add_tags !== undefined)) {
        base[field] = read[field]
      }
    }
    return base
  }

  /** The change as a client that read `batch` sends it: each stock field with its value there. */
  function withBases(batch: CaptureSnapshotDto, change: CaptureEditDto['change']) {
    if (change.kind === 'lot' && change.stock && !('base' in change.stock)) {
      const stock = change.stock as Selections
      const read = lotStockSelections(batch.stock, change.id)
      return { ...change, stock: { ...stock, base: baseOf(stock, read) } }
    }
    if (change.kind === 'defaults' && change.stock && !('base' in change.stock)) {
      const stock = change.stock as Selections
      return { ...change, stock: { ...stock, base: baseOf(stock, stockDefaults(batch.stock)) } }
    }
    if (
      change.kind === 'batch_settings' &&
      change.stock_defaults &&
      !('base' in change.stock_defaults)
    ) {
      return {
        ...change,
        stock_defaults: {
          ...(change.stock_defaults as Selections),
          base: stockDefaults(batch.stock),
        },
      }
    }
    return change
  }

  function edit(repo: Repo, batch: CaptureSnapshotDto, change: unknown) {
    return checked(
      repo.edit(batch.id, randomUUID(), {
        expected_revision: batch.revision,
        change: withBases(batch, change as CaptureEditDto['change']) as CaptureEditDto['change'],
      }),
    )
  }

  async function changedFields(work: Promise<unknown>, fields: string[]) {
    await expect(work).rejects.toSatisfy(
      (value) =>
        ((error) =>
          error instanceof CaptureError &&
          error.code === 'stock_field_changed' &&
          error.statusCode === 409 &&
          JSON.stringify(error.fields) === JSON.stringify(fields))(value) === true,
    )
  }

  async function refusedWith(work: Promise<unknown>, code: string) {
    await expect(work).rejects.toSatisfy(
      (value) => ((error) => error instanceof CaptureError && error.code === code)(value) === true,
    )
  }

  async function stockSelections(pool: { query: Function }, batchId: string) {
    const rows = await pool.query(
      `SELECT subject_id, field, version::text AS version, value, actor_id
       FROM capture_selection
      WHERE batch_id=$1 AND field LIKE 'stock_%'
      ORDER BY version, field, subject_id`,
      [batchId],
    )
    return rows.rows as {
      subject_id: string | null
      field: string
      version: string
      value: unknown
      actor_id: string
    }[]
  }

  test('a lot’s batch and packaging are retained as operator selections and read back exactly', async () => {
    const { db, identity, repo, batch, lots } = await setup()
    try {
      const saved = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: {
          batch: { mode: 'set', value: '8231' },
          packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
        },
      })
      assert.deepEqual(saved.stock?.lots, [
        {
          lot_id: lots[0],
          batch: { mode: 'set', value: '8231' },
          packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
        },
      ])
      assert.deepEqual(await repo.read(saved.id), saved)
      const rows = await stockSelections(db.pool, saved.id)
      assert.deepEqual(
        rows.map((row) => [row.subject_id, row.field, row.actor_id]),
        [
          [lots[0], 'stock_batch', identity.actor],
          [lots[0], 'stock_packaging', identity.actor],
        ],
      )
      // A later edit naming only the condition keeps the batch and packaging as they were.
      const later = await edit(repo, saved, {
        kind: 'lot',
        id: lots[0],
        stock: { condition: { mode: 'set', value: 'unopened' } },
      })
      assert.deepEqual(later.stock?.lots[0].batch, { mode: 'set', value: '8231' })
      assert.strictEqual((await stockSelections(db.pool, saved.id)).length, 3)
      // A stock-only edit leaves the lot's other selections alone, but marks it edited, so the lead
      // can't move its observations away from the details set here.
      assert.deepEqual(later.lots[0], { ...saved.lots[0], revision: later.lots[0].revision })
      assert.strictEqual(await operatorEdited(db.pool, lots[0]), true)
      assert.strictEqual(await operatorEdited(db.pool, lots[1]), false)
    } finally {
      await db.dispose()
    }
  })

  test('a unit price with no currency and no default currency is refused, and nothing is retained', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      await refusedWith(
        edit(repo, batch, {
          kind: 'lot',
          id: lots[0],
          stock: { price: { mode: 'set', value: { amount: '0.35' } } },
        }),
        'price_currency_required',
      )
      const after = await checked(repo.read(batch.id))
      assert.strictEqual(after.revision, batch.revision)
      assert.deepEqual(await stockSelections(db.pool, batch.id), [])

      // With a default currency the same price is accepted, and the default can't then be cleared.
      const withDefault = await edit(repo, batch, {
        kind: 'defaults',
        stock: { currency: { mode: 'set', value: 'AUD' } },
      })
      const priced = await edit(repo, withDefault, {
        kind: 'lot',
        id: lots[0],
        stock: { price: { mode: 'set', value: { amount: '0.35' } } },
      })
      assert.deepEqual(effectiveLotStock(priced.stock, lots[0]).price, {
        amount: '0.35',
        currency: 'AUD',
      })
      await refusedWith(
        edit(repo, priced, { kind: 'defaults', stock: { currency: { mode: 'clear' } } }),
        'price_currency_required',
      )
      // InvenTree keeps six decimal places and would round a finer price.
      await refusedWith(
        edit(repo, priced, {
          kind: 'lot',
          id: lots[1],
          stock: { price: { mode: 'set', value: { amount: '0.1234567', currency: 'AUD' } } },
        }),
        'price_too_precise',
      )
      assert.strictEqual((await checked(repo.read(batch.id))).revision, priced.revision)
    } finally {
      await db.dispose()
    }
  })

  test('an NSN tag is stored normalised, and a 12-digit NSN is refused', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      const saved = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['NSN: 5961 00 123 4567', 'surplus', 'Surplus'] } },
      })
      assert.deepEqual(saved.stock?.lots[0].tags, {
        mode: 'set',
        value: ['nsn:5961-00-123-4567', 'surplus'],
      })
      await refusedWith(
        edit(repo, saved, {
          kind: 'lot',
          id: lots[1],
          stock: { tags: { mode: 'set', value: ['NSN 5961 00 123 456'] } },
        }),
        'nsn_invalid',
      )
      assert.strictEqual((await checked(repo.read(batch.id))).revision, saved.revision)
    } finally {
      await db.dispose()
    }
  })

  test('default and lot tags merge, a default cannot inherit, and packaging must fit', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      let saved = await edit(repo, batch, {
        kind: 'defaults',
        stock: { tags: { mode: 'set', value: ['NOS'] } },
      })
      saved = await edit(repo, saved, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['nos', 'surplus'] } },
      })
      assert.deepEqual(effectiveLotStock(saved.stock, lots[0]).tags, ['NOS', 'surplus'])
      assert.deepEqual(effectiveLotStock(saved.stock, lots[1]).tags, ['NOS'])

      // A default has nothing to inherit from, so the edit contract has no such mode for it.
      await expect(
        edit(repo, saved, { kind: 'defaults', stock: { batch: { mode: 'inherit' } } as never }),
      ).rejects.toThrow(/invalid_contract/)
      await refusedWith(
        edit(repo, saved, {
          kind: 'lot',
          id: lots[1],
          stock: { packaging: { mode: 'set', value: { kind: 'x'.repeat(42), seal: 'resealed' } } },
        }),
        'packaging_too_long',
      )
      // Batch settings save the same defaults; an unchanged default inserts nothing.
      const before = (await stockSelections(db.pool, batch.id)).length
      saved = await edit(repo, saved, {
        kind: 'batch_settings',
        title: saved.title,
        default_location: { mode: 'unset' },
        intent: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [],
        stock_defaults: {
          tags: { mode: 'set', value: ['NOS'] },
          batch: { mode: 'set', value: '7701' },
        },
      })
      const rows = await stockSelections(db.pool, batch.id)
      assert.strictEqual(rows.length, before + 1)
      assert.deepEqual(saved.stock?.defaults.batch, { mode: 'set', value: '7701' })
    } finally {
      await db.dispose()
    }
  })

  test('an edit made before a Confirm saved is refused for the changed field, and nothing is written', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      // Review's editor read empty tags; the operator typed `spares`, then confirmed NOS on the card.
      const confirmed = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: { add_tags: ['NOS'], base: { tags: { mode: 'inherit' } } },
      })
      const rows = (await stockSelections(db.pool, batch.id)).length
      const typed = {
        kind: 'lot',
        id: lots[0],
        stock: {
          tags: { mode: 'set', value: ['spares'] },
          batch: { mode: 'set', value: '8231' },
          base: { tags: { mode: 'inherit' }, batch: { mode: 'inherit' } },
        },
      }
      await changedFields(edit(repo, confirmed, typed), ['tags'])
      assert.strictEqual((await checked(repo.read(batch.id))).revision, confirmed.revision)
      assert.strictEqual((await stockSelections(db.pool, batch.id)).length, rows)

      // Keeping their own value resends it from the value now saved, and that is accepted.
      const kept = await edit(repo, confirmed, {
        ...typed,
        stock: {
          ...typed.stock,
          base: { tags: { mode: 'set', value: ['NOS'] }, batch: { mode: 'inherit' } },
        },
      })
      assert.deepEqual(kept.stock?.lots[0].tags, { mode: 'set', value: ['spares'] })
      assert.deepEqual(kept.stock?.lots[0].batch, { mode: 'set', value: '8231' })
    } finally {
      await db.dispose()
    }
  })

  test('a Confirm never brings back a tag removed after it was shown', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      const shown = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['a', 'b'] } },
      })
      const removed = await edit(repo, shown, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['a'] } },
      })
      const confirm = {
        kind: 'lot',
        id: lots[0],
        stock: { add_tags: ['NOS'], base: { tags: { mode: 'set', value: ['a', 'b'] } } },
      }
      await changedFields(edit(repo, removed, confirm), ['tags'])
      // A tag added since is kept, as the merge was for.
      const added = await edit(repo, removed, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['a', 'c'] } },
      })
      const merged = await edit(repo, added, {
        ...confirm,
        stock: { add_tags: ['NOS'], base: { tags: { mode: 'set', value: ['a'] } } },
      })
      assert.deepEqual(merged.stock?.lots[0].tags, { mode: 'set', value: ['a', 'c', 'NOS'] })
    } finally {
      await db.dispose()
    }
  })

  test('Batch settings refuse to undo a default saved since they were read, and unchanged ones write nothing', async () => {
    const { db, repo, batch } = await setup()
    try {
      const settings = (stock: object) => ({
        kind: 'batch_settings',
        title: batch.title,
        default_location: { mode: 'unset' },
        intent: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [],
        stock_defaults: stock,
      })
      const readFirst = stockDefaults(batch.stock)
      const other = await edit(repo, batch, {
        kind: 'defaults',
        stock: { currency: { mode: 'set', value: 'AUD' } },
      })
      // Read before AUD was saved, the panel still holds no currency and would clear it.
      await changedFields(
        edit(repo, other, settings({ batch: { mode: 'set', value: '7701' }, base: readFirst })),
        ['currency'],
      )
      const rows = (await stockSelections(db.pool, batch.id)).length
      const saved = await edit(
        repo,
        other,
        settings({
          batch: { mode: 'set', value: '7701' },
          currency: { mode: 'set', value: 'AUD' },
        }),
      )
      assert.strictEqual((await stockSelections(db.pool, batch.id)).length, rows + 1)
      const again = await edit(
        repo,
        saved,
        settings({
          batch: { mode: 'set', value: '7701' },
          currency: { mode: 'set', value: 'AUD' },
        }),
      )
      assert.strictEqual((await stockSelections(db.pool, batch.id)).length, rows + 1)
      // Every default Batch settings send needs its base.
      await refusedWith(
        edit(repo, again, settings({ base: { batch: { mode: 'set', value: '7701' } } })),
        'stock_base_missing',
      )
    } finally {
      await db.dispose()
    }
  })

  test('a price keeps its value without trailing zeros, and zero is a price', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      const saved = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: { price: { mode: 'set', value: { amount: '1.50', currency: 'AUD' } } },
      })
      assert.deepEqual(saved.stock?.lots[0].price, {
        mode: 'set',
        value: { amount: '1.5', currency: 'AUD' },
      })
      const free = await edit(repo, saved, {
        kind: 'lot',
        id: lots[1],
        stock: { price: { mode: 'set', value: { amount: '0.0', currency: 'AUD' } } },
      })
      assert.deepEqual(free.stock?.lots[1].price, {
        mode: 'set',
        value: { amount: '0', currency: 'AUD' },
      })
    } finally {
      await db.dispose()
    }
  })

  test('add_tags adds to the tags the lot holds when it applies, within 32', async () => {
    const { db, repo, batch, lots } = await setup()
    try {
      // Review read the record before the operator added `spares`; its Confirm still keeps it.
      let saved = await edit(repo, batch, {
        kind: 'lot',
        id: lots[0],
        stock: { tags: { mode: 'set', value: ['spares'] } },
      })
      saved = await edit(repo, saved, {
        kind: 'lot',
        id: lots[0],
        stock: { add_tags: ['NOS', 'nos'] },
      })
      assert.deepEqual(saved.stock?.lots[0].tags, { mode: 'set', value: ['spares', 'NOS'] })

      const full = Array.from({ length: 31 }, (_, index) => `t${index}`)
      saved = await edit(repo, saved, {
        kind: 'lot',
        id: lots[1],
        stock: { tags: { mode: 'set', value: full } },
      })
      await refusedWith(
        edit(repo, saved, { kind: 'lot', id: lots[1], stock: { add_tags: ['NOS', 'Surplus'] } }),
        'tags_too_many',
      )
      assert.strictEqual((await checked(repo.read(batch.id))).revision, saved.revision)
      // One more fits: the lot then holds exactly 32.
      saved = await edit(repo, saved, { kind: 'lot', id: lots[1], stock: { add_tags: ['NOS'] } })
      assert.strictEqual((saved.stock?.lots[1].tags as { value: string[] }).value.length, 32)
    } finally {
      await db.dispose()
    }
  })

  test('split children keep the lot’s stock details, and a merge keeps only what every lot agrees on', async () => {
    const { db, binding, repo, batch, lots } = await setup()
    try {
      let saved = await edit(repo, batch, {
        kind: 'defaults',
        stock: { currency: { mode: 'set', value: 'AUD' } },
      })
      const shared = {
        batch: { mode: 'set', value: '8231' },
        packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      } as const
      saved = await edit(repo, saved, {
        kind: 'lot',
        id: lots[0],
        stock: {
          ...shared,
          tags: { mode: 'set', value: ['NOS'] },
          notes: { mode: 'set', value: 'Two strips' },
          price: { mode: 'set', value: { amount: '0.35' } },
          approximate: { mode: 'set', value: true },
        },
      })
      saved = await edit(repo, saved, {
        kind: 'lot',
        id: lots[1],
        stock: { ...shared, tags: { mode: 'set', value: ['spares'] } },
      })
      const split = await restructure(db.pool, binding, saved, {
        kind: 'split_lot',
        lot_id: lots[0],
        children: [
          { label: 'A', quantity: '2' },
          { label: 'B', quantity: '3' },
        ],
      })
      const children = split.lots.filter((lot) => !lots.includes(lot.id)).map((lot) => lot.id)
      assert.strictEqual(children.length, 2)
      const own = (snapshot: CaptureSnapshotDto, lotId: string) => {
        const { lot_id: _id, ...rest } = snapshot.stock?.lots.find(
          (lot) => lot.lot_id === lotId,
        ) ?? {
          lot_id: lotId,
        }
        return rest
      }
      // Each child's count is typed in the split, so none of them is approximate.
      const { approximate: mark, ...kept } = own(split, lots[0]) as Record<string, unknown>
      assert.deepEqual(mark, { mode: 'set', value: true })
      for (const child of children) {
        assert.deepEqual(own(split, child), kept)
      }

      const merged = await restructure(db.pool, binding, split, {
        kind: 'merge_lots',
        lot_ids: [children[0], lots[1]],
        label: 'Merged',
        quantity: '7',
        part_subject_id: null,
        confirm_same_physical_contribution: true,
      })
      const mergedId = merged.lots.find((lot) => lot.label === 'Merged')!.id
      assert.deepEqual(own(merged, mergedId), {
        ...shared,
        tags: { mode: 'unknown' },
        notes: { mode: 'unknown' },
        price: { mode: 'unknown' },
      })

      // Only the retired lot and the other child hold a price; the child still needs the currency,
      // but once it is merged away the default currency can be cleared.
      await refusedWith(
        edit(repo, merged, { kind: 'defaults', stock: { currency: { mode: 'clear' } } }),
        'price_currency_required',
      )
      const last = await restructure(db.pool, binding, merged, {
        kind: 'merge_lots',
        lot_ids: [children[1], mergedId],
        label: 'All',
        quantity: '10',
        part_subject_id: null,
        confirm_same_physical_contribution: true,
      })
      await edit(repo, last, { kind: 'defaults', stock: { currency: { mode: 'clear' } } })
    } finally {
      await db.dispose()
    }
  })

  /** A small deterministic generator, so a failing sequence can be replayed from its seed. */
  function generator(seed: number) {
    let state = seed >>> 0
    return () => {
      state = (state + 0x6d2b79f5) >>> 0
      let value = Math.imul(state ^ (state >>> 15), 1 | state)
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value)
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
  }

  type Value = { mode: string; value?: unknown }
  type Fields = Record<string, Value>

  /** A value as text with its keys sorted, so a stored copy and a sent one compare equal. */
  function sortedText(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map(sortedText).join(',')}]`
    }
    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value).sort()
      return `{${keys.map((key) => `${key}:${sortedText((value as Selections)[key])}`).join(',')}}`
    }
    return JSON.stringify(value)
  }

  const same = (left: unknown, right: unknown) => sortedText(left) === sortedText(right)

  /** Thirty-one tags of a lot's own, so one more tag reaches the 32 it holds and two pass it. */
  const MANY = Array.from({ length: 31 }, (_, index) => `k${index}`)

  /**
   * Every tag the sequence writes, with how it is stored: written out here rather than derived, so
   * the test doesn't share the server's normalisation. Null is a refused NSN.
   */
  const STORED_TAG: Record<string, string | null> = {
    NOS: 'NOS',
    nos: 'nos',
    spares: 'spares',
    Surplus: 'Surplus',
    x1: 'x1',
    x2: 'x2',
    x3: 'x3',
    'NSN 5961-00-123-4567': 'nsn:5961-00-123-4567',
    'nsn:5961-00-123-4567': 'nsn:5961-00-123-4567',
    'NSN 12': null,
    ...Object.fromEntries(MANY.map((tag) => [tag, tag])),
  }
  /** Every amount the sequence writes, as stored; null is finer than six decimal places. */
  const STORED_AMOUNT: Record<string, string | null> = {
    '0.35': '0.35',
    '1.50': '1.5',
    '0': '0',
    '0.1234567': null,
  }
  /** Every packaging kind the sequence writes, with whether `<kind>, <seal>` fits 50 characters. */
  const LONG_KIND = 'y'.repeat(48)
  const PACKAGING_FITS: Record<string, boolean> = { Tube: true, [LONG_KIND]: false }

  const LOT_VALUES: Record<string, readonly Value[]> = {
    batch: [{ mode: 'set', value: '8231' }, { mode: 'set', value: '7701' }, { mode: 'clear' }],
    tags: [
      { mode: 'set', value: ['NOS', 'nos'] },
      { mode: 'set', value: ['NSN 5961-00-123-4567', 'spares'] },
      { mode: 'set', value: MANY },
      { mode: 'set', value: MANY },
      { mode: 'set', value: ['NSN 12'] },
      { mode: 'inherit' },
    ],
    packaging: [
      { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      { mode: 'set', value: { kind: LONG_KIND, seal: 'opened' } },
      { mode: 'unknown' },
    ],
    condition: [{ mode: 'set', value: 'damaged' }, { mode: 'unset' }],
    notes: [{ mode: 'set', value: 'Counted twice' }, { mode: 'clear' }],
    price: [
      { mode: 'set', value: { amount: '0.35' } },
      { mode: 'set', value: { amount: '1.50', currency: 'USD' } },
      { mode: 'set', value: { amount: '0' } },
      { mode: 'set', value: { amount: '0.1234567', currency: 'AUD' } },
      { mode: 'clear' },
    ],
    approximate: [{ mode: 'set', value: true }, { mode: 'clear' }],
  }
  const ADDED_TAGS: readonly string[][] = [
    ['NOS'],
    ['x1', 'x2'],
    ['x3', 'spares', 'nos'],
    ['NSN 12'],
  ]
  const DEFAULT_VALUES: Record<string, readonly Value[]> = {
    batch: [{ mode: 'set', value: '1999' }, { mode: 'unset' }],
    tags: [{ mode: 'set', value: ['Surplus'] }, { mode: 'clear' }],
    packaging: [{ mode: 'set', value: { kind: 'Tube' } }, { mode: 'unset' }],
    currency: [{ mode: 'set', value: 'AUD' }, { mode: 'clear' }],
  }
  const LOT_FIELDS = ['batch', 'tags', 'packaging', 'condition', 'notes', 'price', 'approximate']
  const DEFAULT_FIELDS = ['batch', 'tags', 'packaging', 'currency']
  const INHERIT = { mode: 'inherit' } as const
  const UNSET = { mode: 'unset' } as const

  function pick<T>(random: () => number, values: readonly T[]) {
    return values[Math.floor(random() * values.length)]
  }

  /** Tags as stored, case-insensitively unique, or null when one is refused. */
  function storedTags(tags: readonly string[]) {
    const out: string[] = []
    for (const tag of tags) {
      const stored = STORED_TAG[tag]
      if (stored === undefined) {
        throw new Error(`no stored form written for tag ${tag}`)
      }
      if (stored === null) {
        return null
      }
      if (!out.some((kept) => kept.toLowerCase() === stored.toLowerCase())) {
        out.push(stored)
      }
    }
    return out
  }

  /** The refusal a value meets, or its stored form. */
  function stored(field: string, value: Value): { refusal: string } | { value: Value } {
    if (value.mode !== 'set') {
      return { value }
    }
    if (field === 'tags') {
      const tags = storedTags(value.value as string[])
      return tags ? { value: { mode: 'set', value: tags } } : { refusal: 'nsn_invalid' }
    }
    if (field === 'packaging') {
      return PACKAGING_FITS[(value.value as { kind: string }).kind]
        ? { value }
        : { refusal: 'packaging_too_long' }
    }
    if (field === 'price') {
      const price = value.value as { amount: string; currency?: string }
      const amount = STORED_AMOUNT[price.amount]
      return amount === null
        ? { refusal: 'price_too_precise' }
        : { value: { mode: 'set', value: { ...price, amount } } }
    }
    return { value }
  }

  /**
   * Whether `add_tags` read as `read` may join tags that are now `now`: nothing changed, or tags
   * were only added; a removed tag or a clear would come back.
   */
  function onlyAdded(read: Value, now: Value) {
    if (same(read, now)) {
      return true
    }
    if (!(read.mode === 'inherit' || read.mode === 'set') || now.mode !== 'set') {
      return false
    }
    const held = (now.value as string[]).map((tag) => tag.toLowerCase())
    const seen = read.mode === 'set' ? (read.value as string[]) : []
    return seen.every((tag) => held.includes(tag.toLowerCase()))
  }

  /** The model the server must match: each lot's own selections and the batch defaults. */
  interface Model {
    defaults: Fields
    lots: Map<string, Fields>
    active: string[]
    retired: Set<string>
  }

  const ownOf = (model: Model, lotId: string, field: string): Value =>
    model.lots.get(lotId)?.[field] ?? INHERIT

  const defaultOf = (model: Model, field: string): Value => model.defaults[field] ?? UNSET

  /** The currency rule, worked out from the model: an active lot's price needs a currency. */
  function currencyMissing(model: Model) {
    const fallback = model.defaults.currency
    return model.active.some((lotId) => {
      const price = ownOf(model, lotId, 'price')
      return (
        price.mode === 'set' &&
        (price.value as { currency?: string }).currency === undefined &&
        fallback?.mode !== 'set'
      )
    })
  }

  /** The batch's stock details as the snapshot must show them. */
  function expectedDetails(model: Model) {
    const lots = [...model.lots.entries()]
      .filter(([, fields]) => Object.keys(fields).length)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([lotId, fields]) => ({ lot_id: lotId, ...fields }))
    return Object.keys(model.defaults).length || lots.length
      ? { defaults: model.defaults, lots }
      : undefined
  }

  type Refusal = { refusal: string; fields?: string[] }
  type Outcome = Refusal | { model: Model; written: number }

  /**
   * A lot write as the server must apply it: each field it changes must still hold the base it was
   * read with (`add_tags` may follow tags added since), and an unchanged field writes nothing.
   */
  function applyLotWrite(model: Model, lotId: string, stock: Selections): Outcome {
    const base = stock.base as Fields
    const next = structuredClone(model)
    const fields = { ...(next.lots.get(lotId) ?? {}) }
    const changed: string[] = []
    let written = 0
    for (const field of LOT_FIELDS) {
      const sent = stock[field] as Value | undefined
      const added = field === 'tags' ? (stock.add_tags as string[] | undefined) : undefined
      if (sent === undefined && added === undefined) {
        continue
      }
      const read = base[field]
      if (read === undefined) {
        return { refusal: 'stock_base_missing' }
      }
      const now = ownOf(model, lotId, field)
      const stale = sent === undefined ? !onlyAdded(read, now) : !same(read, now)
      let value = now
      if (sent !== undefined) {
        const result = stored(field, sent)
        if ('refusal' in result) {
          return result
        }
        value = result.value
      }
      if (added !== undefined) {
        const own = value.mode === 'set' ? (value.value as string[]) : []
        const tags = storedTags([...own, ...added])
        if (tags === null) {
          return { refusal: 'nsn_invalid' }
        }
        if (tags.length > 32) {
          return { refusal: 'tags_too_many' }
        }
        value = { mode: 'set', value: tags }
      }
      if (same(value, now)) {
        continue
      }
      if (stale) {
        changed.push(field)
        continue
      }
      fields[field] = value
      written += 1
    }
    if (changed.length) {
      return { refusal: 'stock_field_changed', fields: changed }
    }
    next.lots.set(lotId, fields)
    return currencyMissing(next) ? { refusal: 'price_currency_required' } : { model: next, written }
  }

  /** Defaults as the server must apply them; Batch settings send every one, an omitted one unset. */
  function applyDefaultsWrite(model: Model, stock: Selections, complete: boolean): Outcome {
    const base = stock.base as Fields
    const next = structuredClone(model)
    const changed: string[] = []
    let written = 0
    for (const field of DEFAULT_FIELDS) {
      const sent = (stock[field] as Value | undefined) ?? (complete ? UNSET : undefined)
      if (sent === undefined) {
        continue
      }
      const read = base[field]
      if (read === undefined) {
        return { refusal: 'stock_base_missing' }
      }
      const now = defaultOf(model, field)
      const result = stored(field, sent)
      if ('refusal' in result) {
        return result
      }
      if (same(result.value, now)) {
        continue
      }
      if (same(read, now)) {
        next.defaults[field] = result.value
        written += 1
      } else {
        changed.push(field)
      }
    }
    if (changed.length) {
      return { refusal: 'stock_field_changed', fields: changed }
    }
    return currencyMissing(next) ? { refusal: 'price_currency_required' } : { model: next, written }
  }

  /** The active lot holding the most tags of its own. */
  function fullest(model: Model) {
    const count = (lotId: string) => {
      const tags = ownOf(model, lotId, 'tags')
      return tags.mode === 'set' ? (tags.value as string[]).length : 0
    }
    return model.active.reduce((best, lotId) => (count(lotId) > count(best) ? lotId : best))
  }

  /** What a split's children or a merge's lot start with: agreed selections, else unknown. */
  function carried(model: Model, sources: readonly string[]) {
    const fields: Fields = {}
    for (const field of LOT_FIELDS) {
      // The new lots' counts are typed by the operator, so the approximate mark stays behind.
      if (field === 'approximate') {
        continue
      }
      const values = sources.map((lotId) => ownOf(model, lotId, field))
      const value: Value = values.every((item) => same(item, values[0]))
        ? values[0]
        : { mode: 'unknown' }
      if (value.mode !== 'inherit') {
        fields[field] = value
      }
    }
    return fields
  }

  /** The selections `sent` names, as `view` holds them for the lot: what its writer read. */
  function lotBase(view: Model, lotId: string, sent: Selections) {
    const base: Fields = {}
    for (const field of LOT_FIELDS) {
      if (sent[field] !== undefined || (field === 'tags' && sent.add_tags !== undefined)) {
        base[field] = ownOf(view, lotId, field)
      }
    }
    return base
  }

  function defaultsBase(view: Model, sent: Selections, complete: boolean) {
    const base: Fields = {}
    for (const field of DEFAULT_FIELDS) {
      if (complete || sent[field] !== undefined) {
        base[field] = defaultOf(view, field)
      }
    }
    return base
  }

  /** A Review read whose write is sent later: a Confirm, or the stock editor's draft. */
  interface Pending {
    kind: 'confirm' | 'editor'
    revision: string
    lotId: string
    stock: Selections
    quantity?: unknown
  }

  type Event =
    | { kind: 'lot' | 'editor'; stock: Fields; stale: boolean }
    | { kind: 'add'; tags: string[]; stale: boolean }
    | { kind: 'defaults'; stock: Fields; stale: boolean }
    | { kind: 'settings'; stock: Fields; sharedTags: string[]; stale: boolean }
    | { kind: 'note'; lot: boolean }
    | { kind: 'confirm'; all: boolean; later: boolean }
    | { kind: 'send'; reload: boolean }
    | { kind: 'split' | 'merge' | 'stale' }

  function lotStock(random: () => number) {
    const stock: Fields = {}
    for (const field of LOT_FIELDS) {
      if (random() < 0.3) {
        stock[field] = pick(random, LOT_VALUES[field])
      }
    }
    if (!Object.keys(stock).length) {
      stock.batch = LOT_VALUES.batch[0]
    }
    return stock
  }

  function defaultsStock(random: () => number, every: boolean) {
    const stock: Fields = {}
    for (const field of DEFAULT_FIELDS) {
      if (random() < (every ? 0.6 : 0.4)) {
        const value = pick(random, DEFAULT_VALUES[field])
        // Batch settings leave out an unset default rather than send it.
        if (!(every && value.mode === 'unset')) {
          stock[field] = value
        }
      }
    }
    return stock
  }

  function nextEvent(random: () => number): Event {
    const roll = random()
    // A write that kept its fields from an earlier read: the N1 case, sent at the current revision.
    const stale = random() < 0.35
    if (roll < 0.03) {
      return { kind: 'stale' }
    }
    if (roll < 0.16) {
      return { kind: 'lot', stock: lotStock(random), stale }
    }
    if (roll < 0.2) {
      // Tags alone, so a lot holds 31 and the next added tag meets the limit.
      return { kind: 'lot', stock: { tags: { mode: 'set', value: MANY } }, stale: false }
    }
    if (roll < 0.27) {
      return { kind: 'add', tags: pick(random, ADDED_TAGS), stale }
    }
    if (roll < 0.33) {
      return { kind: 'defaults', stock: defaultsStock(random, false), stale }
    }
    if (roll < 0.41) {
      const sharedTags = random() < 0.5 ? [] : ['Surplus']
      return { kind: 'settings', stock: defaultsStock(random, true), sharedTags, stale }
    }
    if (roll < 0.46) {
      return { kind: 'note', lot: random() < 0.6 }
    }
    if (roll < 0.6) {
      return { kind: 'confirm', all: random() < 0.5, later: random() < 0.5 }
    }
    if (roll < 0.7) {
      return { kind: 'editor', stock: lotStock(random), stale: false }
    }
    if (roll < 0.86) {
      return { kind: 'send', reload: random() < 0.6 }
    }
    return { kind: random() < 0.5 ? 'split' : 'merge' }
  }

  const pinned = (n: number) => `5e0c7a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

  /** Examine's current output for each active lot, as `/7`'s processing read shows it. */
  function examineRead(
    batch: CaptureSnapshotDto,
    active: readonly string[],
  ): ProcessingSnapshotDto {
    const source = { kind: 'note', note_id: pinned(900), text_sha256: 'a'.repeat(64) }
    const jobs = active.map((lotId, index) => {
      const said = { confidence: 'high', sources: [{ kind: 'note', note_id: pinned(900) }] }
      const base = {
        subject_id: lotId,
        summary: 'Examine read the label.',
        sources: [source],
      }
      const identity = {
        schema_version: 'examine-identity/2',
        ...base,
        relies_on: { fields: ['identity'], sources: [source] },
        markings: [{ observation_id: pinned(901), text: ['RES-0144', '8231'] }],
        candidates: [],
        nsn: { value: '5961-00-123-4567', ...said },
      }
      const facts = {
        schema_version: 'examine-facts/1',
        ...base,
        relies_on: { fields: ['quantity'], sources: [source] },
        date_code: { value: index % 2 ? '7701' : '8231', ...said },
        packaging: { value: { kind: 'Tube', seal: 'sealed' }, ...said },
        condition: { value: 'Factory sealed', ...said },
        nos_signals: { value: ['Faded label'], ...said },
      }
      validate('ExamineIdentityV2', identity)
      validate('ExamineFactsV1', facts)
      return {
        id: pinned(1000 + index),
        subject_id: lotId,
        stage: 'examine',
        state: 'ready',
        proposals: [identity, facts].map((value, n) => ({
          id: pinned(2000 + 2 * index + n),
          message_id: pinned(3000 + 2 * index + n),
          value,
          currentness: { state: 'current' },
        })),
        questions: [],
      }
    })
    return { batch_id: batch.id, jobs, pipeline: 'match' } as unknown as ProcessingSnapshotDto
  }

  /**
   * Checks, from the server's own reads, that every field an accepted write changed held the value
   * its writer read; `add_tags` may also follow tags added since.
   */
  function assertReadBeforeWrite(
    before: Fields,
    after: Fields,
    stock: Selections,
    fields: readonly string[],
  ) {
    const base = stock.base as Fields
    for (const field of fields) {
      if (same(before[field], after[field])) {
        continue
      }
      const merged =
        field === 'tags' && stock.tags === undefined && stock.add_tags !== undefined
          ? onlyAdded(base.tags, before.tags)
          : false
      assert.ok(
        same(before[field], base[field]) || merged,
        `${field} changed from ${sortedText(before[field])}, which its writer read as ${sortedText(base[field])}`,
      )
    }
  }

  /**
   * The class rule from rounds 1 and 2, enforced by the server: an accepted write changes only the
   * fields it sends, and only from the values its writer read. A write made from an earlier read is
   * refused, by revision or by field, and keeps nothing it didn't see.
   */
  test('seeded sequences of stock edits, Confirms, drafts, settings, notes, splits and merges never change a value their writer didn’t read', async () => {
    const seed = Number(process.env.STOCK_SEQUENCE_SEED ?? 20261211)
    const random = generator(seed)
    const { db, binding, repo, batch, lots } = await setup()
    const trace: unknown[] = []
    let current = batch
    let model: Model = { defaults: {}, lots: new Map(), active: [...lots], retired: new Set() }
    // Earlier states, for writes whose fields were read before later saves.
    const views: Model[] = [model]
    const pending: Pending[] = []
    const accepted = { afterOthers: 0, refusedByField: 0, fullTags: 0, tooMany: 0 }
    const steps = Number(process.env.STOCK_SEQUENCE_STEPS ?? runs('intake/capture-stock-details'))
    const executed = executedTuples('intake/capture-stock-details', 'stock')
    let reached = 0

    const viewFor = (stale: boolean) => (stale ? pick(random, views) : model)

    /** Sends a stock write, then checks the outcome, the rows written and what changed. */
    async function send(
      change: CaptureEditDto['change'],
      revision: string,
      expected: Outcome,
      check: (read: CaptureSnapshotDto) => void,
    ) {
      const outcome = 'refusal' in expected ? expected : 'ok'
      trace.push({ change, revision, expected: outcome })
      const rows = (await stockSelections(db.pool, current.id)).length
      const attempt = repo.edit(current.id, randomUUID(), { expected_revision: revision, change })
      if ('refusal' in expected) {
        await expect(attempt).rejects.toSatisfy(
          (value) =>
            ((error) =>
              error instanceof CaptureError &&
              error.code === expected.refusal &&
              same(error.fields, expected.fields))(value) === true,
        )
        if (expected.refusal === 'stock_field_changed') {
          accepted.refusedByField += 1
        }
        if (expected.refusal === 'tags_too_many') {
          accepted.tooMany += 1
        }
        return false
      }
      const before = current
      current = await checked(attempt)
      model = expected.model
      views.push(model)
      if (views.length > 8) {
        views.shift()
      }
      // An unchanged value writes nothing, so Batch settings sending every default costs no rows.
      assert.strictEqual(
        (await stockSelections(db.pool, current.id)).length,
        rows + expected.written,
      )
      check(before)
      return true
    }

    async function sendLot(write: Pending, revision: string) {
      const expected: Outcome =
        revision !== current.revision
          ? { refusal: 'revision_conflict' }
          : model.retired.has(write.lotId)
            ? { refusal: 'lot_retired' }
            : applyLotWrite(model, write.lotId, write.stock)
      const change = {
        kind: 'lot',
        id: write.lotId,
        ...(write.quantity ? { quantity: write.quantity } : {}),
        stock: write.stock,
      } as CaptureEditDto['change']
      const sent = await send(change, revision, expected, (before) => {
        const own = (snapshot: CaptureSnapshotDto) =>
          lotStockSelections(snapshot.stock, write.lotId)
        assertReadBeforeWrite(own(before), own(current), write.stock, LOT_FIELDS)
      })
      if (sent) {
        // A stock edit is an operator edit of the lot, so the lead keeps to suggestions for it.
        assert.strictEqual(await operatorEdited(db.pool, write.lotId), true)
        const tags = lotStockSelections(current.stock, write.lotId).tags
        if (tags.mode === 'set' && (tags.value as string[]).length === 32) {
          accepted.fullTags += 1
        }
      }
      return sent
    }

    try {
      for (let index = 0; index < steps; index += 1) {
        reached = index + 1
        const event = nextEvent(random)
        const lotId = pick(random, model.active)
        trace.push({ event, lotId })
        if (event.kind === 'stale') {
          const stale = { ...current, revision: (BigInt(current.revision) - 1n).toString() }
          await refusedWith(
            edit(repo, stale, { kind: 'note', subject_id: null, text: 'Too late' }),
            'revision_conflict',
          )
        } else if (event.kind === 'lot' || event.kind === 'add') {
          const sent: Selections = 'tags' in event ? { add_tags: event.tags } : { ...event.stock }
          // Half the added tags go to the lot holding most, so the 32-tag limit is reached.
          const target = 'tags' in event && random() < 0.5 ? fullest(model) : lotId
          const stock = { ...sent, base: lotBase(viewFor(event.stale), target, sent) }
          await sendLot(
            { kind: 'editor', revision: current.revision, lotId: target, stock },
            current.revision,
          )
        } else if (event.kind === 'editor') {
          // The draft sends only the fields the operator changed, each with the value it read.
          const stock = { ...event.stock, base: lotBase(model, lotId, event.stock) }
          pending.push({ kind: 'editor', revision: current.revision, lotId, stock })
        } else if (event.kind === 'defaults' || event.kind === 'settings') {
          const complete = event.kind === 'settings'
          const stock = {
            ...event.stock,
            base: defaultsBase(viewFor(event.stale), event.stock, complete),
          }
          const change: CaptureEditDto['change'] = complete
            ? {
                kind: 'batch_settings',
                title: current.title,
                default_location: { mode: 'unset' },
                intent: {
                  supplier: { absent: false, selection: { mode: 'unset' } },
                  order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
                  shared_tags: { manual: event.sharedTags, auto: false },
                },
                notes: { batch: null, order: null },
                drafts: [],
                stock_defaults: stock as never,
              }
            : { kind: 'defaults', stock: stock as never }
          await send(
            change,
            current.revision,
            applyDefaultsWrite(model, stock, complete),
            (before) =>
              assertReadBeforeWrite(
                stockDefaults(before.stock),
                stockDefaults(current.stock),
                stock,
                DEFAULT_FIELDS,
              ),
          )
        } else if (event.kind === 'note') {
          current = await edit(repo, current, {
            kind: 'note',
            subject_id: event.lot ? lotId : null,
            text: `Note ${index}`,
          })
        } else if (event.kind === 'confirm') {
          const records = projectRecords({
            settings: DEFAULT_DECISION_SETTINGS,
            capture: current,
            processing: examineRead(current, model.active),
            lotGroups: null,
          })
          validate('BatchRecords', records)
          const record = records.records.find((item) => item.key === `stock_item:${lotId}`)!
          const singles = (record.proposed_values ?? []).flatMap((value) =>
            value.confirm?.kind === 'lot' && 'stock' in value.confirm ? [value.confirm] : [],
          )
          const confirm = event.all ? record.confirm_all : pick(random, singles)
          if (confirm?.kind === 'lot' && 'stock' in confirm) {
            const write: Pending = {
              kind: 'confirm',
              revision: current.revision,
              lotId,
              stock: confirm.stock,
              quantity: confirm.quantity,
            }
            if (event.later) {
              pending.push(write)
            } else {
              await sendLot(write, write.revision)
            }
          }
        } else if (event.kind === 'send') {
          const write = pending.shift()
          // A stale Confirm is never resent, as Review re-reads the record. After "Load current
          // values, keep this draft" the editor shows each field changed since its read, and the
          // operator keeps their value (from the value now saved) or takes the saved one.
          const reload = event.reload && write?.kind === 'editor' && !model.retired.has(write.lotId)
          if (write && reload) {
            const stock: Selections = { ...write.stock }
            const base = { ...(stock.base as Fields) }
            for (const field of Object.keys(base)) {
              const now = ownOf(model, write.lotId, field)
              if (same(base[field], now)) {
                continue
              }
              if (random() < 0.5) {
                base[field] = now
              } else {
                delete stock[field]
                delete base[field]
              }
            }
            if (Object.keys(base).length) {
              const others = write.revision !== current.revision
              const sent = await sendLot({ ...write, stock: { ...stock, base } }, current.revision)
              if (sent && others) {
                accepted.afterOthers += 1
              }
            }
          } else if (write) {
            await sendLot(write, write.revision)
          }
        } else if (event.kind === 'split' && model.active.length < 4) {
          const before = current
          current = await restructure(db.pool, binding, current, {
            kind: 'split_lot',
            lot_id: lotId,
            children: [
              { label: `Split ${index} A`, quantity: '2' },
              { label: `Split ${index} B`, quantity: '3' },
            ],
          })
          const children = current.lots
            .filter((lot) => !before.lots.some((was) => was.id === lot.id))
            .map((lot) => lot.id)
          const next = structuredClone(model)
          for (const child of children) {
            next.lots.set(child, carried(model, [lotId]))
          }
          next.active = [...next.active.filter((id) => id !== lotId), ...children]
          next.retired.add(lotId)
          model = next
          views.push(model)
        } else if (event.kind === 'merge' && model.active.length >= 2) {
          const sources = [
            lotId,
            pick(
              random,
              model.active.filter((id) => id !== lotId),
            ),
          ]
          current = await restructure(db.pool, binding, current, {
            kind: 'merge_lots',
            lot_ids: sources,
            label: `Merged ${index}`,
            quantity: '5',
            part_subject_id: null,
            confirm_same_physical_contribution: true,
          })
          const mergedId = current.lots.find((lot) => lot.label === `Merged ${index}`)!.id
          const next = structuredClone(model)
          next.lots.set(mergedId, carried(model, sources))
          next.active = [...next.active.filter((id) => !sources.includes(id)), mergedId]
          for (const source of sources) {
            next.retired.add(source)
          }
          model = next
          views.push(model)
        }
        // A refused write changes nothing; an accepted one changes only what the model says.
        const read = await checked(repo.read(current.id))
        assert.strictEqual(read.revision, current.revision)
        assert.deepEqual(read.stock, expectedDetails(model))
        assert.strictEqual(currencyMissing(model), false)
      }
      process.stdout.write(`stock sequence seed ${seed}: ${JSON.stringify(accepted)}\n`)
      // The sequence must reach the cases it is for, not only stale refusals.
      if (
        fullCorpus() &&
        process.env.STOCK_SEQUENCE_SEED === undefined &&
        process.env.STOCK_SEQUENCE_STEPS === undefined
      ) {
        // Each case is reached more than once, so one lucky step doesn't stand for it.
        assert.ok(accepted.afterOthers > 1, 'no draft was accepted after other writes')
        assert.ok(accepted.refusedByField > 1, 'no write was refused by a changed field')
        assert.ok(accepted.fullTags > 1, 'no lot reached 32 tags')
        assert.ok(accepted.tooMany > 1, 'no write was refused past 32 tags')
      }
    } catch (error) {
      console.error(`stock sequence seed ${seed}: ${JSON.stringify(trace)}`)
      throw error
    } finally {
      executed.add(seed, reached).report()
      await db.dispose()
    }
  })
})
