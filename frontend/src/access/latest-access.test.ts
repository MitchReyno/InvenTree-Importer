import { expect, test } from 'vitest'
import { signInBootstrapReply } from '@invimport/contracts/testing'
import { deferred } from '#/test/deferred'
import { usingLatestAccess } from './latest-access'
import { createPageAccess } from './page-access'

test('an answer to a request from before news from another tab is dropped, and read again', async () => {
  const access = createPageAccess(() => undefined)
  const first = deferred<ReturnType<typeof signInBootstrapReply>>()
  const answers = [
    first.promise,
    Promise.resolve(signInBootstrapReply({ status: 'setup_required' })),
  ]
  let reads = 0
  const answer = usingLatestAccess(access, () => answers[reads++])(undefined)

  access.noteNews()
  first.resolve(signInBootstrapReply())
  expect((await answer).status).toBe('setup_required')
  expect(reads).toBe(2)
  expect(access.current()).toMatchObject({ view: 'new', answer: { status: 'setup_required' } })
})

test('a failed read changes nothing', async () => {
  const access = createPageAccess(() => undefined)
  await expect(
    usingLatestAccess(access, () => Promise.reject(new Error('offline')))(undefined),
  ).rejects.toThrow('offline')
  expect(access.current().answer).toBeUndefined()
})
