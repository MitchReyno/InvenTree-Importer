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

/**
 * What the Part has now, against what was confirmed for it: as it was then or not read, not to be
 * changed for a reason the section gives, the same already, or something else, so preparation
 * blocks the lot until the operator looks again.
 */
export type Found =
  | { kind: 'as_confirmed' }
  | { kind: 'blocked' }
  | { kind: 'held'; text: string }
  | { kind: 'moved'; pill: string; text: string }

const AS_CONFIRMED: Found = { kind: 'as_confirmed' }
const NOTHING_LEFT = 'Nothing is left to do here.'

/** In a list where nothing can be changed: only what InvenTree has already still stands. */
export const whereBlocked = (found: Found): Found =>
  found.kind === 'held' ? found : { kind: 'blocked' }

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
    }
  }
  if (row.row_pk === expected.row_pk && row.data === expected.data) {
    return AS_CONFIRMED
  }
  const moved =
    row.data === expected.data
      ? 'InvenTree has replaced this parameter since this was confirmed.'
      : `InvenTree now has ${row.data}, not the ${expected.data} this was confirmed over.`
  return {
    kind: 'moved',
    pill: 'Needs confirming again',
    text: `${moved} Confirm it again or clear it before approving.`,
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
          ? `${NOTHING_LEFT} A supplier part added with it links to it.`
          : NOTHING_LEFT,
    }
  }
  return {
    kind: 'moved',
    pill: 'Needs choosing again',
    text: `${partName} already has ${companyPartText(held.row)}, and approval never adds another from the same company. Choose that number or clear this before approving.`,
  }
}

/** How a confirmed change stands: its pill and the sentence under it, always from one state. */
export interface Standing {
  tone: PillTone
  pill: string
  text: string | null
  /** Preparation blocks the lot until the change is confirmed again or cleared. */
  moved: boolean
}

export function changeStanding(
  { state, detail }: Pick<PartChange, 'state' | 'detail'>,
  current: boolean,
  found: Found,
): Standing {
  if (!current) {
    return { tone: 'warn', pill: NOT_APPLIED_HERE, text: null, moved: false }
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
    case 'blocked':
      return { tone: 'warn', pill: 'Confirmed; can’t be applied now', text: null, moved: false }
    case 'held':
      return { tone: 'neutral', pill: 'InvenTree has this already', text: found.text, moved: false }
    case 'moved':
      return { tone: 'warn', pill: found.pill, text: found.text, moved: true }
    case 'as_confirmed':
      return { tone: 'ok', pill: 'Confirmed', text: detail, moved: false }
  }
}
