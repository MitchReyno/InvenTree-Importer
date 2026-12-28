import {
  APPROXIMATE_NOTE,
  LOT_STOCK_FIELDS,
  STOCK_ITEM_NOTES_MAX_CHARACTERS,
  STOCK_CONDITION_STATUS,
  STOCK_TAGS_MAX,
  canonicalAmount,
  effectiveLotStock,
  lotStockSelections,
  packagingText,
  type AgentStock,
  type CaptureStockDetailsDto,
  type ManualIssueDto,
  type ManualStockDetailsDto,
} from '@invimport/contracts'
import { stockDetailsAdmitted } from '#/execution/effects/effects-capability.ts'
import type { StockLineDetails } from '#/execution/effects/stock-line-details.ts'
import { noteWouldChange } from '#/inventory/note-html.ts'
import { readsAsHtml, storedText } from '#/inventory/stored-text.ts'
import { approvedTagNamesValid } from '#/inventory/tags.ts'
import { issue } from './issue.ts'

/** What a lot's stock item is added with, and what stops it being added so. */
export interface LotStockDetails {
  /** Absent for a lot with no detail and none left undecided. */
  details: ManualStockDetailsDto | undefined
  /** The lot's packaging names a kind and a seal, which a `NOS` item needs. */
  sealed: boolean
  /** The lot has a price and no currency, its own or the batch's. */
  currencyMissing: boolean
}

function notesText(notes: string | null, approximate: boolean) {
  const own = notes === null ? '' : storedText(notes, true)
  return [...(approximate ? [APPROXIMATE_NOTE] : []), ...(own ? [own] : [])].join('\n\n')
}

/**
 * The operator's own selections and the batch defaults, then the agent facts the lot accepted for
 * details nobody set. A detail left undecided is named in `not_set`, never written.
 */
export function lotStockDetails(
  stock: CaptureStockDetailsDto | undefined,
  lotId: string,
  agent: AgentStock | undefined,
): LotStockDetails {
  const own = lotStockSelections(stock, lotId)
  const effective = effectiveLotStock(stock, lotId)
  const batch = storedText(effective.batch ?? agent?.batch ?? '')
  const packaging = effective.packaging ?? agent?.packaging ?? null
  const packed = packaging ? storedText(packagingText(packaging)) : ''
  const condition = effective.condition ?? agent?.condition
  const notes = notesText(effective.notes, effective.approximate)
  const { price, tags } = effective

  const details: ManualStockDetailsDto = {
    ...(batch ? { batch } : {}),
    ...(packed ? { packaging: packed } : {}),
    ...(condition ? { condition } : {}),
    ...(notes ? { notes } : {}),
    ...(price?.currency
      ? { price: { amount: canonicalAmount(price.amount), currency: price.currency } }
      : {}),
    ...(tags.length ? { tags } : {}),
  }
  const undecided = LOT_STOCK_FIELDS.filter((field) => own[field].mode === 'unknown')
  const all = { ...details, ...(undecided.length ? { not_set: undecided } : {}) }
  return {
    details: Object.keys(all).length ? all : undefined,
    sealed: Boolean(packaging?.kind && packaging.seal),
    currencyMissing: price !== null && price.currency === null,
  }
}

/** What the lot's review binds: every value written, and nothing for a lot that writes none. */
export function reviewedStockDetails(details: ManualStockDetailsDto | undefined) {
  if (!details) {
    return undefined
  }
  const { not_set: _undecided, ...written } = details
  return Object.keys(written).length ? written : undefined
}

/** A `/5` stock line's `details` and `tags`, as the plan seals them. */
export function plannedStockDetails(details: ManualStockDetailsDto | undefined): {
  details: StockLineDetails
  tags: string[]
} {
  const { batch, packaging, condition, notes, price, tags } = details ?? {}
  return {
    details: {
      ...(batch ? { batch } : {}),
      ...(packaging ? { packaging } : {}),
      ...(condition ? { status: String(STOCK_CONDITION_STATUS[condition].code) } : {}),
      ...(notes ? { notes } : {}),
      ...(price ? { purchase_price: price.amount, purchase_price_currency: price.currency } : {}),
    },
    tags: tags ?? [],
  }
}

/** The CLI's names for new old stock, whose packaging must say what it is and how it is sealed. */
const NEW_OLD_STOCK: ReadonlySet<string> = new Set(['nos', 'new old stock'])

/** Issue messages hold 256 characters, so a long tag list is shortened to fit. */
function listed(tags: readonly string[]) {
  const text = [...tags.join(', ')]
  return text.length > 120 ? `${text.slice(0, 119).join('')}…` : text.join('')
}

/** What stops one lot's stock being added with its details on this deployment. */
export function stockDetailIssues(
  lotId: string,
  { details, sealed, currencyMissing }: LotStockDetails,
  capability: string | undefined,
): ManualIssueDto[] {
  const written = reviewedStockDetails(details)
  if ((written || currencyMissing) && !stockDetailsAdmitted(capability)) {
    return [
      issue(
        'stock_details_unavailable',
        'This deployment can’t add stock with its stock details or tags yet. Clear them on this lot’s stock record or in Batch settings, or keep the lot for later.',
        lotId,
      ),
    ]
  }
  const issues: ManualIssueDto[] = []
  const tags = details?.tags ?? []
  if (tags.some((tag) => NEW_OLD_STOCK.has(tag.toLowerCase())) && !sealed) {
    issues.push(
      issue(
        'nos_packaging_required',
        'This lot is tagged as new old stock. Set its packaging, with both a kind and a seal, or remove the tag.',
        lotId,
      ),
    )
  }
  const over = tags.slice(STOCK_TAGS_MAX)
  if (over.length) {
    issues.push(
      issue(
        'stock_tags_limit',
        `A stock item takes ${STOCK_TAGS_MAX} tags; this lot has ${tags.length} with the batch’s default tags. Over the limit: ${listed(over)}.`,
        lotId,
      ),
    )
  } else if (!approvedTagNamesValid(tags)) {
    issues.push(
      issue(
        'stock_tag_unsupported',
        'One of this lot’s tags holds a line break or another control character. Remove it and type it again.',
        lotId,
      ),
    )
  }
  // Only a tab, which becomes four spaces, can take notes past the length Capture holds them to.
  if ([...(details?.notes ?? '')].length > STOCK_ITEM_NOTES_MAX_CHARACTERS) {
    issues.push(
      issue(
        'stock_notes_too_long',
        'This lot’s stock notes are too long once their tabs become spaces. Shorten them on its stock record.',
        lotId,
      ),
    )
  }
  const html = [
    ...(readsAsHtml(details?.batch ?? '') ? ['stock batch'] : []),
    ...(readsAsHtml(details?.packaging ?? '') ? ['packaging'] : []),
  ]
  if (html.length) {
    issues.push(
      issue(
        'stock_text_unsupported',
        `InvenTree would refuse this lot’s ${html.join(' and ')} as HTML. Put a space after each “<” and “&”, and write a character like “°” instead of its code. In a link, remove the part with the “&”.`,
        lotId,
      ),
    )
  }
  if (noteWouldChange(details?.notes ?? '')) {
    issues.push(
      issue(
        'stock_text_unsupported',
        'InvenTree would remove the word “expression” and the bracket after it from this lot’s stock notes. Put another word or character between them.',
        lotId,
      ),
    )
  }
  if (currencyMissing) {
    issues.push(
      issue(
        'price_currency_required',
        'This lot has a unit price with no currency. Choose one on its stock record or in Batch settings.',
        lotId,
      ),
    )
  }
  return issues
}
