import {
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  StockDetailError,
  lotStockSelections,
  normaliseStockTags,
  packagingFits,
  priceFits,
  stockDefaults,
  type CaptureLotStockDto,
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

const AMOUNT = /^(?=.*[1-9])(0|[1-9][0-9]{0,12})(\.[0-9]*[1-9])?$/u
const CURRENCY = /^[A-Z]{3}$/u
const INHERIT = { mode: 'inherit' } as const

/**
 * The lot edit for the fields that changed, or the first problem the server would refuse it for.
 * An emptied field goes back to the batch default, or to none where there is no default.
 */
export function stockChange(
  batch: CaptureSnapshotDto,
  saved: StockDraft,
  draft: StockDraft,
): { stock: CaptureLotStockDto } | { problem: string } {
  const stock: CaptureLotStockDto = {}

  const changed = (...fields: (keyof StockDraft)[]) =>
    fields.some((field) => saved[field] !== draft[field])

  const batchText = draft.batch.trim()
  if ([...batchText].length > STOCK_BATCH_MAX_CHARACTERS) {
    return { problem: `A stock batch fits ${STOCK_BATCH_MAX_CHARACTERS} characters.` }
  }
  if (changed('batch')) {
    stock.batch = batchText ? { mode: 'set', value: batchText } : INHERIT
  }

  let tags: string[]
  try {
    tags = normaliseStockTags(tagsFromText(draft.tags))
  } catch (error) {
    if (error instanceof StockDetailError) {
      return { problem: 'An NSN tag needs all 13 digits, such as NSN 5961-00-123-4567.' }
    }
    throw error
  }
  if (changed('tags')) {
    stock.tags = tags.length ? { mode: 'set', value: tags } : INHERIT
  }

  const kind = draft.packaging.trim()
  if (!kind && draft.seal) {
    return { problem: 'Add the packaging before its seal.' }
  }
  const packaging: StockPackagingDto | null = kind
    ? { kind, ...(draft.seal ? { seal: draft.seal as StockPackagingDto['seal'] } : {}) }
    : null
  if (packaging && !packagingFits(packaging)) {
    return {
      problem: `Packaging and its seal fit InvenTree’s ${STOCK_PACKAGING_MAX_CHARACTERS} characters.`,
    }
  }
  if (changed('packaging', 'seal')) {
    stock.packaging = packaging ? { mode: 'set', value: packaging } : INHERIT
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
    return {
      problem: 'InvenTree keeps a unit price to six decimal places; round it to fit.',
    }
  }
  if (currency && !CURRENCY.test(currency)) {
    return { problem: 'A currency is a three-letter code, such as AUD.' }
  }
  if (amount && !currency && !stockDefaultHints(batch).currency) {
    return {
      problem: 'Add a currency for the unit price, or set a default currency in Batch settings.',
    }
  }
  if (changed('price', 'currency')) {
    stock.price = amount
      ? { mode: 'set', value: { amount, ...(currency ? { currency } : {}) } }
      : INHERIT
  }

  if (changed('approximate')) {
    stock.approximate = draft.approximate ? { mode: 'set', value: true } : INHERIT
  }
  return { stock }
}
