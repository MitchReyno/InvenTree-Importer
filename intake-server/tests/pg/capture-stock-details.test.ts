import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  effectiveLotStock,
  normaliseStockTags,
  packagingFits,
  priceFits,
  stockCurrencyRefusal,
  validate,
  type CaptureEditDto,
  type CaptureLotStockDto,
  type CaptureSnapshotDto,
  type CaptureStockDefaultsDto,
  type CaptureStockDetailsDto,
} from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '../support/database.ts'
import { captureRepository } from '#/capture/repository.ts'
import { CaptureError } from '#/capture/model.ts'

type Repo = ReturnType<typeof captureRepository>

async function checked(value: Promise<unknown>): Promise<CaptureSnapshotDto> {
  const result = await value
  validate('CaptureSnapshot', result)
  return result as CaptureSnapshotDto
}

async function setup() {
  const db = await isolatedDatabase()
  const identity = await seedAuthority(db.pool)
  const repo = captureRepository(db.pool, {
    actorId: identity.actor,
    targetId: identity.target,
    targetContextId: identity.context,
  })
  let batch = await checked(repo.create(randomUUID(), { title: 'Stock details', note: '' }))
  for (const label of ['Tube A', 'Tube B']) {
    batch = await checked(
      repo.edit(batch.id, randomUUID(), {
        expected_revision: batch.revision,
        change: { kind: 'add_lot', label, note: '', part_subject_id: null },
      }),
    )
  }
  return { db, identity, repo, batch, lots: batch.lots.map((lot) => lot.id) }
}

function edit(repo: Repo, batch: CaptureSnapshotDto, change: CaptureEditDto['change']) {
  return checked(repo.edit(batch.id, randomUUID(), { expected_revision: batch.revision, change }))
}

async function refusedWith(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (error) => error instanceof CaptureError && error.code === code)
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
    assert.equal((await stockSelections(db.pool, saved.id)).length, 3)
    // A stock-only edit leaves the lot's other selections alone.
    assert.deepEqual(later.lots[0], { ...saved.lots[0], revision: later.lots[0].revision })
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
    assert.equal(after.revision, batch.revision)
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
    assert.equal((await checked(repo.read(batch.id))).revision, priced.revision)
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
    assert.equal((await checked(repo.read(batch.id))).revision, saved.revision)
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
    await assert.rejects(
      edit(repo, saved, { kind: 'defaults', stock: { batch: { mode: 'inherit' } } as never }),
      /invalid_contract/,
    )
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
    assert.equal(rows.length, before + 1)
    assert.deepEqual(saved.stock?.defaults.batch, { mode: 'set', value: '7701' })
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

type Step =
  | { kind: 'lot'; lot: number; stock: CaptureLotStockDto }
  | { kind: 'defaults'; stock: CaptureStockDefaultsDto }
  | { kind: 'stale' }

const LOT_VALUES: Record<string, readonly unknown[]> = {
  batch: [{ mode: 'set', value: '8231' }, { mode: 'set', value: '7701' }, { mode: 'clear' }],
  tags: [
    { mode: 'set', value: ['NOS', 'nos'] },
    { mode: 'set', value: ['NSN 5961-00-123-4567'] },
    { mode: 'set', value: ['NSN 12'] },
    { mode: 'inherit' },
  ],
  packaging: [
    { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
    { mode: 'set', value: { kind: 'y'.repeat(48), seal: 'opened' } },
    { mode: 'unknown' },
  ],
  condition: [{ mode: 'set', value: 'damaged' }, { mode: 'unset' }],
  price: [
    { mode: 'set', value: { amount: '0.35' } },
    { mode: 'set', value: { amount: '1.5', currency: 'USD' } },
    { mode: 'set', value: { amount: '0.1234567', currency: 'AUD' } },
    { mode: 'clear' },
  ],
  approximate: [{ mode: 'set', value: true }, { mode: 'clear' }],
} as const
const DEFAULT_VALUES: Record<string, readonly unknown[]> = {
  batch: [{ mode: 'set', value: '1999' }, { mode: 'unset' }],
  tags: [{ mode: 'set', value: ['Surplus'] }, { mode: 'clear' }],
  currency: [{ mode: 'set', value: 'AUD' }, { mode: 'clear' }],
} as const

function pick<T>(random: () => number, values: readonly T[]) {
  return values[Math.floor(random() * values.length)]
}

function nextStep(random: () => number): Step {
  const roll = random()
  if (roll < 0.1) {
    return { kind: 'stale' }
  }
  if (roll < 0.35) {
    const field = pick(random, Object.keys(DEFAULT_VALUES))
    return { kind: 'defaults', stock: { [field]: pick(random, DEFAULT_VALUES[field]) } as never }
  }
  const fields = Object.keys(LOT_VALUES)
  const stock: Record<string, unknown> = {}
  for (const field of fields) {
    if (random() < 0.3) {
      stock[field] = pick(random, LOT_VALUES[field])
    }
  }
  if (!Object.keys(stock).length) {
    stock.batch = LOT_VALUES.batch[0]
  }
  return { kind: 'lot', lot: random() < 0.5 ? 0 : 1, stock: stock as CaptureLotStockDto }
}

/** What the server must hold after an accepted step: tags normalised, nothing else changed. */
function modelAfter(model: CaptureStockDetailsDto, step: Step, lots: string[]) {
  const next = structuredClone(model)
  if (step.kind === 'defaults') {
    for (const [field, value] of Object.entries(step.stock)) {
      const stored =
        field === 'tags' && value.mode === 'set'
          ? { mode: 'set', value: normaliseStockTags(value.value as string[]) }
          : value
      ;(next.defaults as Record<string, unknown>)[field] = stored
    }
    return next
  }
  if (step.kind !== 'lot') {
    return next
  }
  const lotId = lots[step.lot]
  let entry = next.lots.find((item) => item.lot_id === lotId)
  if (!entry) {
    entry = { lot_id: lotId }
    next.lots.push(entry)
    next.lots.sort((left, right) => left.lot_id.localeCompare(right.lot_id))
  }
  for (const [field, value] of Object.entries(step.stock)) {
    const stored =
      field === 'tags' && value.mode === 'set'
        ? { mode: 'set', value: normaliseStockTags(value.value as string[]) }
        : value
    ;(entry as Record<string, unknown>)[field] = stored
  }
  return next
}

/** The refusal a step must meet, worked out from the model alone. */
function expectedRefusal(model: CaptureStockDetailsDto, step: Step, lots: string[]) {
  if (step.kind === 'stale') {
    return 'revision_conflict'
  }
  const tags = step.stock.tags
  if (tags?.mode === 'set') {
    try {
      normaliseStockTags(tags.value)
    } catch {
      return 'nsn_invalid'
    }
  }
  if (step.kind === 'lot') {
    const packaging = step.stock.packaging
    if (packaging?.mode === 'set' && !packagingFits(packaging.value)) {
      return 'packaging_too_long'
    }
    const price = step.stock.price
    if (price?.mode === 'set' && !priceFits(price.value.amount)) {
      return 'price_too_precise'
    }
  }
  return stockCurrencyRefusal(modelAfter(model, step, lots))?.code ?? null
}

test('seeded sequences of stock detail edits keep history, refusals and the currency rule', async () => {
  const seed = Number(process.env.STOCK_SEQUENCE_SEED ?? 20261211)
  const random = generator(seed)
  const { db, repo, batch, lots } = await setup()
  const sequence: Step[] = []
  let current = batch
  let model: CaptureStockDetailsDto = { defaults: {}, lots: [] }
  let accepted = 0
  try {
    for (let index = 0; index < 60; index += 1) {
      const step = nextStep(random)
      sequence.push(step)
      const refusal = expectedRefusal(model, step, lots)
      const change: CaptureEditDto['change'] =
        step.kind === 'lot'
          ? { kind: 'lot', id: lots[step.lot], stock: step.stock }
          : { kind: 'defaults', stock: step.kind === 'defaults' ? step.stock : {} }
      const revision =
        step.kind === 'stale' ? (BigInt(current.revision) - 1n).toString() : current.revision
      const attempt = repo.edit(current.id, randomUUID(), { expected_revision: revision, change })
      if (refusal) {
        await refusedWith(attempt, refusal)
        assert.equal((await checked(repo.read(current.id))).revision, current.revision)
      } else {
        const saved = await checked(attempt)
        assert.equal(BigInt(saved.revision), BigInt(current.revision) + 1n)
        model = modelAfter(model, step, lots)
        accepted += Object.keys(
          step.kind === 'lot' || step.kind === 'defaults' ? step.stock : {},
        ).length
        current = saved
      }
      const held = current.stock ?? { defaults: {}, lots: [] }
      assert.deepEqual(held, model)
      assert.equal(stockCurrencyRefusal(held), null)
      for (const lotId of lots) {
        const tags = effectiveLotStock(held, lotId).tags.map((tag) => tag.toLowerCase())
        assert.equal(new Set(tags).size, tags.length)
      }
      assert.equal((await stockSelections(db.pool, current.id)).length, accepted)
    }
  } catch (error) {
    console.error(`stock sequence seed ${seed}: ${JSON.stringify(sequence)}`)
    throw error
  } finally {
    await db.dispose()
  }
})
