import type { CaptureSnapshotDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { isLaterRead } from './later-read'

const region = { id: 'one' } as CaptureSnapshotDto['evidence_observations'][number]

const read = (revision: string, sequence: string, evidence_observations = [region]) => ({
  revision,
  cursor: { stream_id: 'stream', sequence },
  evidence_observations,
})

test('a higher revision is later, and a lower one never is', () => {
  expect(isLaterRead(read('10', '20'), read('9', '19'))).toBe(true)
  expect(isLaterRead(read('9', '21', []), read('10', '20'))).toBe(false)
})

test('at one revision, only other regions read after a later event are later', () => {
  expect(isLaterRead(read('9', '20', []), read('9', '19'))).toBe(true)
  expect(isLaterRead(read('9', '18', []), read('9', '19'))).toBe(false)
  expect(isLaterRead(read('9', '19', []), read('9', '19'))).toBe(false)
  expect(isLaterRead(read('9', '20'), read('9', '19'))).toBe(false)
})
