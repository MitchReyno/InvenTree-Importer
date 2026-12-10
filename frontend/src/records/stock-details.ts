import {
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  STOCK_TAGS_MAX,
  STOCK_TAG_MAX_CHARACTERS,
  StockDetailError,
  canonicalAmount,
  lotStockSelections,
  normaliseStockTags,
  packagingFits,
  priceFits,
  stockCurrencyRefusal,
  stockDefaults,
  type CaptureLotStockDto,
  type CaptureStockDetailsDto,
  type CaptureSnapshotDto,
  type StockConditionDto,
  type StockPackagingDto,
} from '@invimport/contracts'

/** A lot's own stock details as the editor shows them; empty text means it takes the default. */
export type StockDraft = {
  batch: string
  tags: string
  packaging: string
  seal: string
  condition: string
  notes: string
  price: string
  currency: string
  approximate: boolean
}

type Selection = { mode: string; value?: unknown }

const own = <T>(selection: Selection) =>
  selection.mode === 'set' ? (selection.value as T) : undefined

/** Comma-separated tag text as a list, blanks dropped. */
export function tagsFromText(text: string) {
  return text
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
}

export function stockDraft(batch: CaptureSnapshotDto, lotId: string): StockDraft {
  const selections = lotStockSelections(batch.stock, lotId)
  const packaging = own<StockPackagingDto>(selections.packaging)
  const price = own<{ amount: string; currency?: string }>(selections.price)
  return {
    batch: own<string>(selections.batch) ?? '',
    tags: (own<string[]>(selections.tags) ?? []).join(', '),
    packaging: packaging?.kind ?? '',
    seal: packaging?.seal ?? '',
    condition: own<string>(selections.condition) ?? '',
    notes: own<string>(selections.notes) ?? '',
    price: price?.amount ?? '',
    currency: price?.currency ?? '',
    approximate: own<boolean>(selections.approximate) ?? false,
  }
}

/** What the batch defaults give a lot that leaves a field empty, for the editor's hints. */
export function stockDefaultHints(batch: CaptureSnapshotDto) {
  const defaults = stockDefaults(batch.stock)
  const packaging = own<StockPackagingDto>(defaults.packaging)
  return {
    batch: own<string>(defaults.batch),
    tags: own<string[]>(defaults.tags)?.join(', '),
    packaging:
      packaging && (packaging.seal ? `${packaging.kind}, ${packaging.seal}` : packaging.kind),
    currency: own<string>(defaults.currency),
  }
}

const AMOUNT = /^(0|[1-9][0-9]{0,12})(\.[0-9]{1,18})?$/u
const CURRENCY = /^[A-Z]{3}$/u

/** A control character, which the contract's one-line text refuses. */
const hasControl = (text: string) =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)

const INHERIT = { mode: 'inherit' } as const

/** A stock batch as the server takes it, or why it won't. */
export function batchProblem(text: string) {
  if ([...text].length > STOCK_BATCH_MAX_CHARACTERS) {
    return `A stock batch fits ${STOCK_BATCH_MAX_CHARACTERS} characters.`
  }
  return hasControl(text) ? 'A stock batch is one line of text.' : null
}

/** Comma-separated tags as the server stores them, or why it won't. */
export function storedTags(text: string): { tags: string[] } | { problem: string } {
  let tags: string[]
  try {
    tags = normaliseStockTags(tagsFromText(text))
  } catch (error) {
    if (error instanceof StockDetailError) {
      return { problem: 'An NSN tag needs all 13 digits, such as NSN 5961-00-123-4567.' }
    }
    throw error
  }
  if (tags.length > STOCK_TAGS_MAX) {
    return { problem: `Keep to ${STOCK_TAGS_MAX} tags.` }
  }
  if (tags.some((tag) => [...tag].length > STOCK_TAG_MAX_CHARACTERS)) {
    return { problem: `A tag fits ${STOCK_TAG_MAX_CHARACTERS} characters.` }
  }
  return { tags }
}

/** Packaging and its seal as one value, or why the server won't take it. */
export function storedPackaging(
  kindText: string,
  seal: string,
): { packaging: StockPackagingDto | null } | { problem: string } {
  const kind = kindText.trim()
  if (!kind && seal) {
    return { problem: 'Add the packaging before its seal.' }
  }
  if (!kind) {
    return { packaging: null }
  }
  const packaging = { kind, ...(seal ? { seal: seal as StockPackagingDto['seal'] } : {}) }
  if (hasControl(kind)) {
    return { problem: 'Packaging is one line of text.' }
  }
  if (!packagingFits(packaging)) {
    return {
      problem: `Packaging and its seal fit InvenTree’s ${STOCK_PACKAGING_MAX_CHARACTERS} characters.`,
    }
  }
  return { packaging }
}

export const CURRENCY_FORMAT = 'A currency is a three-letter code, such as AUD.'

/**
 * Why the batch's stock details would leave an active lot's unit price with no currency, naming
 * the lot; retired lots are never added, so theirs don't count.
 */
export function currencyProblem(batch: CaptureSnapshotDto, details: CaptureStockDetailsDto) {
  const retired = new Set(batch.lots.filter((lot) => lot.retired).map((lot) => lot.id))
  const refusal = stockCurrencyRefusal(details, retired)
  if (!refusal) {
    return null
  }
  const label = batch.lots.find((lot) => lot.id === refusal.lotId)?.label ?? 'A lot'
  return `${label} has a unit price that uses the default currency. Give that price its own currency first.`
}

type DraftValue = StockDraft[keyof StockDraft]

/**
 * The fields the operator changed in the stock editor, each with the saved value it changed from.
 * Every other field shows the current saved value, so one saved since the draft began (a Confirm
 * on this card, another client) shows and is kept.
 */
export type StockEdits = Partial<Record<keyof StockDraft, { from: DraftValue; to: DraftValue }>>

/** The edits with `patch` applied; a field set back to the value it started from is no edit. */
export function editStock(edits: StockEdits, saved: StockDraft, patch: Partial<StockDraft>) {
  const next: StockEdits = { ...edits }
  for (const field of Object.keys(patch) as (keyof StockDraft)[]) {
    const from = edits[field]?.from ?? saved[field]
    const to = patch[field]!
    if (to === from) {
      delete next[field]
    } else {
      next[field] = { from, to }
    }
  }
  return next
}

/** The edits that still differ from the saved values; one the saved value caught up with is done. */
export function liveEdits(edits: StockEdits, saved: StockDraft) {
  return Object.fromEntries(
    Object.entries(edits).filter(([field, edit]) => edit.to !== saved[field as keyof StockDraft]),
  ) as StockEdits
}

/** What the editor shows (`to`) or what its edits started from (`from`). */
export function stockDraftWith(saved: StockDraft, edits: StockEdits, side: 'from' | 'to') {
  const draft = { ...saved } as Record<string, DraftValue>
  for (const [field, edit] of Object.entries(edits)) {
    draft[field] = edit[side]
  }
  return draft as StockDraft
}

/**
 * The lot edit for the fields the draft changed from its base, the saved values it started from,
 * or the first problem the server would refuse it for. Comparing with the base rather than the
 * current saved values keeps a value saved since then. An emptied field goes back to the batch
 * default, or to none where there is no default.
 */
export function stockChange(
  batch: CaptureSnapshotDto,
  base: StockDraft,
  draft: StockDraft,
): { stock: CaptureLotStockDto } | { problem: string } {
  const stock: CaptureLotStockDto = {}

  const changed = (...fields: (keyof StockDraft)[]) =>
    fields.some((field) => base[field] !== draft[field])

  const batchText = draft.batch.trim()
  const badBatch = batchProblem(batchText)
  if (badBatch) {
    return { problem: badBatch }
  }
  if (changed('batch')) {
    stock.batch = batchText ? { mode: 'set', value: batchText } : INHERIT
  }

  const tags = storedTags(draft.tags)
  if ('problem' in tags) {
    return tags
  }
  if (changed('tags')) {
    stock.tags = tags.tags.length ? { mode: 'set', value: tags.tags } : INHERIT
  }

  const packaging = storedPackaging(draft.packaging, draft.seal)
  if ('problem' in packaging) {
    return packaging
  }
  if (changed('packaging', 'seal')) {
    stock.packaging = packaging.packaging ? { mode: 'set', value: packaging.packaging } : INHERIT
  }

  if (changed('condition')) {
    stock.condition = draft.condition
      ? { mode: 'set', value: draft.condition as StockConditionDto }
      : INHERIT
  }
  if (changed('notes')) {
    stock.notes = draft.notes.trim() ? { mode: 'set', value: draft.notes } : INHERIT
  }

  const amount = draft.price.trim()
  const currency = draft.currency.trim().toUpperCase()
  if (amount && !AMOUNT.test(amount)) {
    return { problem: 'Enter the unit price as a number, such as 0.35.' }
  }
  if (amount && !priceFits(amount)) {
    return { problem: 'InvenTree keeps a unit price to six decimal places; round it to fit.' }
  }
  if (currency && !CURRENCY.test(currency)) {
    return { problem: CURRENCY_FORMAT }
  }
  if (amount && !currency && !stockDefaultHints(batch).currency) {
    return {
      problem: 'Add a currency for the unit price, or set a default currency in Batch settings.',
    }
  }
  if (changed('price', 'currency')) {
    stock.price = amount
      ? {
          mode: 'set',
          value: { amount: canonicalAmount(amount), ...(currency ? { currency } : {}) },
        }
      : INHERIT
  }

  if (changed('approximate')) {
    stock.approximate = draft.approximate ? { mode: 'set', value: true } : INHERIT
  }
  return { stock }
}
