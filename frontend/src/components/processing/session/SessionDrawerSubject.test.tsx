import { screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { attemptHeader, H, history } from '#/test/session-history'
import { SessionDrawerSubject } from './SessionDrawerSubject'

type Props = Parameters<typeof SessionDrawerSubject>[0]

function show(read: Props['read']) {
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
  )

  return screen.getByRole('status')
}

test('the title names its own lot until the history lands, then how many it serves', async () => {
  const lots = [H.lot, H.otherLot].map((lot_id) => ({
    job_id: H.job,
    lot_id,
    state: 'running' as const,
    membership: 'active' as const,
    held: false,
  }))
  const attempt = attemptHeader({ lots })
  const title = show(vi.fn(async () => history([], { attempts: [attempt] })))

  expect(title).toHaveTextContent('Packet A')
  await waitFor(() => expect(title).toHaveTextContent('2 lots'))
})

test('a session of one lot keeps its name', async () => {
  const read = vi.fn(async () => history([]))
  const title = show(read)
  await waitFor(() => expect(read).toHaveBeenCalled())

  expect(title).toHaveTextContent('Packet A')
})
