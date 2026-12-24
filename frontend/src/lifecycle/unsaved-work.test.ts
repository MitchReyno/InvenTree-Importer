import { expect, test, vi } from 'vitest'
import { editPending } from '#/processing/pending-messages'
import { startPendingSend } from '#/processing/pending-sends'
import { keepSent } from '#/records/sent-answers'
import { markUnsavedDraft } from './unsaved-drafts'
import { discardUnsavedStores, hasUnsavedStores, subscribeUnsavedStores } from './unsaved-work'

test.each([
  ['a draft', () => markUnsavedDraft('draft', true)],
  ['an unsent message', () => editPending('batch:job', 'Check the reel')],
  [
    'an unconfirmed message',
    () =>
      startPendingSend(
        { storeKey: 'session', batchId: 'batch', attemptId: 'attempt' },
        { text: 'Hello', key: 'key', jobId: 'job', after: 0, status: 'unconfirmed' },
      ),
  ],
  [
    'an answer not yet confirmed',
    () =>
      keepSent('batch:lot', {
        answering: { basis: 'a'.repeat(64), identity: null as never },
        edits: {},
        makerSet: false,
        sending: true,
      }),
  ],
])('%s counts until it is discarded', (_name, keep) => {
  const heard = vi.fn()
  const stop = subscribeUnsavedStores(heard)
  expect(hasUnsavedStores()).toBe(false)
  keep()
  expect(heard).toHaveBeenCalled()
  expect(hasUnsavedStores()).toBe(true)
  discardUnsavedStores()
  expect(hasUnsavedStores()).toBe(false)
  stop()
})
