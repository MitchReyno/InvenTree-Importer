import { Type, type Static } from '@sinclair/typebox'
import { Id } from './scalars.ts'
import {
  CAPTURE_NOTE_MAX_CHARACTERS,
  captureTags,
  inheritable,
  object,
  selection,
  tagKey,
} from './capture-primitives.ts'

/** InvenTree's StockItem.batch column. */
export const STOCK_BATCH_MAX_CHARACTERS = 100
/** InvenTree's StockItem.packaging column; the seal is written into it. */
export const STOCK_PACKAGING_MAX_CHARACTERS = 50

export const SEAL_STATES = [
  'sealed',
  'unsealed',
  'resealed',
  'opened',
  'partially opened',
  'damaged',
] as const
export const STOCK_CONDITIONS = ['ok', 'unopened', 'attention', 'damaged', 'quarantined'] as const

/** The InvenTree stock status each condition is added with, as the CLI maps them. */
export const STOCK_CONDITION_STATUS = {
  ok: { code: 10, label: 'OK' },
  unopened: { code: 50, label: 'Attention needed' },
  attention: { code: 50, label: 'Attention needed' },
  damaged: { code: 55, label: 'Damaged' },
  quarantined: { code: 75, label: 'Quarantined' },
} as const

const singleLine = '^[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f][^\\x00-\\x1f\\x7f]*$'

export const StockBatch = Type.String({
  minLength: 1,
  maxLength: STOCK_BATCH_MAX_CHARACTERS,
  pattern: singleLine,
})
export const StockTags = captureTags
export const SealState = Type.Union(SEAL_STATES.map((state) => Type.Literal(state)))
export const StockPackaging = object({
  kind: Type.String({
    minLength: 1,
    maxLength: STOCK_PACKAGING_MAX_CHARACTERS,
    pattern: singleLine,
  }),
  seal: Type.Optional(SealState),
})
export const StockCondition = Type.Union(STOCK_CONDITIONS.map((value) => Type.Literal(value)))
export const StockNotes = Type.String({
  minLength: 1,
  maxLength: CAPTURE_NOTE_MAX_CHARACTERS,
  pattern: '[^\\s]',
})
export const StockCurrency = Type.String({ pattern: '^[A-Z]{3}$' })
/** InvenTree keeps a price to this many decimal places and rounds a finer one. */
export const STOCK_PRICE_DECIMALS = 6
/**
 * A decimal amount, zero included as the CLI allows. It may carry trailing zeros, which the server
 * drops, and be finer than InvenTree keeps, so the server refuses it by name (`price_too_precise`)
 * rather than as a malformed edit.
 */
export const StockAmount = Type.String({ pattern: '^(0|[1-9][0-9]{0,12})(\\.[0-9]{1,18})?$' })
/** A unit price; with no currency of its own it takes the batch default currency. */
export const StockPrice = object({ amount: StockAmount, currency: Type.Optional(StockCurrency) })
export const StockApproximate = Type.Literal(true)

/**
 * What a lot's stock item is added with besides Part, quantity and location: the operator's own
 * selections, kept with history like quantity; agents and context only propose them. An omitted
 * field inherits, and in an edit is left unchanged.
 */
export const CaptureLotStock = object({
  batch: Type.Optional(inheritable(StockBatch)),
  tags: Type.Optional(inheritable(StockTags)),
  packaging: Type.Optional(inheritable(StockPackaging)),
  condition: Type.Optional(inheritable(StockCondition)),
  notes: Type.Optional(inheritable(StockNotes)),
  price: Type.Optional(inheritable(StockPrice)),
  approximate: Type.Optional(inheritable(StockApproximate)),
})

/**
 * A lot edit's stock details: the fields it names, each replacing the lot's own; `add_tags` adds
 * to the tags the lot holds when the edit applies, so a Confirm can't drop a tag added since.
 */
export const CaptureLotStockEdit = object({
  ...CaptureLotStock.properties,
  add_tags: Type.Optional(StockTags),
})

/**
 * The batch's stock detail defaults; a default cannot inherit. In a `defaults` edit an omitted one
 * is unchanged; in Batch settings, which sends them all, an omitted one is unset.
 */
export const CaptureStockDefaults = object({
  batch: Type.Optional(selection(StockBatch)),
  tags: Type.Optional(selection(StockTags)),
  packaging: Type.Optional(selection(StockPackaging)),
  currency: Type.Optional(selection(StockCurrency)),
})

/** Every stock detail selection of a batch; absent from a snapshot that has none. */
export const CaptureStockDetails = object({
  defaults: CaptureStockDefaults,
  /** Lots with at least one selection, by lot ID. */
  lots: Type.Array(object({ lot_id: Id, ...CaptureLotStock.properties }), { maxItems: 100 }),
})

export const captureStockSchemas = {
  StockPackaging,
  StockPrice,
  CaptureLotStock,
  CaptureLotStockEdit,
  CaptureStockDefaults,
  CaptureStockDetails,
}

export type StockPackagingDto = Static<typeof StockPackaging>
export type StockConditionDto = Static<typeof StockCondition>
export type StockPriceDto = Static<typeof StockPrice>
export type CaptureLotStockDto = Static<typeof CaptureLotStock>
export type CaptureLotStockEditDto = Static<typeof CaptureLotStockEdit>
export type CaptureStockDefaultsDto = Static<typeof CaptureStockDefaults>
export type CaptureStockDetailsDto = Static<typeof CaptureStockDetails>

/** A stock detail the server refuses; `lotId` names the lot it concerns, when one does. */
export class StockDetailError extends Error {
  readonly code: string
  readonly lotId: string | undefined

  constructor(code: string, lotId?: string) {
    super(code)
    this.code = code
    this.lotId = lotId
  }
}

/** `NSN`, then an optional `:`, `#` or `-`, then the number; any spacing. */
const NSN_TAG = /^nsn\s*[:#-]?\s*(.*)$/iu
const NSN_DIGITS = 13

/**
 * A tag as it is stored: trimmed, and an NSN as `nsn:dddd-dd-ddd-dddd` from any spelling of its
 * 13 digits. A tag that starts like an NSN but isn't one is refused rather than kept as typed.
 */
export function normaliseStockTag(tag: string) {
  const text = tag.trim()
  const nsn = NSN_TAG.exec(text)
  // `nsnfoo` is a word, not an NSN: an NSN tag has a separator or starts its number at once.
  const looksLikeNsn = nsn !== null && (text.length === 3 || /^nsn[\s:#\-\d]/iu.test(text))
  if (!looksLikeNsn) {
    return text
  }
  const rest = nsn[1]
  if (!/^[\d\s-]*$/u.test(rest)) {
    throw new StockDetailError('nsn_invalid')
  }
  const digits = rest.replace(/\D/gu, '')
  if (digits.length !== NSN_DIGITS) {
    throw new StockDetailError('nsn_invalid')
  }
  return `nsn:${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 9)}-${digits.slice(9)}`
}

/** Tags normalised, dropping case-insensitive duplicates and keeping the first spelling. */
export function mergeStockTags(...lists: readonly (readonly string[])[]) {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const tag of lists.flat()) {
    const normal = normaliseStockTag(tag)
    const key = tagKey(normal)
    if (normal && !seen.has(key)) {
      seen.add(key)
      merged.push(normal)
    }
  }
  return merged
}

export function normaliseStockTags(tags: readonly string[]) {
  return mergeStockTags(tags)
}

/** An amount as it is stored: trailing fractional zeros dropped, so `1.50` is `1.5`. */
export function canonicalAmount(amount: string) {
  return amount.includes('.') ? amount.replace(/0+$/u, '').replace(/\.$/u, '') : amount
}

/** Whether InvenTree stores the amount as given rather than rounding it. */
export function priceFits(amount: string) {
  return (canonicalAmount(amount).split('.')[1] ?? '').length <= STOCK_PRICE_DECIMALS
}

/** The most tags a lot's own or default tags hold, as `captureTags` bounds them. */
export const STOCK_TAGS_MAX = 32
export const STOCK_TAG_MAX_CHARACTERS = 100

/** The packaging as InvenTree's packaging field holds it. */
export function packagingText(packaging: StockPackagingDto) {
  return packaging.seal ? `${packaging.kind}, ${packaging.seal}` : packaging.kind
}

export function packagingFits(packaging: StockPackagingDto) {
  return [...packagingText(packaging)].length <= STOCK_PACKAGING_MAX_CHARACTERS
}

/**
 * Words that place a free-text condition, checked in order: a quarantine or damage outranks
 * wear, and wear outranks a sealed or new look.
 */
const CONDITION_KEYWORDS: readonly [StockConditionDto, RegExp][] = [
  ['quarantined', /\bquarantin/u],
  ['damaged', /\b(damag|broken|crack|bent|crush|corrod|rust|burnt|burned|snapped)/u],
  [
    'attention',
    /\b(used|opened|unsealed|resealed|worn|dirty|scratch|faded|oxidi[sz]|tarnish|stain|pulled|salvag|refurb)/u,
  ],
  ['unopened', /\b(unopened|sealed|factory|unused|new old stock|nos|new)\b/u],
  ['ok', /\b(good|ok|okay|fine|excellent|clean|working|intact|mint)\b/u],
]

/** The nearest of the five conditions to a free-text one, or null when no keyword places it. */
export function conditionFromText(text: string): StockConditionDto | null {
  const lower = text.toLowerCase()
  for (const [condition, keywords] of CONDITION_KEYWORDS) {
    if (keywords.test(lower)) {
      return condition
    }
  }
  return null
}

const HEADING = '###'

function bullets(items: readonly string[]) {
  return items
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => `- ${item.replace(/\n/gu, '\n  ')}`)
    .join('\n')
}

/** Indented rather than fenced, as the CLI writes it, so InvenTree's sanitiser keeps it intact. */
function codeBlock(lines: readonly string[]) {
  return lines.map((line) => (line.trim() ? `    ${line}` : '')).join('\n')
}

/**
 * Stock notes as the CLI renders them (`notes.py` STOCK_SECTIONS): this stock's own notes as
 * bullets, then each observation's markings verbatim, separated by a blank line. Null when empty.
 */
export function renderStockNotes(input: {
  stock: readonly string[]
  markings: readonly (readonly string[])[]
}) {
  const blocks: string[] = []
  const stock = bullets(input.stock)
  if (stock) {
    blocks.push(`${HEADING} This stock\n\n${stock}`)
  }
  const marked = input.markings.filter((lines) => lines.some((line) => line.trim()))
  if (marked.length) {
    const lines = marked.flatMap((group, index) => (index === 0 ? [...group] : ['', ...group]))
    blocks.push(`${HEADING} Markings\n\n${codeBlock(lines)}`)
  }
  return blocks.length ? blocks.join('\n\n') : null
}

type LotEntry = CaptureStockDetailsDto['lots'][number]
type Inheritable<T> =
  { mode: 'unset' | 'unknown' | 'clear' | 'inherit' } | { mode: 'set'; value: T }
type Selected<T> = { mode: 'unset' | 'unknown' | 'clear' } | { mode: 'set'; value: T }

const INHERIT = { mode: 'inherit' } as const
const UNSET = { mode: 'unset' } as const

/** A lot's own selections, every field present; an absent one inherits. */
export function lotStockSelections(details: CaptureStockDetailsDto | undefined, lotId: string) {
  const entry: Partial<LotEntry> = details?.lots.find((item) => item.lot_id === lotId) ?? {}
  return {
    batch: entry.batch ?? INHERIT,
    tags: entry.tags ?? INHERIT,
    packaging: entry.packaging ?? INHERIT,
    condition: entry.condition ?? INHERIT,
    notes: entry.notes ?? INHERIT,
    price: entry.price ?? INHERIT,
    approximate: entry.approximate ?? INHERIT,
  } satisfies Required<Omit<LotEntry, 'lot_id'>>
}

/** The batch defaults, every field present; an absent one is unset. */
export function stockDefaults(details: CaptureStockDetailsDto | undefined) {
  const defaults = details?.defaults ?? {}
  return {
    batch: defaults.batch ?? UNSET,
    tags: defaults.tags ?? UNSET,
    packaging: defaults.packaging ?? UNSET,
    currency: defaults.currency ?? UNSET,
  } satisfies Required<CaptureStockDefaultsDto>
}

function resolve<T>(own: Inheritable<T>, fallback: Selected<T> | undefined): T | null {
  if (own.mode === 'set') {
    return own.value
  }
  if (own.mode === 'inherit' && fallback?.mode === 'set') {
    return fallback.value
  }
  return null
}

/** What a lot's stock item would be added with, from its selections and the batch defaults. */
export interface EffectiveStock {
  batch: string | null
  tags: string[]
  packaging: StockPackagingDto | null
  condition: StockConditionDto | null
  notes: string | null
  price: { amount: string; currency: string | null } | null
  approximate: boolean
}

export function effectiveLotStock(
  details: CaptureStockDetailsDto | undefined,
  lotId: string,
): EffectiveStock {
  const own = lotStockSelections(details, lotId)
  const defaults = stockDefaults(details)
  // Lot tags add to the default tags; a lot that clears or doesn't know its tags has none.
  const tagsFollowDefault = own.tags.mode === 'inherit' || own.tags.mode === 'set'
  const defaultTags = tagsFollowDefault && defaults.tags.mode === 'set' ? defaults.tags.value : []
  const lotTags = own.tags.mode === 'set' ? own.tags.value : []
  const price = resolve(own.price, undefined)
  const currency = defaults.currency.mode === 'set' ? defaults.currency.value : null
  return {
    batch: resolve(own.batch, defaults.batch),
    tags: mergeStockTags(defaultTags, lotTags),
    packaging: resolve(own.packaging, defaults.packaging),
    condition: resolve(own.condition, undefined),
    notes: resolve(own.notes, undefined),
    price: price ? { amount: price.amount, currency: price.currency ?? currency } : null,
    approximate: own.approximate.mode === 'set',
  }
}

/**
 * The first lot whose set price resolves no currency, which the server refuses to retain. A
 * retired lot is never added, so its price doesn't count.
 */
export function stockCurrencyRefusal(
  details: CaptureStockDetailsDto | undefined,
  retired: ReadonlySet<string> = new Set(),
) {
  for (const lot of details?.lots ?? []) {
    if (retired.has(lot.lot_id)) {
      continue
    }
    const price = effectiveLotStock(details, lot.lot_id).price
    if (price && price.currency === null) {
      return { code: 'price_currency_required', lotId: lot.lot_id }
    }
  }
  return null
}
