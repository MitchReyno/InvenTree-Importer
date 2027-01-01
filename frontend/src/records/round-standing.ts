import {
  alreadyAdded,
  type BatchRecordDto,
  type LotRoundDto,
  type PlannedRoundDto,
} from '@invimport/contracts'
import { PROMISES } from '#/changes/promises'
import {
  beforeAgain,
  isThere,
  mayBeAdded,
  onceNeeded,
  sentenceCase,
  whyNotMade,
} from '#/changes/round-words'
import type { Advice, StepKind } from '#/changes/round-words'
import { both, say, type Found, type Said, type Standing } from './change-standing'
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
  /** What the next round does with a file kept as found, which nothing here confirms. */
  keptNext?: { tone: Standing['tone']; text: string }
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
    goneNext: PROMISES.matched_again(),
  },
  part_image: {
    step: 'part_image',
    done: 'Set',
    did: 'set',
    send: 'set',
    it: 'the image',
    // A Part with no image is given the one its lots confirm, whatever became of an earlier one.
    keptNext: { tone: 'neutral', text: PROMISES.image_set() },
  },
  datasheet: {
    step: 'datasheet_fill',
    done: 'Added',
    did: 'added',
    send: 'add',
    it: 'the datasheet',
    // The upload stays the lot's own, so preparing stops while InvenTree doesn't have it as sent.
    keptNext: { tone: 'warn', text: PROMISES.pdf_cleared('Lots') },
    goneNext: PROMISES.pdf_replaced(),
  },
}

/** What to do in InvenTree itself, by whether it has something there to change. */
const onThePart = (there: boolean) =>
  there ? 'Change it on the Part in InvenTree.' : 'Add it to the Part in InvenTree.'

/** One fill or change, with what the page knows of it, in one shape for both. */
interface Item {
  words: ItemWords
  round: PlannedRoundDto | undefined
  claim: LotRoundDto | undefined
  /** Confirmed for each lot alone, so a sentence can speak of “this lot”. */
  ofLot: boolean
  /** Its section says once, for the lot, that a round has it (`claimedText`). */
  claimSaid: boolean
  /** The value confirmed now. */
  value: string | undefined
}

/**
 * The round that says what became of it. Once something is confirmed since, only a round that made
 * the same value still does.
 */
function deciding({ round, value }: Item) {
  const same = round?.planned === undefined || value === undefined || round.planned === value
  const stands = round?.outcome === 'made' || !round?.confirmed_since
  return round && same && stands ? round : undefined
}

/** Read here, with nothing found that stops it. */
const AS_CONFIRMED = { kind: 'as_confirmed' } satisfies Found

const nameOf = (round: { round_number: string }) => `Round ${round.round_number}`

const inRound = (round: { round_number: string }) => `round ${round.round_number}`

const standing = (
  tone: Standing['tone'],
  pill: string,
  said: Said = say(null),
  round?: Standing['round'],
): Standing => ({ tone, pill, ...said, moved: false, ...(round ? { round } : {}) })

/** Why its lots can send nothing now, as the end of a sentence. */
function takenUp({ claim, ofLot }: Item) {
  if (!ofLot) {
    return 'every lot it could go with is in a round already'
  }
  if (mayBeAdded(claim!)) {
    return 'this lot may be in InvenTree already'
  }
  return alreadyAdded(claim!) ? 'this lot is already added' : `${inRound(claim!)} has this lot`
}

/** The way on for a lot that can send nothing: none while its round may still give it back. */
const byHand = ({ claim, claimSaid }: Item, there: boolean) =>
  alreadyAdded(claim!) && !claimSaid ? onThePart(there) : null

/** What a lot a round has says of every change it could have sent. */
export function claimedText(claim: LotRoundDto, instead: string): Said {
  if (mayBeAdded(claim)) {
    return say(`${nameOf(claim)} may have added this lot already.`, instead)
  }
  return alreadyAdded(claim)
    ? say(`${nameOf(claim)} already added this lot.`, instead)
    : say(`${nameOf(claim)} has this lot, so nothing more can be sent from it now.`)
}

function notSendable(item: Item): Standing {
  const { claim, ofLot, claimSaid } = item
  const there = isThere({ kind: item.words.step })
  if (!ofLot) {
    const taken = `${sentenceCase(takenUp(item))}.`
    return standing('warn', 'Can’t be sent now', say(taken, byHand(item, there)))
  }
  const pill = 'Can’t be sent from this lot'
  return claimSaid
    ? standing('warn', pill)
    : standing('warn', pill, claimedText(claim!, onThePart(there)), claim)
}

/** What was found, after what the round did. */
const after = (did: string, { text, fact }: Said): Said => ({
  text: `${did} ${text}`,
  fact: fact ? `${did} ${fact}` : did,
})

/** What a round that never made it says, up to what can be done now. */
function whyNot({ words }: Item, round: PlannedRoundDto) {
  return round.rejected
    ? `InvenTree refused ${round.planned ?? words.it}`
    : sentenceCase(whyNotMade({ ...round, kind: words.step }))
}

/** Findings about what InvenTree had, which what it has now replaces. */
const LOOKED_AT: ReadonlySet<PlannedRoundDto['conflict']> = new Set([
  'existing_value_changed',
  'parameter_missing',
  'manufacturer_part_present',
  'supplier_part_present',
] as const)

interface Field {
  /**
   * This page's field for it is on, which it isn't until InvenTree has been read, nor on a Part that
   * takes no change.
   */
  editable: boolean
  /** InvenTree was read here, and the Part takes the change. */
  open: boolean
}

/** Advice as Records gives it. */
const inRecords = ({ text, place, here }: Advice) => (place === 'Records' && here) || text

/** What to do before the lot is prepared again. */
function nextFor({ words, claimSaid }: Item, round: PlannedRoundDto, { editable, open }: Field) {
  const { rejected, conflict } = round
  if (rejected || conflict === 'parameter_value_refused' || conflict === 'company_role_missing') {
    const instead = conflict === 'company_role_missing' ? 'Choose another company' : words.instead
    return PROMISES.other_or_fixed(editable ? instead : undefined)
  }
  if (open && conflict === 'part_locked') {
    return PROMISES.part_unlocked(true)
  }
  if (open && conflict === 'part_not_purchaseable') {
    return PROMISES.part_purchaseable(true)
  }
  const advice = beforeAgain({ ...round, kind: words.step })
  if (advice && !advice.place) {
    return round.conflict === 'create_not_made'
      ? PROMISES.said_not_made(`${words.send} ${round.planned ?? 'it'}`)
      : advice.text
  }
  if (round.ruled_out_by) {
    return inRecords(onceNeeded(round.ruled_out_by))
  }
  if (!advice) {
    return null
  }
  // A change's section reads InvenTree, and says by itself what must be confirmed again or cleared.
  return claimSaid && !round.target_deleted ? PROMISES.checked_again() : inRecords(advice)
}

/** An unknown write whose Part was then found deleted, so nothing on this Part can be sent again. */
const PART_DELETED: ReadonlySet<PlannedRoundDto['conflict']> = new Set([
  'part_missing',
  'attachment_parent_missing',
] as const)

/** An image is the lot's own choice. The rest is set for its Part, and again for another. */
const afterPart = ({ words }: Item) =>
  words.step === 'part_image' ? PROMISES.another_chosen('Lots') : PROMISES.part_replaced('Lots')

/** Shared by fills and changes: what is known before InvenTree is looked at. */
function settledStanding(item: Item, round: PlannedRoundDto): Standing | null {
  const { words } = item
  const what = round.planned ?? words.it
  if (PART_DELETED.has(round.conflict)) {
    return standing(
      'warn',
      'Undone in InvenTree',
      say(
        `The Part was deleted in InvenTree, with any change ${inRound(round)} made to it.`,
        item.claim ? null : afterPart(item),
      ),
      round,
    )
  }
  switch (round.outcome) {
    case 'unknown':
      return standing(
        'warn',
        `Not known in ${inRound(round)}`,
        say(
          `It isn’t known yet whether ${inRound(round)} ${words.did} ${what}.`,
          'That round shows what can settle it.',
        ),
        round,
      )
    case 'waiting':
      return standing(
        'neutral',
        `Waiting in ${inRound(round)}`,
        say(`${nameOf(round)} can still ${words.send} ${what}.`),
        round,
      )
    case 'not_made':
      return item.claim
        ? standing(
            'warn',
            `Not ${words.done.toLowerCase()} in ${inRound(round)}`,
            item.claimSaid
              ? say(`${whyNot(item, round)}.`)
              : say(
                  `${whyNot(item, round)}, and ${takenUp(item)}.`,
                  byHand(item, isThere({ kind: words.step, conflict: round.conflict })),
                ),
            item.claimSaid ? undefined : item.claim,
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
    const once = LOOKED_AT.has(round.conflict)
    return {
      ...standing('warn', pill, once ? both(found) : after(`${why}.`, found)),
      moved: true,
      saysHeld: found.saysHeld,
    }
  }
  const next = nextFor(item, round, { editable, open: found !== null })
  return standing('warn', pill, say(`${why}.`, next))
}

function kept({ words }: Item, round: PlannedRoundDto, found: Found | null): Standing {
  const pill = `Kept as found in ${inRound(round)}`
  if (found?.kind === 'moved') {
    return { ...standing('warn', pill, both(found)), moved: true, saysHeld: found.saysHeld }
  }
  return words.keptNext
    ? standing(words.keptNext.tone, pill, say(null, words.keptNext.text))
    : standing('warn', pill, say(null, PROMISES.kept_sent_again(round.planned ?? 'it')))
}

/** A round made it and InvenTree has something else, or nothing, now. */
function undone(item: Item, round: PlannedRoundDto, found: Found): Standing {
  const what = round.planned ?? item.words.it
  const did = `${nameOf(round)} ${item.words.did} ${what}`
  const has = 'has' in found ? found.has : undefined
  const now = has ? `${did}. InvenTree now has ${has}.` : `${did}, and InvenTree no longer has it.`

  const as = (said: Said, more: Partial<Standing> = {}): Standing => ({
    ...standing('warn', 'Undone in InvenTree', said, round),
    saysHeld: true,
    ...more,
  })

  if (item.claim) {
    return as(say(now, byHand(item, has !== undefined)))
  }
  if (found.kind === 'moved' && !found.confirmable) {
    // Another number from the company is named by what was found; a value is only gone.
    const isValue = item.words.step === 'parameter_change'
    return as(isValue ? say(now, PROMISES.cleared_first()) : after(`${did}.`, found), {
      moved: true,
    })
  }
  return as(say(now, PROMISES.undone_confirmed(has ? what : 'it')), { moved: true, again: true })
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
  const item: Item = {
    words,
    round: change.last_planned,
    claim,
    ofLot: true,
    claimSaid: true,
    value,
  }
  const last = deciding(item)
  // One undone, then confirmed again, is a new change.
  const round = last?.confirmed_since && found.kind !== 'held' ? undefined : last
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
      ? standing('ok', `${words.done} in ${inRound(round)}`, say(null), round)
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

/** What this page's own read of a Part has for a parameter, when it could be changed there. */
export type ReadValue = { value: string | undefined }

const FILLED_ALREADY: ReadonlySet<PlannedRoundDto['conflict']> = new Set([
  'parameter_present',
  'parameter_filled',
] as const)

/** A fill its round found done already: preparing refuses it for as long as the Part has a value. */
function alreadyFilled(item: Item, round: PlannedRoundDto, { value }: ReadValue): Standing {
  const pill = `Not filled in ${inRound(round)}`
  const next = value ? nextFor(item, round, { editable: true, open: true }) : null
  return standing(
    'warn',
    pill,
    next
      ? say(`InvenTree has ${value} already.`, next)
      : say(`${whyNot(item, round)}.`, PROMISES.checked_again()),
  )
}

/** A value kept as found stops the lot while the Part has one, and is sent again once it doesn't. */
function keptFill(item: Item, round: PlannedRoundDto, read: ReadValue | undefined): Standing {
  const pill = `Kept as found in ${inRound(round)}`
  if (!read) {
    return standing('warn', pill, say(null, PROMISES.checked_again()))
  }
  return read.value
    ? standing('warn', pill, say(`InvenTree has ${read.value} already.`, PROMISES.cleared()))
    : kept(item, round, null)
}

/**
 * How a fill stands once a round planned it, or once no lot can send it. Match said what the Part
 * lacks, so a made one says what to do if it was taken out. `read` is what the page has read since.
 */
export function fillRound(fill: Fill, read?: ReadValue): Standing | null {
  const words = FILLS[fill.kind]
  const item: Item = {
    words,
    round: fill.last_planned,
    claim: fill.claimed_by,
    ofLot: fill.lot_id !== undefined,
    claimSaid: false,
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
      if (recheck) {
        return standing(
          'warn',
          `Not ${words.done.toLowerCase()} in ${inRound(round)}`,
          say(`${whyNot(item, round)}.`, fill.detail),
        )
      }
      return read && FILLED_ALREADY.has(round.conflict)
        ? alreadyFilled(item, round, read)
        : notMade(item, round, read ? AS_CONFIRMED : null)
    case 'kept':
      return fill.kind === 'parameter' ? keptFill(item, round, read) : kept(item, round, null)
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
    return undone(item, round, AS_CONFIRMED)
  }
  const gone = `${nameOf(round)} ${item.words.did} ${round.planned ?? item.words.it}, and InvenTree no longer has it.`
  return standing('warn', 'Undone in InvenTree', say(gone, item.words.goneNext), round)
}

function madeFill(item: Item, round: PlannedRoundDto, recheck: boolean): Standing {
  const pill = `${item.words.done} in ${inRound(round)}`
  if (item.value === undefined) {
    return standing('ok', pill)
  }

  const says = (next: string | null, again = false): Standing => ({
    ...standing(
      'ok',
      pill,
      // The pill says as much, so without `next` there is nothing more to say.
      next ? { text: `${nameOf(round)} set ${round.planned}. ${next}`, fact: null } : say(null),
      round,
    ),
    ...(again ? { again: true as const } : {}),
  })

  if (item.claim) {
    const instead = 'If it’s been taken out in InvenTree since, add it to the Part there.'
    return says(alreadyAdded(item.claim) ? instead : null)
  }
  if (round.confirmed_since) {
    return says(PROMISES.sent_if_gone())
  }
  return recheck ? says(PROMISES.matched_again(true)) : says(PROMISES.undone_confirmed(), true)
}
