import { describe, expect, it } from 'vitest'

import {
  LOT_STOCK_FIELDS,
  lotStockSelections,
  planLotStockEdit,
  planStockDefaultsEdit,
  sameSelection,
  STOCK_TAGS_MAX,
  stockDefaults,
  StockDetailError,
  validate,
  type CaptureLotStockEditDto,
  type CaptureSnapshotDto,
  type CaptureStockDefaultsEditDto,
  type LotStockField,
} from '@invimport/contracts'

import {
  editStock,
  keepStockEdit,
  NO_STOCK_EDITS,
  settledStockEdits,
  stockChange,
  stockConflicts,
  takeSavedStock,
  type StockDraft,
  type StockEdits,
} from './stock-details'

type Selection = { mode: string; value?: unknown }

const lotId = '00000000-0000-4000-8000-000000000101'

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(random: () => number, items: readonly T[]) =>
  items[Math.floor(random() * items.length)]

/** What the operator types into each editor field. */
const TYPED: { [K in keyof StockDraft]: StockDraft[K][] } = {
  batch: ['', '8231', '9001'],
  tags: ['', 'NOS', 'spares, NOS', 'surplus'],
  packaging: ['', 'Tube', 'Reel'],
  seal: ['', 'sealed', 'opened'],
  condition: ['', 'ok', 'damaged'],
  notes: ['', 'Two tubes'],
  price: ['', '0.35', '1.5'],
  currency: ['', 'AUD', 'USD'],
  approximate: [true, false],
}

const FILL = Array.from({ length: STOCK_TAGS_MAX - 1 }, (_, index) => `k${index}`)

/** What another client saves in each field. */
const SAVED: Record<LotStockField, Selection[]> = {
  // `unknown` is what a merge leaves where the lots disagreed.
  batch: [
    { mode: 'inherit' },
    { mode: 'unknown' },
    { mode: 'set', value: '8231' },
    { mode: 'set', value: '7777' },
  ],
  tags: [
    { mode: 'inherit' },
    { mode: 'unknown' },
    { mode: 'set', value: ['NOS'] },
    { mode: 'set', value: FILL },
  ],
  packaging: [
    { mode: 'set', value: { kind: 'Tube' } },
    { mode: 'set', value: { kind: 'Reel', seal: 'sealed' } },
    { mode: 'unknown' },
  ],
  condition: [{ mode: 'inherit' }, { mode: 'unknown' }, { mode: 'set', value: 'damaged' }],
  notes: [
    { mode: 'set', value: 'Two tubes' },
    { mode: 'set', value: 'Other' },
  ],
  price: [
    { mode: 'set', value: { amount: '0.35' } },
    { mode: 'set', value: { amount: '2', currency: 'USD' } },
    { mode: 'unknown' },
  ],
  approximate: [{ mode: 'inherit' }, { mode: 'set', value: true }],
}

const DRAFT_FIELDS = Object.keys(TYPED) as (keyof StockDraft)[]

/**
 * The intake server's stock store for one lot and the batch defaults. Like `readStockDetails`, it
 * returns each field's latest selection, an inherited one included once written
 * (intake-server/src/capture/stock-details.service.ts `stockDetailsFrom`). Like `applyLotStockEdit` and
 * `applyStockDefaults` there, an edit is planned with the contracts planners against the values as
 * they stand, refused whole with `stock_field_changed` or a `StockDetailError` code, or written one
 * row per field the plan writes.
 *
 * It leaves out the batch-wide `expected_revision` check (`revision_conflict`). That check would
 * refuse every save from a read older than the last write, so the base check, which is what this
 * test is about, would never be reached; the server applies both, and the PG sequence test the
 * revision check.
 */
class Server {
  lot: Partial<Record<LotStockField, Selection>> = {}
  defaults: Record<string, Selection> = { currency: { mode: 'set', value: 'AUD' } }
  revision = 1
  rows = 0

  snapshot(): CaptureSnapshotDto {
    const stock = { defaults: { ...this.defaults }, lots: [{ lot_id: lotId, ...this.lot }] }
    validate('CaptureStockDetails', stock)
    return { revision: String(this.revision), stock } as unknown as CaptureSnapshotDto
  }

  own() {
    return lotStockSelections(this.snapshot().stock, lotId)
  }

  editLot(stock: CaptureLotStockEditDto) {
    validate('CaptureEdit', { expected_revision: '1', change: { kind: 'lot', id: lotId, stock } })
    const plan = this.planned(() => planLotStockEdit(this.own(), stock))
    if ('refusal' in plan) {
      return plan
    }
    Object.assign(this.lot, plan.write)
    return this.wrote(Object.keys(plan.write).length)
  }

  editDefaults(stock: CaptureStockDefaultsEditDto) {
    const current = stockDefaults(this.snapshot().stock)
    const plan = this.planned(() => planStockDefaultsEdit(current, stock, { complete: true }))
    if ('refusal' in plan) {
      return plan
    }
    Object.assign(this.defaults, plan.write)
    return this.wrote(Object.keys(plan.write).length)
  }

  private planned(
    plan: () => { write: object } | { changed: string[] },
  ): { write: object } | { refusal: string } {
    try {
      const result = plan()
      return 'changed' in result ? { refusal: 'stock_field_changed' } : result
    } catch (error) {
      if (error instanceof StockDetailError) {
        return { refusal: error.code }
      }
      throw error
    }
  }

  /** Every accepted command advances the revision, whether or not it wrote a selection. */
  private wrote(rows: number) {
    this.revision += 1
    this.rows += rows
    return { rows }
  }
}

/**
 * One editor session against a server other clients write to. The editor reads at chosen steps
 * only, so saves land between its read and its Save. The operator sees a field's saved value when
 * they start editing it, and the value a conflict shows when they keep their own.
 */
function run(seed: number, steps: number) {
  const random = generator(seed)
  const server = new Server()
  let view = server.snapshot()
  let edits: StockEdits = NO_STOCK_EDITS
  let seen: Partial<Record<LotStockField, Selection>> = {}
  let othersSinceEditing = 0
  const counts = { accepted: 0, afterOthers: 0, refusedByField: 0, fullTags: 0, unchanged: 0 }
  const trace: string[] = []

  const fieldOf = (field: keyof StockDraft): LotStockField =>
    field === 'seal' ? 'packaging' : field === 'currency' ? 'price' : field

  /** The edits the editor holds once it renders `view`, and what the operator still has open. */
  function render() {
    edits = settledStockEdits(edits, view, lotId)
    for (const field of Object.keys(seen) as LotStockField[]) {
      if (!(field in edits.bases)) {
        delete seen[field]
      }
    }
  }

  function other() {
    const before = server.rows
    const field = pick(random, LOT_STOCK_FIELDS)
    const own = server.own()
    // Sometimes a client saves the value already there: an accepted command that writes nothing.
    const value = random() < 0.15 ? own[field] : pick(random, SAVED[field])
    const outcome = server.editLot({ [field]: value, base: { [field]: own[field] } })
    if ('rows' in outcome) {
      othersSinceEditing += outcome.rows
      if (sameSelection(value, own[field])) {
        counts.unchanged += 1
        expect(server.rows).toBe(before)
      }
    }
    trace.push(`other ${field}`)
  }

  /** A Confirm adds tags to those it was shown against: now, or at the editor's older read. */
  function confirm() {
    const shown = random() < 0.5 ? lotStockSelections(view.stock, lotId) : server.own()
    const tags = random() < 0.3 ? ['NOS', 'surplus'] : [pick(random, ['NOS', 'spares', 'x9'])]
    const before: Selection = server.own().tags
    const outcome = server.editLot({ add_tags: tags, base: { tags: shown.tags } })
    const now: Selection = server.own().tags
    if ('rows' in outcome) {
      othersSinceEditing += outcome.rows
    }
    if (now.mode === 'set' && (now.value as string[]).length === STOCK_TAGS_MAX) {
      counts.fullTags += 1
    }
    // A Confirm only adds its own tags, so a tag removed since it was shown never comes back.
    const allowed = new Set(
      [...(before.mode === 'set' ? (before.value as string[]) : []), ...tags].map((tag) =>
        tag.toLowerCase(),
      ),
    )
    for (const tag of now.mode === 'set' ? (now.value as string[]) : []) {
      expect(allowed.has(tag.toLowerCase()), `${tag} came back`).toBe(true)
    }
    trace.push(`confirm ${tags.join('+')} ${'refusal' in outcome ? outcome.refusal : 'ok'}`)
  }

  function settings() {
    const base = stockDefaults(server.snapshot().stock)
    const currency = pick(random, ['AUD', 'USD'])
    const batch = pick(random, [{ mode: 'unset' }, { mode: 'set', value: 'D1' }])
    server.editDefaults({
      batch,
      tags: base.tags,
      packaging: base.packaging,
      currency: { mode: 'set', value: currency },
      base,
    } as CaptureStockDefaultsEditDto)
    trace.push(`settings ${currency}`)
  }

  function type() {
    const field = pick(random, DRAFT_FIELDS)
    const value = pick(random, TYPED[field] as unknown[])
    const stockField = fieldOf(field)
    if (!Object.keys(edits.bases).length) {
      othersSinceEditing = 0
    }
    if (!(stockField in edits.bases)) {
      seen[stockField] = lotStockSelections(view.stock, lotId)[stockField]
    }
    edits = editStock(edits, view, lotId, { [field]: value })
    trace.push(`type ${field}=${JSON.stringify(value)}`)
    render()
  }

  function resolve() {
    const conflict = stockConflicts(edits, view, lotId)[0]
    if (!conflict) {
      return
    }
    if (random() < 0.5) {
      edits = keepStockEdit(edits, view, lotId, conflict.field)
      seen[conflict.field] = lotStockSelections(view.stock, lotId)[conflict.field]
      trace.push(`keep ${conflict.field}`)
    } else {
      edits = takeSavedStock(edits, conflict.field)
      delete seen[conflict.field]
      trace.push(`take ${conflict.field}`)
    }
    render()
  }

  function save() {
    const conflicts = stockConflicts(edits, view, lotId)
    const result = stockChange(view, lotId, edits)
    if ('problem' in result) {
      trace.push(`save held: ${result.problem}`)
      return
    }
    // Nothing is sent while a changed field waits for the operator.
    expect(conflicts).toEqual([])
    const before = server.own()
    const rows = server.rows
    const outcome = server.editLot(result.stock)
    trace.push(`save ${'refusal' in outcome ? outcome.refusal : `wrote ${outcome.rows}`}`)
    if ('refusal' in outcome) {
      expect(server.rows).toBe(rows)
      counts.refusedByField += outcome.refusal === 'stock_field_changed' ? 1 : 0
      return
    }
    const after = server.own()
    for (const field of LOT_STOCK_FIELDS) {
      if (sameSelection(before[field], after[field])) {
        continue
      }
      // The invariant: an accepted write changes a field only from the value its operator saw.
      expect(seen[field], `${field} was not edited`).toBeDefined()
      expect(before[field], `${field} changed from a value not seen`).toEqual(seen[field])
    }
    counts.accepted += 1
    counts.afterOthers += othersSinceEditing > 0 ? 1 : 0
    edits = NO_STOCK_EDITS
    seen = {}
    view = server.snapshot()
  }

  function read() {
    view = server.snapshot()
    trace.push('read')
    render()
  }

  const events = [
    [other, 3],
    [confirm, 2],
    [settings, 1],
    [type, 5],
    [resolve, 2],
    [save, 3],
    [read, 2],
  ] as const
  const weight = events.reduce((sum, [, size]) => sum + size, 0)

  for (let step = 0; step < steps; step += 1) {
    let roll = random() * weight
    const event = events.find(([, size]) => (roll -= size) < 0)![0]
    try {
      event()
      // Tags filled close to the limit let Confirms reach 32 and be refused past it.
      if (random() < 0.03) {
        server.editLot({ tags: { mode: 'set', value: FILL }, base: { tags: server.own().tags } })
        trace.push('fill')
      }
    } catch (error) {
      throw new Error(`Seed ${seed} failed at step ${step} after [${trace.join(', ')}]`, {
        cause: error,
      })
    }
  }
  return counts
}

describe('the stock editor against saves landing between its read and its Save', () => {
  it.each([20261211, 7, 424242, 1, 99, 31337])(
    'seed %i never saves over a value the operator didn’t see',
    (seed) => {
      const counts = run(seed, 400)
      expect(counts.accepted).toBeGreaterThan(0)
      expect(counts.afterOthers).toBeGreaterThan(0)
      expect(counts.refusedByField).toBeGreaterThan(0)
      expect(counts.fullTags).toBeGreaterThan(0)
      expect(counts.unchanged).toBeGreaterThan(0)
    },
  )
})
