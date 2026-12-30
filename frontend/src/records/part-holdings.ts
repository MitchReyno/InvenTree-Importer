import {
  shownSku,
  PARAMETER_VALUE_MAX_CHARACTERS,
  type ExistingPartHoldingsDto,
} from '@invimport/contracts'

export type HeldParameter = NonNullable<ExistingPartHoldingsDto['parameters']>['rows'][number]
export type HeldCompanyPart = NonNullable<
  ExistingPartHoldingsDto['manufacturer_parts']
>['rows'][number]
export type PartRole = 'manufacturer' | 'supplier'

/**
 * What a Part has of one kind, when that is known whole; otherwise why nothing can be changed, and
 * whether preparing may still find that it can: it reads InvenTree again, and only the parts from
 * the company chosen.
 */
export type Held<Row> = { rows: readonly Row[] } | { why: string; rechecked: boolean }

/** The most rows one read of a list gives (`LIST_MAX_PAGE_SIZE` in the intake server). */
const LIST_ROWS = 100

function wholeList<Row>(
  list: { rows: readonly Row[]; complete: boolean } | null,
  part: string,
  nouns: string,
): Held<Row> {
  if (list === null) {
    return {
      why: `InvenTree didn’t give ${part}’s ${nouns}, so none can be changed here.`,
      rechecked: true,
    }
  }
  if (list.complete) {
    return { rows: list.rows }
  }
  const cause =
    list.rows.length >= LIST_ROWS
      ? `${part} has more than ${LIST_ROWS} ${nouns}, and only a list of up to ${LIST_ROWS} can be checked.`
      : `InvenTree gave only some of ${part}’s ${nouns}.`
  return { why: `${cause} Change them in InvenTree.`, rechecked: false }
}

/** Why the Part itself can't be shown, before any of its lists. */
function unread({ status }: ExistingPartHoldingsDto, part: string) {
  switch (status) {
    case 'found':
      return null
    case 'not_found':
      return {
        why: `InvenTree no longer has ${part}, so nothing on it can be changed.`,
        rechecked: false,
      }
    case 'unavailable':
      return {
        why: `InvenTree couldn’t show ${part}, so nothing on it can be changed yet.`,
        rechecked: true,
      }
  }
}

/** The parameters whose values can be compared, or why none can be changed. */
export function heldParameters(
  holdings: ExistingPartHoldingsDto,
  part: string,
): Held<HeldParameter> {
  const gone = unread(holdings, part)
  if (gone) {
    return gone
  }
  if (holdings.locked) {
    return {
      why: `${part} is locked in InvenTree, which refuses changes to its parameters. Unlock it there, then read it again.`,
      rechecked: false,
    }
  }
  return wholeList(holdings.parameters, part, 'parameters')
}

/** The company parts of one role, or why none can be added. */
export function heldCompanyParts(
  holdings: ExistingPartHoldingsDto,
  role: PartRole,
  part: string,
): Held<HeldCompanyPart> {
  const gone = unread(holdings, part)
  if (gone) {
    return gone
  }
  if (holdings.purchaseable === false) {
    return {
      why: `${part} isn’t purchaseable in InvenTree, which refuses manufacturer and supplier parts of it. Mark it purchaseable there, then read it again.`,
      rechecked: false,
    }
  }
  const held =
    role === 'manufacturer'
      ? wholeList(holdings.manufacturer_parts, part, 'manufacturer parts')
      : wholeList(holdings.supplier_parts, part, 'supplier parts')
  return 'why' in held ? { ...held, rechecked: true } : held
}

/** Why a parameter's value can't be replaced, or null; the server's rule is `populatedValue`. */
export function parameterProblem(row: HeldParameter | undefined, part: string): string | null {
  if (!row) {
    return `${part} has no such parameter in InvenTree, so there is no value to change.`
  }
  if (row.data.trim() === '') {
    return 'InvenTree has no value for it now, so there is none to change.'
  }
  return [...row.data].length > PARAMETER_VALUE_MAX_CHARACTERS
    ? `Its value in InvenTree is over ${PARAMETER_VALUE_MAX_CHARACTERS} characters, so it can only be changed there.`
    : null
}

/** What the Part already has from a company: this number, another one, or nothing. */
export function heldFrom(
  rows: readonly HeldCompanyPart[],
  company: { pk: string } | { name: string | null },
  number: string,
): { kind: 'none' } | { kind: 'same' | 'other'; row: HeldCompanyPart } {
  const own = rows.filter((row) =>
    'pk' in company ? row.company_pk === company.pk : row.company === company.name,
  )
  const same = own.find((row) => row.number === number)
  if (same) {
    return { kind: 'same', row: same }
  }
  return own.length ? { kind: 'other', row: own[0] } : { kind: 'none' }
}

/** `MPN-1 from Yageo`, or the company alone when InvenTree has no number. */
export const companyPartText = ({ number, company }: HeldCompanyPart) =>
  number ? `${shownSku(number)} from ${company}` : `one without a number from ${company}`
