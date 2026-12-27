import type { LotRoundDto, RoundRefDto } from '@invimport/contracts'
import type { PillTone } from '#/components/ui'
import { NOT_APPLIED_HERE, type PartChange } from './part-lots'
import {
  companyPartText,
  heldFrom,
  parameterProblem,
  type HeldCompanyPart,
  type HeldParameter,
  type PartRole,
} from './part-holdings'
import { changeRound } from './round-standing'

/**
 * What the Part has now, against what was confirmed for it: as it was then, still being read, not to
 * be changed for a reason the section gives, not checked here for one, the same already, or
 * something else, so preparation blocks the lot until the operator looks again. `has` is the value
 * it has instead.
 */
export type Found =
  | { kind: 'as_confirmed'; has?: string }
  | { kind: 'reading' }
  | { kind: 'blocked' }
  | { kind: 'unchecked' }
  | { kind: 'held'; text: string }
  | { kind: 'moved'; pill: string; text: string; has?: string; confirmable: boolean }

const AS_CONFIRMED = { kind: 'as_confirmed' } satisfies Found
const NOTHING_LEFT = 'Nothing is left to do here.'
/** What approval still does with a manufacturer part InvenTree has (`manufacturerDatasheetScope`). */
export const MAKER_PART_USED =
  'A supplier part added with it links to it, and a datasheet chosen as its Part’s attachment goes on it if it has none.'

/** What was read of a list where nothing can be changed, and whether preparing may find it can. */
export type Blocked<Row> = { rows: readonly Row[] | null; rechecked: boolean }

/** In such a list only what InvenTree has already stands: rows it may lack can't show more. */
export function whereBlocked(
  found: Found,
  { rechecked }: Pick<Blocked<unknown>, 'rechecked'>,
): Found {
  return found.kind === 'held' ? found : { kind: rechecked ? 'unchecked' : 'blocked' }
}

/** Why InvenTree's rows aren't known at all: being read, or a read that failed or can't be made. */
export type Unread = 'reading' | 'failed' | null

/** What InvenTree has for a confirmed change, or why the page can't tell. */
export function whatFound<Row>(
  look: (rows: readonly Row[] | null) => Found,
  {
    rows,
    blocked,
    unread,
  }: { rows: readonly Row[] | null; blocked: Blocked<Row> | null; unread: Unread },
): Found {
  if (unread) {
    return { kind: unread === 'reading' ? 'reading' : 'unchecked' }
  }
  return blocked ? whereBlocked(look(blocked.rows), blocked) : look(rows)
}

/** The server's rules are `heldState` and `parameterFinding`. */
export function parameterFound(
  { value, expected }: NonNullable<PartChange['confirmed']>,
  rows: readonly HeldParameter[] | null,
  templatePk: string,
  partName: string,
): Found {
  if (!rows) {
    return AS_CONFIRMED
  }
  const row = rows.find((item) => item.template_pk === templatePk)
  if (row?.data === value) {
    return { kind: 'held', text: NOTHING_LEFT }
  }
  if (!row || parameterProblem(row, partName)) {
    return {
      kind: 'moved',
      pill: 'Needs clearing',
      text: `The confirmed ${value} can’t be applied. Clear it before approving.`,
      confirmable: false,
    }
  }
  if (row.row_pk === expected.row_pk && row.data === expected.data) {
    return { ...AS_CONFIRMED, has: row.data }
  }
  const moved =
    row.data === expected.data
      ? 'InvenTree has replaced this parameter since this was confirmed.'
      : `InvenTree now has ${row.data}, not the ${expected.data} this was confirmed over.`
  return {
    kind: 'moved',
    pill: 'Needs confirming again',
    text: `${moved} Confirm it again or clear it before approving.`,
    has: row.data,
    confirmable: true,
  }
}

/** The server's rule is `companyFact`. */
export function companyPartFound(
  /** The company chosen, as `companyIdentity` knows it. */
  company: Parameters<typeof heldFrom>[1],
  number: string,
  rows: readonly HeldCompanyPart[] | null,
  role: PartRole,
  partName: string,
): Found {
  const held = rows && heldFrom(rows, company, number)
  if (!held || held.kind === 'none') {
    return AS_CONFIRMED
  }
  if (held.kind === 'same') {
    return {
      kind: 'held',
      text:
        role === 'manufacturer'
          ? `Approval doesn’t add it again. ${MAKER_PART_USED}`
          : NOTHING_LEFT,
    }
  }
  const why = `${partName} already has ${companyPartText(held.row)}, and approval never adds another from the same company.`
  // Records takes only a manufacturer part InvenTree has already, for a supplier part to link to.
  return role === 'manufacturer' && held.row.number
    ? {
        kind: 'moved',
        pill: 'Needs choosing again',
        text: `${why} Choose that number or clear this before approving.`,
        confirmable: false,
      }
    : {
        kind: 'moved',
        pill: 'Needs clearing',
        text: `${why} Clear this before approving.`,
        confirmable: false,
      }
}

/** How a confirmed change stands: its pill and the sentence under it, always from one state. */
export interface Standing {
  tone: PillTone
  pill: string
  text: string | null
  /** Preparation blocks the lot until the change is confirmed again or cleared. */
  moved: boolean
  /** A round made it, so the same value can be confirmed again. */
  again?: true
  /** The round its sentence names. */
  round?: RoundRefDto
}

export function changeStanding(
  change: Pick<PartChange, 'kind' | 'state' | 'detail' | 'last_planned' | 'confirmed' | 'chosen'>,
  current: boolean,
  found: Found,
  /** The round that has the lot, while no other may add it. */
  claim?: LotRoundDto,
): Standing {
  if (!current) {
    return { tone: 'warn', pill: NOT_APPLIED_HERE, text: null, moved: false }
  }
  const { state, detail, confirmed, chosen } = change
  const value = confirmed?.value ?? chosen?.number ?? ''
  const round = changeRound(change, { claim, value, found })
  if (round) {
    return round
  }
  if (state !== 'ready') {
    return {
      tone: 'warn',
      pill: 'Confirmed; not applicable here yet',
      text: detail,
      moved: false,
    }
  }
  switch (found.kind) {
    case 'reading':
      return { tone: 'neutral', pill: 'Confirmed; checking InvenTree', text: null, moved: false }
    case 'blocked':
      return { tone: 'warn', pill: 'Confirmed; can’t be applied now', text: null, moved: false }
    case 'unchecked':
      return {
        tone: 'warn',
        pill: 'Confirmed; not checked here',
        text: claim ? null : 'Preparing checks InvenTree again.',
        moved: false,
      }
    case 'held':
      return { tone: 'neutral', pill: 'InvenTree has this already', text: found.text, moved: false }
    case 'moved':
      return { tone: 'warn', pill: found.pill, text: found.text, moved: true }
    case 'as_confirmed':
      return { tone: 'ok', pill: 'Confirmed', text: detail, moved: false }
  }
}
