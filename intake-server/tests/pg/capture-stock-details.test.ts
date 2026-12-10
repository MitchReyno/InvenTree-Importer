import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  effectiveLotStock,
  projectRecords,
  validate,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type RestructureDto,
} from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '../support/database.ts'
import { captureRepository, lockCaptureForOperatorCommand } from '#/capture/repository.ts'
import { applyRestructure } from '#/capture/operator-commands.ts'
import { transaction } from '#/db/database.ts'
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
  const binding = {
    actorId: identity.actor,
    targetId: identity.target,
    targetContextId: identity.context,
  }
  const repo = captureRepository(db.pool, binding)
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
    // A stock-only edit leaves the lot's other selections alone, but marks it edited, so the lead
    // can't move its observations away from the details set here.
    assert.deepEqual(later.lots[0], { ...saved.lots[0], revision: later.lots[0].revision })
    assert.equal(await operatorEdited(db.pool, lots[0]), true)
    assert.equal(await operatorEdited(db.pool, lots[1]), false)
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
    assert.equal((await checked(repo.read(batch.id))).revision, saved.revision)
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
    assert.equal(children.length, 2)
    const own = (snapshot: CaptureSnapshotDto, lotId: string) => {
      const { lot_id: _id, ...rest } = snapshot.stock?.lots.find((lot) => lot.lot_id === lotId) ?? {
        lot_id: lotId,
      }
      return rest
    }
    for (const child of children) {
      assert.deepEqual(own(split, child), own(split, lots[0]))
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

/**
 * Every tag the sequence writes, with how it is stored: written out here rather than derived, so
 * the test doesn't share the server's normalisation. Null is a refused NSN.
 */
const STORED_TAG: Record<string, string | null> = {
  NOS: 'NOS',
  nos: 'NOS',
  spares: 'spares',
  Surplus: 'Surplus',
  'NSN 5961-00-123-4567': 'nsn:5961-00-123-4567',
  'nsn:5961-00-123-4567': 'nsn:5961-00-123-4567',
  'NSN 12': null,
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
const DEFAULT_VALUES: Record<string, readonly Value[]> = {
  batch: [{ mode: 'set', value: '1999' }, { mode: 'unset' }],
  tags: [{ mode: 'set', value: ['Surplus'] }, { mode: 'clear' }],
  packaging: [{ mode: 'set', value: { kind: 'Tube' } }, { mode: 'unset' }],
  currency: [{ mode: 'set', value: 'AUD' }, { mode: 'clear' }],
}
const LOT_FIELDS = ['batch', 'tags', 'packaging', 'condition', 'notes', 'price', 'approximate']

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

/** The model the server must match: each lot's own selections and the batch defaults. */
interface Model {
  defaults: Fields
  lots: Map<string, Fields>
  active: string[]
  retired: Set<string>
}

const ownOf = (model: Model, lotId: string, field: string): Value =>
  model.lots.get(lotId)?.[field] ?? { mode: 'inherit' }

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

type Outcome = { refusal: string } | { model: Model }

/** A lot write as the model applies it; `add_tags` joins the lot's tags as they stand. */
function applyLotWrite(model: Model, lotId: string, stock: Record<string, unknown>): Outcome {
  const next = structuredClone(model)
  const fields = { ...(next.lots.get(lotId) ?? {}) }
  for (const field of LOT_FIELDS) {
    let value = stock[field] as Value | undefined
    if (field === 'tags' && stock.add_tags) {
      const base = value ?? ownOf(model, lotId, 'tags')
      const own = base.mode === 'set' ? (base.value as string[]) : []
      value = { mode: 'set', value: [...own, ...(stock.add_tags as string[])] }
    }
    if (value === undefined) {
      continue
    }
    const result = stored(field, value)
    if ('refusal' in result) {
      return result
    }
    if (field === 'tags' && ((result.value.value as string[] | undefined)?.length ?? 0) > 32) {
      return { refusal: 'tags_too_many' }
    }
    fields[field] = result.value
  }
  next.lots.set(lotId, fields)
  return currencyMissing(next) ? { refusal: 'price_currency_required' } : { model: next }
}

/** Defaults as the model applies them; Batch settings send them all, so an omitted one is unset. */
function applyDefaultsWrite(model: Model, defaults: Fields, complete: boolean): Outcome {
  const next = structuredClone(model)
  for (const field of Object.keys(DEFAULT_VALUES)) {
    const value = defaults[field] ?? (complete ? { mode: 'unset' } : undefined)
    if (value === undefined) {
      continue
    }
    const result = stored(field, value)
    if ('refusal' in result) {
      return result
    }
    // An unchanged default writes nothing, so a never-set one stays absent.
    if (!(complete && value.mode === 'unset' && next.defaults[field] === undefined)) {
      next.defaults[field] = result.value
    }
  }
  return currencyMissing(next) ? { refusal: 'price_currency_required' } : { model: next }
}

/** What a split's children or a merge's lot start with: agreed selections, else unknown. */
function carried(model: Model, sources: readonly string[]) {
  const fields: Fields = {}
  for (const field of LOT_FIELDS) {
    const values = sources.map((lotId) => JSON.stringify(ownOf(model, lotId, field)))
    const value: Value = new Set(values).size === 1 ? JSON.parse(values[0]) : { mode: 'unknown' }
    if (value.mode !== 'inherit') {
      fields[field] = value
    }
  }
  return fields
}

/** A Review read whose write is sent later: a Confirm, or the stock editor's draft. */
interface Pending {
  kind: 'confirm' | 'editor'
  revision: string
  lotId: string
  stock: Record<string, unknown>
  quantity?: unknown
}

type Event =
  | { kind: 'lot' | 'editor'; stock: Record<string, Value> }
  | { kind: 'defaults'; stock: Fields }
  | { kind: 'settings'; stock: Fields; sharedTags: string[] }
  | { kind: 'note'; lot: boolean }
  | { kind: 'confirm'; all: boolean; later: boolean }
  | { kind: 'send'; reload: boolean }
  | { kind: 'split' | 'merge' | 'stale' }

function lotStock(random: () => number) {
  const stock: Record<string, Value> = {}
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
  for (const field of Object.keys(DEFAULT_VALUES)) {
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
  if (roll < 0.03) {
    return { kind: 'stale' }
  }
  if (roll < 0.25) {
    return { kind: 'lot', stock: lotStock(random) }
  }
  if (roll < 0.33) {
    return { kind: 'defaults', stock: defaultsStock(random, false) }
  }
  if (roll < 0.41) {
    const sharedTags = random() < 0.5 ? [] : ['Surplus']
    return { kind: 'settings', stock: defaultsStock(random, true), sharedTags }
  }
  if (roll < 0.47) {
    return { kind: 'note', lot: random() < 0.6 }
  }
  if (roll < 0.62) {
    return { kind: 'confirm', all: random() < 0.5, later: random() < 0.5 }
  }
  if (roll < 0.72) {
    return { kind: 'editor', stock: lotStock(random) }
  }
  if (roll < 0.86) {
    return { kind: 'send', reload: random() < 0.5 }
  }
  return { kind: random() < 0.5 ? 'split' : 'merge' }
}

const pinned = (n: number) => `5e0c7a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

/** Examine's current output for each active lot, as `/7`'s processing read shows it. */
function examineRead(batch: CaptureSnapshotDto, active: readonly string[]): ProcessingSnapshotDto {
  const source = { kind: 'note', note_id: pinned(900), text_sha256: 'a'.repeat(64) }
  const jobs = active.map((lotId, index) => {
    const value = {
      schema_version: 'examine-identity/1',
      subject_id: lotId,
      summary: 'Examine read the label.',
      sources: [source],
      relies_on: { fields: ['identity'], sources: [source] },
      markings: [{ observation_id: pinned(901), text: ['RES-0144', '8231'] }],
      candidates: [],
      date_code: index % 2 ? '7701' : '8231',
      packaging: { kind: 'Tube', seal: 'sealed' },
      condition: 'Factory sealed',
      nos_signals: ['Faded label'],
      nsn: '5961-00-123-4567',
    }
    validate('ExamineIdentityV1', value)
    return {
      id: pinned(1000 + index),
      subject_id: lotId,
      stage: 'examine',
      state: 'ready',
      proposals: [
        {
          id: pinned(2000 + index),
          message_id: pinned(3000 + index),
          value,
          currentness: { state: 'current' },
        },
      ],
      questions: [],
    }
  })
  return { batch_id: batch.id, jobs, pipeline: 'match' } as unknown as ProcessingSnapshotDto
}

/**
 * The class rule from round 1: a write made from an earlier read either is refused or changes only
 * what it names, so nothing written between its read and its write is lost.
 */
test('seeded sequences of stock edits, Confirms, drafts, settings, notes, splits and merges keep what each write didn’t name', async () => {
  const seed = Number(process.env.STOCK_SEQUENCE_SEED ?? 20261211)
  const random = generator(seed)
  const { db, binding, repo, batch, lots } = await setup()
  const trace: unknown[] = []
  let current = batch
  let model: Model = { defaults: {}, lots: new Map(), active: [...lots], retired: new Set() }
  const pending: Pending[] = []

  /** Sends a lot write and checks it against the model: refused, or exactly what it names. */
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
    trace.push({ change, revision, expected: 'refusal' in expected ? expected.refusal : 'ok' })
    const attempt = repo.edit(current.id, randomUUID(), { expected_revision: revision, change })
    if ('refusal' in expected) {
      await refusedWith(attempt, expected.refusal)
      return
    }
    current = await checked(attempt)
    model = expected.model
    // A stock edit is an operator edit of the lot, so the lead keeps to suggestions for it.
    assert.equal(await operatorEdited(db.pool, write.lotId), true)
  }

  try {
    for (let index = 0; index < 80; index += 1) {
      const event = nextEvent(random)
      const lotId = pick(random, model.active)
      trace.push({ event, lotId })
      if (event.kind === 'stale') {
        const stale = { ...current, revision: (BigInt(current.revision) - 1n).toString() }
        await refusedWith(
          edit(repo, stale, { kind: 'note', subject_id: null, text: 'Too late' }),
          'revision_conflict',
        )
      } else if (event.kind === 'lot') {
        await sendLot(
          { kind: 'editor', revision: current.revision, lotId, stock: event.stock },
          current.revision,
        )
      } else if (event.kind === 'editor') {
        // The draft names only the fields the operator changed from its base.
        pending.push({ kind: 'editor', revision: current.revision, lotId, stock: event.stock })
      } else if (event.kind === 'defaults' || event.kind === 'settings') {
        const complete = event.kind === 'settings'
        const expected = applyDefaultsWrite(model, event.stock, complete)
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
              stock_defaults: event.stock as never,
            }
          : { kind: 'defaults', stock: event.stock as never }
        const attempt = edit(repo, current, change)
        if ('refusal' in expected) {
          await refusedWith(attempt, expected.refusal)
        } else {
          current = await attempt
          model = expected.model
        }
      } else if (event.kind === 'note') {
        current = await edit(repo, current, {
          kind: 'note',
          subject_id: event.lot ? lotId : null,
          text: `Note ${index}`,
        })
      } else if (event.kind === 'confirm') {
        const records = projectRecords({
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
        // A stale Confirm is never resent, as Review re-reads the record; the editor's
        // "Load current values, keep this draft" resends only the draft's own fields.
        const reload = event.reload && write?.kind === 'editor' && !model.retired.has(write.lotId)
        if (write) {
          await sendLot(write, reload ? current.revision : write.revision)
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
      }
      // A refused write changes nothing; an accepted one changes only what the model says.
      const read = await checked(repo.read(current.id))
      assert.equal(read.revision, current.revision)
      assert.deepEqual(read.stock, expectedDetails(model))
      assert.equal(currencyMissing(model), false)
    }
  } catch (error) {
    console.error(`stock sequence seed ${seed}: ${JSON.stringify(trace)}`)
    throw error
  } finally {
    await db.dispose()
  }
})
