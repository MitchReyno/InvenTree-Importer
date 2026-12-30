import { expect, test } from 'vitest'
import { batchStanding, isNewer, newestOf, type BatchReads } from './batch-standing'

const settled: BatchReads = {
  accepted: '12',
  capture: '12',
  review: '12',
  workspace: '12',
  captureReading: false,
  captureFailed: false,
  captureAskedFor: undefined,
  reviewReading: false,
  follows: true,
  showsNewest: false,
  unsaved: false,
  sentAt: undefined,
}

const standing = (reads: Partial<BatchReads>) => batchStanding({ ...settled, ...reads })

const still = { adopts: false, shows: false, readFor: undefined, heldBack: false }

test('revisions are compared as numbers of any size, and an unread one is never newer', () => {
  expect(isNewer('10', '9')).toBe(true)
  expect(isNewer('9007199254740993', '9007199254740992')).toBe(true)
  expect(isNewer('9', '9')).toBe(false)
  expect(isNewer(undefined, '9')).toBe(false)
  expect(isNewer('9', undefined)).toBe(false)
})

test('the newest revision is found among those read', () => {
  expect(newestOf('9', undefined, '10', '8')).toBe('10')
  expect(newestOf(undefined, undefined)).toBeUndefined()
})

test('nothing happens while every read agrees, or another read is behind', () => {
  expect(standing({})).toEqual(still)
  expect(standing({ review: '11', workspace: undefined })).toEqual(still)
})

test('a newer batch is adopted with nothing unsaved and no command unanswered', () => {
  expect(standing({ capture: '13' })).toEqual({ ...still, adopts: true })
  expect(standing({ capture: '13', sentAt: '12' })).toEqual(still)
})

test('a newer batch kept off the page is announced', () => {
  expect(standing({ capture: '13', unsaved: true })).toEqual({ ...still, heldBack: true })
  expect(standing({ capture: '13', follows: false })).toEqual({ ...still, heldBack: true })
})

test('an unanswered command explains only a change first read since it was sent', () => {
  const draft = { capture: '13', unsaved: true }
  expect(standing({ ...draft, sentAt: '12' })).toEqual(still)
  expect(standing({ ...draft, sentAt: '13' })).toEqual({ ...still, heldBack: true })
})

test('a tab that shows the newest does so over a draft, announcing nothing', () => {
  const processing = { capture: '13', review: '13', showsNewest: true }
  expect(standing(processing)).toEqual({ ...still, adopts: true, shows: true })
  expect(standing({ ...processing, unsaved: true })).toEqual({ ...still, shows: true })
})

test('a tab that shows the newest waits for the review of it only while that is being read', () => {
  const processing = { capture: '13', showsNewest: true }
  expect(standing({ ...processing, reviewReading: true })).toEqual(still)
  expect(standing({ ...processing, reviewReading: false })).toMatchObject({ shows: true })
})

test.each(['review', 'workspace'] as const)(
  'a change only the %s has seen has Capture read once, then is announced',
  (read) => {
    expect(standing({ [read]: '13' })).toEqual({ ...still, readFor: '13' })
    expect(standing({ [read]: '13', captureReading: true })).toEqual(still)
    expect(standing({ [read]: '13', captureAskedFor: '13' })).toEqual({ ...still, heldBack: true })
    expect(standing({ [read]: '14', captureAskedFor: '13' })).toMatchObject({ readFor: '14' })
  },
)

test('a change Capture can’t be read for is announced, and not asked for again', () => {
  expect(standing({ review: '13', captureFailed: true })).toEqual({ ...still, heldBack: true })
})
