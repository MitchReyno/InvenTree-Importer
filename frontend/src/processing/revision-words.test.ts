import { describe, expect, it } from 'vitest'
import type { RevisionChangeKindDto, RevisionSourceDto } from '@invimport/contracts'
import { revisionWords } from './revision-words'

const ID = '00000000-0000-4000-8000-000000000001'

const told = (source?: RevisionSourceDto, kinds?: RevisionChangeKindDto[]) =>
  revisionWords({
    kind: 'revision',
    fields: ['identity', 'quantity'],
    reason: 'Check it.',
    ...(source ? { revision_source: source } : {}),
    ...(kinds ? { change_kinds: kinds } : {}),
  })

describe('revisionWords', () => {
  it.each<[string, RevisionSourceDto]>([
    ['your change', { kind: 'operator', actor_id: ID }],
    ['Examine’s change', { kind: 'session', stage: 'examine', attempt_id: ID }],
    ['Research’s change', { kind: 'session', stage: 'research', attempt_id: ID }],
    ['Images’ change', { kind: 'session', stage: 'images', attempt_id: ID }],
    ['Match’s change', { kind: 'match' }],
    ['a change', { kind: 'app' }],
  ])('credits %s to the item’s own source', (whose, source) => {
    expect(told(source, ['match'])).toBe(
      `The app told the session about ${whose} (Match outcome): Check it.`,
    )
  })

  it('credits no one when the item names no source', () => {
    expect(told()).toBe('The app told the session about a change (identity, quantity): Check it.')
  })

  it.each<[RevisionChangeKindDto, string]>([
    ['field', 'identity, quantity'],
    ['reading', 'observation reading'],
    ['reading_in_brief', 'observation reading'],
    ['region', 'observation region'],
    ['count', 'observation count'],
    ['same_item', 'observations of the same item'],
    ['observation', 'the lot’s observations'],
    ['answer', 'answer'],
    ['answer_in_brief', 'answer'],
    ['evidence', 'deleted evidence'],
    ['proposal', 'proposal'],
    ['match', 'Match outcome'],
    ['match_hold', 'lot held for Match'],
    ['identity_hold', 'lot held for its new identity'],
    ['open_question', 'open question'],
    ['open_flag', 'open flag'],
    ['lot_left', 'lot left the session'],
    ['identity', 'lot identity'],
    ['override', 'a value it gave'],
    ['value', 'a value it used'],
  ])('says what a %s change is about', (kind, words) => {
    expect(told({ kind: 'match' }, [kind])).toContain(` (${words}): `)
  })

  it('names each thing once when several changes are about it', () => {
    expect(told({ kind: 'match' }, ['reading', 'reading_in_brief', 'count'])).toContain(
      ' (observation reading, observation count): ',
    )
  })
})
