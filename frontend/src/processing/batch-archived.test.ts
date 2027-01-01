import { expect, test } from 'vitest'
import { batchArchived } from './batch-archived'

const read = (revision: string, archived: boolean) => ({ revision, archived })

test.each([
  ['the page’s own read', [read('7', true)], true],
  ['a newer read that saw it archived', [read('7', false), read('8', true)], true],
  ['a newer read that saw it resumed', [read('7', true), undefined, read('8', false)], false],
  ['not an older read', [read('8', false), read('7', true)], false],
  [
    'the newest of several, by number',
    [read('9', true), read('11', false), read('10', true)],
    false,
  ],
])('a batch is archived by %s', (_by, [shown, ...others], archived) => {
  expect(batchArchived(shown!, ...others)).toBe(archived)
})
