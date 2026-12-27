import { QueryClient } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { attemptHeader, H, history } from '#/test/session-history'
import { SessionDrawerSubject } from './SessionDrawerSubject'

type Props = Parameters<typeof SessionDrawerSubject>[0]

function show(read: Props['read'], cache?: QueryClient) {
  render(
    <output>
      <SessionDrawerSubject
        batchId={H.batch}
        // The title reads only which job it is and what it is about.
        job={{ id: H.job, subject_id: H.lot, attempt_id: H.attempt } as Props['job']}
        read={read}
        subjectLabel={(id) => (id === H.lot ? 'Packet A' : 'Another')}
      />
    </output>,
    { cache },
  )

  return screen.getByRole('status')
}

const serves = (...ids: string[]) =>
  attemptHeader({
    lots: ids.map((lot_id) => ({
      job_id: H.job,
      lot_id,
      state: 'running' as const,
      membership: 'active' as const,
      held: false,
    })),
  })

test('the title names its own lot until the history lands, then how many it serves', async () => {
  const attempt = serves(H.lot, H.otherLot)
  const title = show(vi.fn(async () => history([], { attempts: [attempt] })))

  expect(title).toHaveTextContent('Packet A')
  await waitFor(() => expect(title).toHaveTextContent('2 lots'))
})

test('a session of one lot keeps its name', async () => {
  const cache = new QueryClient()
  const title = show(
    vi.fn(async () => history([], { attempts: [serves(H.lot)] })),
    cache,
  )
  await waitFor(() => expect(cache.isFetching()).toBe(0))
  expect(cache.getQueryCache().getAll()[0]?.state.status).toBe('success')

  expect(title).toHaveTextContent('Packet A')
})
