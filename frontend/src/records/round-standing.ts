import {
  alreadyAdded,
  type BatchRecordDto,
  type LotRoundDto,
  type PlannedRoundDto,
} from '@invimport/contracts'
import { beforeAgain, onceNeeded, sentenceCase, whyNotMade } from '#/changes/round-words'
import type { StepKind } from '#/changes/round-words'
import type { Found, Standing } from './change-standing'
import type { PartChange } from './part-lots'

type Fill = NonNullable<BatchRecordDto['fills']>[number]

/** What a fill or a change is to its step, and the words for what a round did with it. */
interface ItemWords {
  step: StepKind
  /** The pill's verb: “Changed in round 2”, or “Not changed in round 2”. */
  done: string
  /** The sentence's verb: “Round 2 set 5%.” */
  did: string
  send: string
  /** Names what has no value of its own. */
  it: string
  /** What to give instead of one InvenTree refused, where the page has a field for it. */
  instead?: string
  /** What the next round does with one kept as found, for a file, which nothing here confirms. */
  keptNext?: string | null
  /** The way on for one that is gone and can't be confirmed again here. */
  goneNext?: string
}

const CHANGES: Record<PartChange['kind'], ItemWords> = {
  parameter: {
    step: 'parameter_change',
    done: 'Changed',
    did: 'set',
    send: 'set',
    it: 'the value',
    instead: 'Confirm another value',
  },
  manufacturer_part: {
    step: 'add_manufacturer_part',
    done: 'Added',
    did: 'added',
    send: 'add',
    it: 'the manufacturer part',
    instead: 'Choose another',
  },
  supplier_part: {
    step: 'add_supplier_part',
    done: 'Added',
    did: 'added',
    send: 'add',
    it: 'the supplier part',
    instead: 'Choose another',
  },
}

const FILLS: Record<Fill['kind'], ItemWords> = {
  parameter: {
    step: 'parameter_fill',
    done: 'Filled',
    did: 'set',
    send: 'set',
    it: 'the value',
    instead: 'Confirm another value',
    goneNext: 'Check Match again, then confirm it again.',
  },
  part_image: {
    step: 'part_image',
    done: 'Set',
    did: 'set',
    send: 'set',
    it: 'the image',
    // A Part with no image is given the one its lots confirm, whatever became of an earlier one.
    keptNext: 'The next round sets one while the Part has none.',
    goneNext: 'The next round sets it again.',
  },
  datasheet: {
    step: 'datasheet_fill',
    done: 'Added',
    did: 'added',
    send: 'add',
    it: 'the datasheet',
    // A kept file stays the lot's own, so no round sends it again.
    keptNext: null,
    // A selected PDF is added to a Part with no datasheet, whatever became of an earlier one.
    goneNext: 'The next round adds it again unless the Part has another by then.',
  },
}

const ON_THE_PART = 'Change it on the Part in InvenTree.'
const REREAD = 'Preparing checks InvenTree again.'

/** One fill or change, with what the page knows of it, in one shape for both. */
interface Item {
  words: ItemWords
  round: PlannedRoundDto | undefined
  claim: LotRoundDto | undefined
  /** Confirmed for each lot alone, so a sentence can speak of “this lot”. */
  ofLot: boolean
  /** The value confirmed now. */
  value: string | undefined
}

/** The round that says what became of it, unless the operator has confirmed something since. */
function deciding({ round, value }: Item) {
  const same = round?.planned === undefined || value === undefined || round.planned === value
  return round && !round.confirmed_since && same ? round : undefined
}

const nameOf = (round: { round_number: string }) => `Round ${round.round_number}`

const inRound = (round: { round_number: string }) => `round ${round.round_number}`

const standing = (
  tone: Standing['tone'],
  pill: string,
  text: string | null = null,
  round?: Standing['round'],
): Standing => ({ tone, pill, text, moved: false, ...(round ? { round } : {}) })

/** Why its lots can send nothing now, as the end of a sentence. */
function takenUp({ claim, ofLot }: Item) {
  if (!ofLot) {
    return 'every lot it could go with is in a round already'
  }
  return alreadyAdded(claim!) ? 'this lot is already added' : `${inRound(claim!)} has this lot`
}

/** The way on for a lot that can send nothing: none while its round may still give it back. */
const byHand = ({ claim }: Item) => (alreadyAdded(claim!) ? ` ${ON_THE_PART}` : '')

function notSendable(item: Item): Standing {
  const { claim, ofLot } = item
  if (!ofLot) {
    return standing('warn', 'Can’t be sent now', `${sentenceCase(takenUp(item))}.${byHand(item)}`)
  }
  const text = alreadyAdded(claim!)
    ? `${nameOf(claim!)} already added this lot. ${ON_THE_PART}`
    : `${nameOf(claim!)} has this lot, so nothing more can be sent from it now.`
  return standing('warn', 'Can’t be sent from this lot', text, claim)
}

/** What a round that never made it says, up to what can be done now. */
function whyNot({ words }: Item, round: PlannedRoundDto) {
  return round.rejected
    ? `InvenTree refused ${round.planned ?? words.it}`
    : sentenceCase(whyNotMade({ ...round, kind: words.step }))
}

/** Settings of the Part itself that keep this page's fields off until they are changed there. */
const PART_SETTINGS: ReadonlySet<PlannedRoundDto['conflict']> = new Set([
  'part_locked',
  'part_not_purchaseable',
])

interface Field {
  /**
   * This page's field for it is on, which it isn't until InvenTree has been read, nor on a Part that
   * takes no change.
   */
  editable: boolean
  /** InvenTree was read here, and the Part takes the change. */
  open: boolean
}

/** What to do before the lot is prepared again. */
function nextFor({ words }: Item, round: PlannedRoundDto, { editable, open }: Field) {
  const { rejected, conflict } = round
  if (rejected || conflict === 'parameter_value_refused' || conflict === 'company_role_missing') {
    const again = 'prepare again if you fixed it there.'
    const instead = conflict === 'company_role_missing' ? 'Choose another company' : words.instead
    return editable && instead ? `${instead}, or ${again}` : sentenceCase(again)
  }
  if (open && PART_SETTINGS.has(conflict)) {
    return 'Prepare again.'
  }
  const advice = beforeAgain({ ...round, kind: words.step })
  if (advice && !advice.place) {
    return round.conflict === 'create_not_made'
      ? `Prepare again to ${words.send} ${round.planned ?? 'it'}.`
      : advice.text
  }
  if (round.ruled_out_by) {
    return onceNeeded(round.ruled_out_by.conflict === 'record_kept_as_found').text
  }
  return advice ? REREAD : null
}

/** Shared by fills and changes: what is known before InvenTree is looked at. */
function settledStanding(item: Item, round: PlannedRoundDto): Standing | null {
  const { words } = item
  const what = round.planned ?? words.it
  switch (round.outcome) {
    case 'unknown':
      return standing(
        'warn',
        `Not known in ${inRound(round)}`,
        `It isn’t known yet whether ${inRound(round)} ${words.did} ${what}. That round shows what can settle it.`,
        round,
      )
    case 'waiting':
      return standing(
        'neutral',
        `Waiting in ${inRound(round)}`,
        `${nameOf(round)} can still ${words.send} ${what}.`,
        round,
      )
    case 'not_made':
      return item.claim
        ? standing(
            'warn',
            `Not ${words.done.toLowerCase()} in ${inRound(round)}`,
            `${whyNot(item, round)}, and ${takenUp(item)}.${byHand(item)}`,
            item.claim,
          )
        : null
    case 'kept':
      return item.claim ? standing('neutral', `Kept as found in ${inRound(round)}`) : null
    case 'made':
    case 'gone':
      return null
  }
}

/** A round never made it, and its lot can be prepared again over what InvenTree has now. */
function notMade(
  item: Item,
  round: PlannedRoundDto,
  found: Found | null,
  editable = true,
): Standing {
  const pill = `Not ${item.words.done.toLowerCase()} in ${inRound(round)}`
  const why = whyNot(item, round)
  if (found?.kind === 'moved') {
    return { ...standing('warn', pill, `${why}. ${found.text}`), moved: true }
  }
  const next = nextFor(item, round, { editable, open: found !== null })
  return standing('warn', pill, `${why}.${next ? ` ${next}` : ''}`)
}

function kept({ words }: Item, round: PlannedRoundDto, found: Found | null): Standing {
  const pill = `Kept as found in ${inRound(round)}`
  if (found?.kind === 'moved') {
    return { ...standing('warn', pill, found.text), moved: true }
  }
  if (words.keptNext !== undefined) {
    return standing('neutral', pill, words.keptNext)
  }
  return standing(
    'warn',
    pill,
    `The next round sends ${round.planned ?? 'it'} again while InvenTree doesn’t have it. Clear it if you don’t want that.`,
  )
}

/** A round made it and InvenTree has something else, or nothing, now. */
function undone(item: Item, round: PlannedRoundDto, found: Found): Standing {
  const what = round.planned ?? item.words.it
  const did = `${nameOf(round)} ${item.words.did} ${what}`
  const has = 'has' in found ? found.has : undefined
  const now = has ? `${did}. InvenTree now has ${has}.` : `${did}, and InvenTree no longer has it.`

  const as = (text: string, more: Partial<Standing> = {}): Standing => ({
    ...standing('warn', 'Undone in InvenTree', text, round),
    ...more,
  })

  if (item.claim) {
    return as(`${now}${byHand(item)}`)
  }
  if (found.kind === 'moved' && !found.confirmable) {
    // Another number from the company is named by what was found; a value is only gone.
    const isValue = item.words.step === 'parameter_change'
    return as(isValue ? `${now} Clear it before approving.` : `${did}. ${found.text}`, {
      moved: true,
    })
  }
  return as(`${now} Confirm ${has ? what : 'it'} again, or clear it.`, { moved: true, again: true })
}

/**
 * How a confirmed change stands once a round planned it, or once its lot can send nothing. Null
 * when neither says anything, so what InvenTree has decides alone.
 */
export function changeRound(
  change: Pick<PartChange, 'kind' | 'last_planned'>,
  { claim, value, found }: { claim: LotRoundDto | undefined; value: string; found: Found },
): Standing | null {
  const words = CHANGES[change.kind]
  const item: Item = { words, round: change.last_planned, claim, ofLot: true, value }
  const round = deciding(item)
  if (!round) {
    return claim && found.kind !== 'held' ? notSendable(item) : null
  }
  const over = round.outcome === 'not_made' || round.outcome === 'kept'
  const settled = over && found.kind === 'held' ? null : settledStanding(item, round)
  if (settled) {
    return settled
  }
  if (found.kind === 'reading' || found.kind === 'unchecked' || found.kind === 'blocked') {
    // What InvenTree has isn't known, so whether it still has what a round made isn't either.
    return round.outcome === 'not_made' ? notMade(item, round, null, false) : null
  }
  if (found.kind === 'held') {
    return round.outcome === 'made'
      ? standing('ok', `${words.done} in ${inRound(round)}`, null, round)
      : null
  }
  switch (round.outcome) {
    case 'not_made':
      return notMade(item, round, found)
    case 'kept':
      return kept(item, round, found)
    case 'made':
    case 'gone':
    case 'unknown':
    case 'waiting':
      return undone(item, round, found)
  }
}

/** How a change nobody confirmed stands: only a lot that can send nothing says anything of it. */
export function unconfirmedRound(claim: LotRoundDto | undefined, kind: PartChange['kind']) {
  return claim
    ? notSendable({
        words: CHANGES[kind],
        round: undefined,
        claim,
        ofLot: true,
        value: undefined,
      })
    : null
}

/**
 * How a fill stands once a round planned it, or once no lot can send it. Its section doesn't read
 * InvenTree, so a made one says what to do if it was taken out.
 */
export function fillRound(fill: Fill): Standing | null {
  const words = FILLS[fill.kind]
  const item: Item = {
    words,
    round: fill.last_planned,
    claim: fill.claimed_by,
    ofLot: fill.lot_id !== undefined,
    value: fill.confirmed?.value,
  }
  const round = deciding(item)
  if (!round) {
    return item.claim ? notSendable(item) : null
  }
  const settled = settledStanding(item, round)
  if (settled) {
    return settled
  }
  // Match has to find it missing again before Records can confirm it.
  const recheck = fill.state === 'needs_recheck'
  switch (round.outcome) {
    case 'not_made':
      return recheck
        ? standing(
            'warn',
            `Not ${words.done.toLowerCase()} in ${inRound(round)}`,
            `${whyNot(item, round)}. ${fill.detail}`,
          )
        : notMade(item, round, null)
    case 'kept':
      return kept(item, round, null)
    case 'gone':
      return goneFill(item, round, recheck)
    case 'made':
    case 'unknown':
    case 'waiting':
      return madeFill(item, round, recheck)
  }
}

function goneFill(item: Item, round: PlannedRoundDto, recheck: boolean): Standing {
  if (item.claim || (item.value !== undefined && !recheck)) {
    return undone(item, round, { kind: 'as_confirmed' })
  }
  const gone = `${nameOf(round)} ${item.words.did} ${round.planned ?? item.words.it}, and InvenTree no longer has it.`
  const next = item.words.goneNext
  return standing('warn', 'Undone in InvenTree', next ? `${gone} ${next}` : gone, round)
}

function madeFill(item: Item, round: PlannedRoundDto, recheck: boolean): Standing {
  const pill = `${item.words.done} in ${inRound(round)}`
  if (item.value === undefined) {
    return standing('ok', pill)
  }
  const next = item.claim
    ? alreadyAdded(item.claim) && 'change it on the Part there'
    : recheck
      ? 'check Match again, then confirm it again'
      : 'confirm it again'
  return {
    ...standing(
      'ok',
      pill,
      next
        ? `${nameOf(round)} set ${round.planned}. If it’s been taken out in InvenTree since, ${next}.`
        : null,
      round,
    ),
    ...(!item.claim && !recheck ? { again: true as const } : {}),
  }
}
