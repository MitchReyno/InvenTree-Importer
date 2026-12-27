import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { SourceSession } from '#/processing/source'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { SessionRows } from './SessionRows'

const session = (jobId: string, subject: string, extra: Partial<SourceSession> = {}) => ({
  jobId,
  step: 'research' as const,
  subject,
  lotId: H.lot,
  state: 'queued' as const,
  status: null,
  attemptId: H.attempt,
  ...extra,
})

test('each session’s row opens it, with its attempt and its page', async () => {
  const onOpen = vi.fn()
  render(
    <SessionRows
      sessions={[session(H.job, 'Packet A'), session(H.otherJob, 'Packet B')]}
      paused
      onOpen={onOpen}
      pageHref={(each) => `#page/${each.jobId}`}
    />,
  )

  expect(screen.getAllByText('Paused')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Open session: Research · Packet B' }))
  expect(onOpen.mock.calls).toEqual([
    [H.otherJob, { attemptId: H.attempt, href: `#page/${H.otherJob}` }],
  ])
})

test('a failed session offers its own recovery, and a longer list its next page', async () => {
  const [run, loadMore] = [vi.fn(), vi.fn()]
  render(
    <SessionRows
      sessions={[session(H.job, 'Packet A', { state: 'failed' })]}
      onOpen={vi.fn()}
      recovery={(each) => ({ startFresh: { run: () => run(each.jobId) } })}
      more={{
        canLoadMore: true,
        loadingMore: false,
        moreFailed: false,
        loadMore,
        retryMore: vi.fn(),
      }}
    />,
  )

  await userEvent.click(screen.getByRole('button', { name: /Start fresh/ }))
  expect(run).toHaveBeenCalledWith(H.job)
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
  expect(loadMore).toHaveBeenCalledTimes(1)
})
