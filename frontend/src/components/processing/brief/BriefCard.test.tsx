import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, onTestFinished, test, vi } from 'vitest'
import type { SessionHistoryBriefDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { RetainedPollIntervalContext } from '#/context'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { FAILED_READ_RECOVERY_MS } from '#/queries/useFreshRead'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { H, briefRef, historyBrief, researchBriefEntries } from '#/test/session-history'
import { BriefCard, type BriefLoader } from './BriefCard'

const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'd0000000-0000-4000-8000-00000000000d',
  targetId: 'e0000000-0000-4000-8000-00000000000e',
  targetContextId: 'f0000000-0000-4000-8000-00000000000f',
}
const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

function mount(load: BriefLoader, cache = createServerQueryClient()) {
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <ServerStateProvider scope={scope} client={cache}>
        <BriefCard reference={briefRef()} context={context} load={load} />
        <button type="button">Elsewhere</button>
      </ServerStateProvider>
    </RetainedPollIntervalContext.Provider>,
  )
  const card = screen.getByRole('group', { name: /^Brief at start/ })
  const summary = card.querySelector('summary')!

  return { cache, card, summary }
}

test('reading the scope again neither cancels nor reads an opened brief', async () => {
  const user = userEvent.setup()
  const read = deferred<SessionHistoryBriefDto>()
  const load = vi.fn<BriefLoader>().mockReturnValue(read.promise)
  const { cache, card, summary } = mount(load)
  await user.click(summary)
  expect(within(card).getByRole('status')).toHaveTextContent('Reading the brief…')

  // What a live hint does to the scope's reads, while the brief's read is in flight.
  await act(async () => {
    await cache.cancelQueries({ queryKey: serverQueryKey(scope) })
    await cache.invalidateQueries({ queryKey: serverQueryKey(scope) })
  })
  await act(async () => read.resolve(historyBrief()))
  await within(card).findByRole('heading', { name: 'Observations' })
  expect(load).toHaveBeenCalledTimes(1)
})

test('an open brief a media change overtakes says so, and recovers by itself after a failure', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const load = vi
    .fn<BriefLoader>()
    .mockResolvedValueOnce(historyBrief())
    .mockRejectedValueOnce(new Error('down'))
    .mockResolvedValue(historyBrief())
  const { cache, card, summary } = mount(load)
  await user.click(summary)
  await within(card).findByRole('heading', { name: 'Observations' })
  expect(within(card).queryByRole('status')).toBeNull()

  act(() => void freshReads(cache).noteHint())
  expect(within(card).getByRole('status')).toHaveTextContent('Updating…')
  await act(() => cache.invalidateQueries({ queryKey: ['session-brief'] }))
  expect(within(card).getByRole('status')).toHaveTextContent('couldn’t be read again')
  expect(within(card).getByRole('heading', { name: 'Observations' })).toBeVisible()

  await act(() => vi.advanceTimersByTimeAsync(FAILED_READ_RECOVERY_MS + 100))
  expect(within(card).queryByRole('status')).toBeNull()
  expect(load).toHaveBeenCalledTimes(3)
})

test('opening it again shows only what that opening reads, never the earlier copy', async () => {
  const user = userEvent.setup()
  const again = deferred<SessionHistoryBriefDto>()
  const load = vi
    .fn<BriefLoader>()
    .mockResolvedValueOnce(historyBrief())
    .mockReturnValueOnce(again.promise)
  const { card, summary } = mount(load)
  await user.click(summary)
  await within(card).findByRole('heading', { name: 'Observations' })
  await user.click(summary)
  await user.click(summary)

  // The photo behind the observations was removed meanwhile; the earlier copy isn't shown.
  expect(within(card).getByRole('status')).toHaveTextContent('Reading the brief…')
  expect(within(card).queryByRole('heading', { name: 'Observations' })).toBeNull()
  await act(async () => again.reject(new Error('down')))
  expect(await within(card).findByRole('alert')).toHaveTextContent(
    'The brief this attempt started from couldn’t be read.',
  )
  expect(within(card).queryByRole('heading', { name: 'Observations' })).toBeNull()
  expect(load).toHaveBeenCalledTimes(2)
})

test('a brief opened on a new visit never shows what an earlier visit read', async () => {
  const user = userEvent.setup()
  const load = vi
    .fn<BriefLoader>()
    .mockResolvedValueOnce(historyBrief())
    .mockReturnValue(new Promise(() => undefined))
  const first = mount(load)
  await user.click(first.summary)
  await within(first.card).findByRole('heading', { name: 'Observations' })
  cleanup()

  const { card, summary } = mount(load, first.cache)
  await user.click(summary)
  expect(within(card).getByRole('status')).toHaveTextContent('Reading the brief…')
  expect(within(card).queryByRole('heading', { name: 'Observations' })).toBeNull()
})

test('a retry that fails again keeps focus on its button', async () => {
  const user = userEvent.setup()
  const load = vi
    .fn<BriefLoader>()
    .mockResolvedValueOnce(historyBrief())
    .mockRejectedValue(new Error('down'))
  const { cache, card, summary } = mount(load)
  await user.click(summary)
  await within(card).findByRole('heading', { name: 'Observations' })
  await act(() => cache.invalidateQueries({ queryKey: ['session-brief'] }))
  within(card).getByRole('button', { name: 'Try again' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
  expect(await within(card).findByRole('button', { name: 'Try again' })).toHaveFocus()
})

test('a slow retry keeps its button, and focus stays where the operator moved it', async () => {
  const user = userEvent.setup()
  const slow = deferred<SessionHistoryBriefDto>()
  const load = vi
    .fn<BriefLoader>()
    .mockRejectedValueOnce(new Error('down'))
    .mockReturnValueOnce(slow.promise)
  const { card, summary } = mount(load)
  await user.click(summary)
  const retry = await within(card).findByRole('button', { name: 'Try again' })

  retry.focus()
  await user.keyboard('{Enter}')
  expect(within(card).getByRole('button', { name: 'Trying again…' })).toHaveFocus()
  // The operator moves on before the read lands; it doesn't pull focus to the brief.
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
  elsewhere.focus()
  await act(async () => slow.resolve(historyBrief()))
  await within(card).findByRole('heading', { name: 'Observations' })
  expect(elsewhere).toHaveFocus()
})

test('a read from an earlier opening, still in flight, never shows in a later one', async () => {
  const user = userEvent.setup()
  const first = deferred<SessionHistoryBriefDto>()
  const second = deferred<SessionHistoryBriefDto>()
  const load = vi
    .fn<BriefLoader>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const { card, summary } = mount(load)
  await user.click(summary)
  await user.click(summary)
  await user.click(summary)

  // The first opening's read lands late, with an observation since removed; it isn't shown.
  await act(async () => first.resolve(historyBrief()))
  expect(within(card).getByRole('status')).toHaveTextContent('Reading the brief…')
  expect(within(card).queryByRole('heading', { name: 'Observations' })).toBeNull()
  const withoutPhoto = historyBrief(
    researchBriefEntries().filter(
      (entry) => entry.kind !== 'observation' && entry.kind !== 'correction',
    ),
  )
  await act(async () => second.resolve(withoutPhoto))
  await within(card).findByRole('heading', { name: 'Your facts' })
  expect(within(card).queryByRole('heading', { name: 'Observations' })).toBeNull()
  expect(load).toHaveBeenCalledTimes(2)
})
