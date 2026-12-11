import {
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_CONDITION_LABELS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  STOCK_TAGS_MAX,
  STOCK_TAG_MAX_CHARACTERS,
  StockDetailError,
  canonicalAmount,
  lotStockSelections,
  normaliseStockTags,
  packagingFits,
  priceFits,
  sameSelection,
  LOT_STOCK_FIELDS,
  stockCurrencyRefusal,
  stockDefaults,
  type CaptureLotStockDto,
  type CaptureLotStockEditDto,
  type LotStockField,
  type LotStockSelections,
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

/** A lot's own selections as the editor shows them. */
function draftOf(selections: LotStockSelections): StockDraft {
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

export function stockDraft(batch: CaptureSnapshotDto, lotId: string): StockDraft {
  return draftOf(lotStockSelections(batch.stock, lotId))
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

type DraftField = keyof StockDraft

/** The stock field each editor field edits: packaging holds its seal, and a price its currency. */
const STOCK_FIELD_OF: Record<DraftField, LotStockField> = {
  batch: 'batch',
  tags: 'tags',
  packaging: 'packaging',
  seal: 'packaging',
  condition: 'condition',
  notes: 'notes',
  price: 'price',
  currency: 'price',
  approximate: 'approximate',
}

const draftFieldsOf = (field: LotStockField) =>
  (Object.keys(STOCK_FIELD_OF) as DraftField[]).filter((item) => STOCK_FIELD_OF[item] === field)

/**
 * What the operator changed in the stock editor: the text of each editor field they edited, and
 * for each stock field those edit, the lot's own selection when editing it began. A save sends
 * that selection as the field's base, so the server refuses it if the field changed since.
 */
export type StockEdits = {
  values: Partial<StockDraft>
  bases: Partial<Record<LotStockField, Selection>>
}

export const NO_STOCK_EDITS: StockEdits = { values: {}, bases: {} }

/** What the editor shows: the saved values, with the operator's edits over them. */
export function stockDraftWith(saved: StockDraft, edits: StockEdits): StockDraft {
  return { ...saved, ...edits.values }
}

/**
 * Whether the edits, over `selections`, would send `field` as the selection it holds there. It
 * compares selections, not text: an emptied field whose value is unknown or cleared sends
 * `inherit`, which is an edit, though both show as empty text.
 */
function holds(edits: StockEdits, field: LotStockField, selections: LotStockSelections) {
  const sent = fieldSelection(field, { ...draftOf(selections), ...edits.values })
  return 'selection' in sent && sameSelection(sent.selection, selections[field])
}

function withoutField(edits: StockEdits, field: LotStockField): StockEdits {
  const values = { ...edits.values }
  for (const item of draftFieldsOf(field)) {
    delete values[item]
  }
  const bases = { ...edits.bases }
  delete bases[field]
  return { values, bases }
}

/** The edits with `patch` applied; a stock field set back to the text it started from is no edit. */
export function editStock(
  edits: StockEdits,
  batch: CaptureSnapshotDto,
  lotId: string,
  patch: Partial<StockDraft>,
): StockEdits {
  const own = lotStockSelections(batch.stock, lotId)
  let next: StockEdits = { values: { ...edits.values, ...patch }, bases: { ...edits.bases } }
  for (const item of Object.keys(patch) as DraftField[]) {
    const field = STOCK_FIELD_OF[item]
    const base = next.bases[field] ?? own[field]
    next.bases[field] = base
    if (holds(next, field, { ...own, [field]: base })) {
      next = withoutField(next, field)
    }
  }
  return next
}

/** The edits less each stock field the saved value has caught up with, which is done. */
export function settledStockEdits(edits: StockEdits, batch: CaptureSnapshotDto, lotId: string) {
  const own = lotStockSelections(batch.stock, lotId)
  let next = edits
  for (const field of Object.keys(edits.bases) as LotStockField[]) {
    if (holds(edits, field, own)) {
      next = withoutField(next, field)
    }
  }
  return next
}

/** A selection as the operator reads it, for saying what a field holds now. */
export function stockSelectionText(field: LotStockField | 'currency', selection: Selection) {
  if (selection.mode === 'clear') {
    return 'cleared'
  }
  if (selection.mode === 'unknown') {
    return 'unknown'
  }
  if (selection.mode !== 'set') {
    return 'not set'
  }
  const value = selection.value
  if (field === 'tags') {
    return (value as string[]).join(', ')
  }
  if (field === 'packaging') {
    const packaging = value as StockPackagingDto
    return packaging.seal ? `${packaging.kind}, ${packaging.seal}` : packaging.kind
  }
  if (field === 'price') {
    const price = value as { amount: string; currency?: string }
    return price.currency ? `${price.amount} ${price.currency}` : price.amount
  }
  if (field === 'approximate') {
    return 'approximate'
  }
  if (field === 'condition') {
    return STOCK_CONDITION_LABELS[value as StockConditionDto]
  }
  const text = String(value)
  return [...text].length > 80 ? `${[...text].slice(0, 79).join('')}…` : text
}

/**
 * The mode each stock field would have once saved: the edit's where the operator changed it,
 * else the lot's own. Only an inherited field shows the batch default.
 */
export function stockFieldModes(
  edits: StockEdits,
  batch: CaptureSnapshotDto,
  lotId: string,
): Record<LotStockField, string> {
  const own = lotStockSelections(batch.stock, lotId)
  const draft = stockDraftWith(draftOf(own), edits)
  const modes = {} as Record<LotStockField, string>
  for (const field of LOT_STOCK_FIELDS) {
    const sent = field in edits.bases ? fieldSelection(field, draft) : { selection: own[field] }
    modes[field] = 'selection' in sent ? sent.selection.mode : 'set'
  }
  return modes
}

/** The patch that empties a stock field's editor fields, so it saves as inherited. */
export function emptiedStockField(field: LotStockField): Partial<StockDraft> {
  const patch: Partial<StockDraft> = {}
  for (const item of draftFieldsOf(field)) {
    Object.assign(patch, { [item]: item === 'approximate' ? false : '' })
  }
  return patch
}

/** A stock field saved since its edit began, and what it holds now. */
export type StockConflict<F extends string = LotStockField> = { field: F; now: string }

/**
 * The edited stock fields whose saved value is no longer the one their edit began from. Each needs
 * the operator to keep their value or take the saved one before the edits can be sent.
 */
export function stockConflicts(
  edits: StockEdits,
  batch: CaptureSnapshotDto,
  lotId: string,
): StockConflict[] {
  const own = lotStockSelections(batch.stock, lotId)
  return (Object.entries(edits.bases) as [LotStockField, Selection][])
    .filter(([field, base]) => !sameSelection(base, own[field]))
    .map(([field]) => ({ field, now: stockSelectionText(field, own[field]) }))
}

/** Keeps the operator's value for a changed field, now edited from the value saved there. */
export function keepStockEdit(
  edits: StockEdits,
  batch: CaptureSnapshotDto,
  lotId: string,
  field: LotStockField,
): StockEdits {
  const own = lotStockSelections(batch.stock, lotId)
  return { values: edits.values, bases: { ...edits.bases, [field]: own[field] } }
}

/** Drops the operator's edit of a changed field, so the editor shows the value saved there. */
export function takeSavedStock(edits: StockEdits, field: LotStockField) {
  return withoutField(edits, field)
}

/**
 * The lot edit for the stock fields the operator changed, each with the value it was edited from,
 * or the first problem the server would refuse it for. Only edited fields are sent, so a value
 * saved meanwhile in another field is kept. An emptied field goes back to the batch default, or to
 * none where there is no default.
 */
export function stockChange(
  batch: CaptureSnapshotDto,
  lotId: string,
  edits: StockEdits,
): { stock: CaptureLotStockEditDto } | { problem: string } {
  if (stockConflicts(edits, batch, lotId).length) {
    return { problem: CHANGED_SINCE }
  }
  const draft = stockDraftWith(stockDraft(batch, lotId), edits)
  const values = stockSelections(batch, draft)
  if ('problem' in values) {
    return values
  }
  const stock: Record<string, unknown> = {}
  for (const field of Object.keys(edits.bases) as LotStockField[]) {
    stock[field] = values.stock[field]
  }
  return { stock: { ...stock, base: edits.bases } as CaptureLotStockEditDto }
}

export const CHANGED_SINCE =
  'Some details were saved since you started editing them. Keep your value or take the new one for each.'

type FieldSelection = { selection: Selection } | { problem: string }

/** One stock field of a draft as the selection the server would store, or why it won't. */
function fieldSelection(field: LotStockField, draft: StockDraft): FieldSelection {
  const set = (value: unknown) => ({ selection: { mode: 'set', value } })

  const inherit = { selection: INHERIT }
  if (field === 'batch') {
    const text = draft.batch.trim()
    const problem = batchProblem(text)
    return problem ? { problem } : text ? set(text) : inherit
  }
  if (field === 'tags') {
    const tags = storedTags(draft.tags)
    return 'problem' in tags ? tags : tags.tags.length ? set(tags.tags) : inherit
  }
  if (field === 'packaging') {
    const packaging = storedPackaging(draft.packaging, draft.seal)
    return 'problem' in packaging
      ? packaging
      : packaging.packaging
        ? set(packaging.packaging)
        : inherit
  }
  if (field === 'condition') {
    return draft.condition ? set(draft.condition) : inherit
  }
  if (field === 'notes') {
    return draft.notes.trim() ? set(draft.notes) : inherit
  }
  if (field === 'approximate') {
    return draft.approximate ? set(true) : inherit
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
  return amount
    ? set({ amount: canonicalAmount(amount), ...(currency ? { currency } : {}) })
    : inherit
}

/** Every field of a draft as the selection the server would store, or why it won't. */
function stockSelections(
  batch: CaptureSnapshotDto,
  draft: StockDraft,
): { stock: Required<CaptureLotStockDto> } | { problem: string } {
  const stock: Record<string, Selection> = {}
  for (const field of LOT_STOCK_FIELDS) {
    const result = fieldSelection(field, draft)
    if ('problem' in result) {
      return result
    }
    stock[field] = result.selection
  }
  if (draft.price.trim() && !draft.currency.trim() && !stockDefaultHints(batch).currency) {
    return {
      problem: 'Add a currency for the unit price, or set a default currency in Batch settings.',
    }
  }
  return { stock: stock as Required<CaptureLotStockDto> }
}
