import type { RecordOriginDto, RecordProposedValueDto } from '@invimport/contracts'

export type ValueUse =
  | NonNullable<Extract<RecordOriginDto, { kind: 'step' }>['used']>
  | NonNullable<RecordProposedValueDto['used']>

type Reason = NonNullable<RecordProposedValueDto['reasons']>[number]

const REASONS: Record<Reason, string> = {
  low: 'its confidence is Low',
  medium: 'its confidence is Medium',
  conflict: 'its sources conflict',
  no_sources: 'it has no sources, for an important field',
  unsearched: 'Match has not searched InvenTree for it',
  shared_draft: 'other lots use the same new Part',
  edit_refuses: 'it can’t be saved as it is written',
}

const PAIR = { mpn: 'MPN', manufacturer: 'manufacturer' }

const joined = (words: string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]

/** Words ending as a sentence does; nothing for blank ones. */
export function sentence(words = '') {
  const said = words.trim()
  return !said || /[.!?]$/.test(said) ? said : `${said}.`
}

export type Outcome = {
  used?: ValueUse
  reasons?: readonly Reason[]
  /** The other of an MPN and its manufacturer, when only that one keeps this from being used. */
  waits_on?: 'mpn' | 'manufacturer'
  /** Approval waits until the unconfirmed value is confirmed or replaced. */
  blocks?: true
}

/** What a value's outcome means for the operator; nothing for one simply used, or none. */
export function outcomeWords({ used, reasons = [], waits_on: other, blocks }: Outcome) {
  const name = other && PAIR[other]
  switch (used) {
    case 'provisional': {
      const why = name
        ? ` because the ${name} it is saved with is`
        : reasons.length
          ? ` because ${joined(reasons.map((item) => REASONS[item]))}`
          : ''
      const next = blocks
        ? 'Confirm or replace it before approving the lot.'
        : 'Not imported unless confirmed.'

      return `Unconfirmed${why}. ${next}`
    }
    case 'held':
      return name
        ? `Not used until the ${name}’s question is answered.`
        : 'Not used until its question is answered.'
    case 'shown':
      return name
        ? `Not imported without ${other === 'mpn' ? 'an MPN' : 'a manufacturer'}.`
        : 'Shown for reference; it is never imported.'
    case 'accepted':
    case undefined:
      return undefined
  }
}

/** A value's popover text: why the agent is as sure as it is, then what its outcome means. */
export function valueWhy(why: string | undefined, outcome: Outcome) {
  const parts = [sentence(why), outcomeWords(outcome)].filter(Boolean)
  return parts.length ? parts.join(' ') : undefined
}
