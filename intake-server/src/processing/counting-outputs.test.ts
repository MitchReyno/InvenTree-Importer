import { assert, describe, test } from 'vitest'
import { examineIdentity } from '@invimport/contracts/testing'
import { outputKinds, shownOutputs, type PublishedOutput } from './counting-outputs.ts'

const LOT = 'lot'
const output = (
  id: string,
  attemptId: string,
  { kinds = ['research/1'], subjectId = LOT }: Partial<PublishedOutput> = {},
): PublishedOutput => ({ id, attemptId, kinds, subjectId })

/** Examine's output of the lot's markings alone, which rests on its photo. */
function markingsOnly() {
  const { relies_on: relied } = examineIdentity()
  const sources = relied.sources.filter(({ kind }) => kind === 'media_version')
  return examineIdentity({ relies_on: { fields: ['markings'], sources }, candidates: [] })
}

/** Each output shown, with whether it is stale, of those given newest first. */
function shown(
  outputs: readonly PublishedOutput[],
  {
    current = 'now',
    held = [],
    retired = [],
    stale = [],
  }: {
    current?: string | null
    held?: readonly string[]
    retired?: readonly string[]
    stale?: readonly string[]
  } = {},
) {
  return shownOutputs(outputs, {
    currentAttemptId: current,
    staleReason: (id) => (stale.includes(id) ? 'evidence_removed' : null),
    amendmentHeld: (id) => held.includes(id),
    retired: (subjectId) => retired.includes(subjectId),
  }).map(({ id, stale: reason }) => [id, reason])
}

const amendment = (id: string, attemptId: string) =>
  output(id, attemptId, { kinds: ['research-identity/1'] })

describe('shownOutputs', () => {
  test('the newest of a kind counts whichever attempt published it, or with none', () => {
    const outputs = [output('new', 'before'), output('old', 'first')]

    assert.deepEqual(shown(outputs), [['new', null]])
    assert.deepEqual(shown(outputs, { current: null }), [['new', null]])
  })

  test('a replaced one shows only in its own session, as stale', () => {
    const outputs = [output('new', 'now'), output('old', 'now'), output('older', 'before')]

    assert.deepEqual(shown(outputs), [
      ['new', null],
      ['old', 'source_superseded'],
    ])
  })

  test('the newest gone stale keeps its reason, and never brings back the one before', () => {
    const outputs = [output('new', 'before'), output('old', 'before')]

    assert.deepEqual(shown(outputs, { stale: ['new'] }), [['new', 'evidence_removed']])
  })

  test('kinds and lots don’t replace each other', () => {
    const outputs = [
      output('facts', 'now', { kinds: ['examine-facts/1'] }),
      output('identity', 'before', { kinds: ['examine-identity/2'] }),
      output('other', 'before', { kinds: ['examine-facts/1'], subjectId: 'other' }),
    ]

    assert.deepEqual(shown(outputs), [
      ['facts', null],
      ['identity', null],
      ['other', null],
    ])
  })

  test('markings read again leave the identity standing, until a newer identity gives both', () => {
    const again = output('markings', 'now', { kinds: outputKinds(markingsOnly()) })
    const named = { kinds: outputKinds(examineIdentity()) }

    assert.deepEqual(shown([again, output('identity', 'before', named)]), [
      ['markings', null],
      ['identity', null],
    ])
    assert.deepEqual(shown([output('new', 'now', named), again, output('old', 'now', named)]), [
      ['new', null],
      ['markings', 'source_superseded'],
      ['old', 'source_superseded'],
    ])
  })

  test('amendments add up while Match holds them, and one it dropped shows only in its session', () => {
    const outputs = [
      amendment('dropped now', 'now'),
      amendment('kept', 'before'),
      amendment('dropped', 'before'),
      amendment('kept too', 'first'),
      amendment('stale', 'first'),
    ]

    assert.deepEqual(shown(outputs, { held: ['kept', 'kept too', 'stale'], stale: ['stale'] }), [
      ['dropped now', 'source_superseded'],
      ['kept', null],
      ['kept too', null],
    ])
  })

  test('an output of a retired lot shows only in its session, as stale', () => {
    const outputs = [
      output('own', 'now'),
      output('gone', 'now', { subjectId: 'gone' }),
      output('long gone', 'before', { subjectId: 'gone', kinds: ['images/1'] }),
    ]

    assert.deepEqual(shown(outputs, { retired: ['gone'] }), [
      ['own', null],
      ['gone', 'subject_retired'],
    ])
  })
})
