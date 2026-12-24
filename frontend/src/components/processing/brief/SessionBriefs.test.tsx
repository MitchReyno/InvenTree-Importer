import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { H, briefRef, historyBrief } from '#/test/session-history'
import type { BriefLoader } from './BriefCard'
import { SessionBriefs } from './SessionBriefs'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

test('a session of several lots opens to each lot’s own brief, read through its job', async () => {
  const user = userEvent.setup()
  const load = vi.fn<BriefLoader>().mockResolvedValue(historyBrief())
  const { sections } = briefRef()
  const reference = {
    ...briefRef(),
    sections: [{ name: 'observations' as const, count: 5 }],
    lot_briefs: [
      { job_id: H.job, lot_id: H.lot, sections },
      {
        job_id: H.otherJob,
        lot_id: H.otherLot,
        sections: [{ name: 'observations' as const, count: 4 }],
      },
    ],
  }
  render(
    <SessionBriefs
      reference={reference}
      context={context}
      load={load}
      lotLabel={(lotId) => (lotId === H.lot ? 'ATmega328P' : 'NE555')}
    />,
  )

  const whole = screen.getByRole('group', {
    name: /^Brief at start · Examine’s findings · 2 lots · 5 observations/,
  })
  await user.click(whole.querySelector('summary')!)
  const other = within(whole).getByRole('group', { name: /^NE555 · 4 observations/ })
  expect(within(whole).getByRole('group', { name: /^ATmega328P · / })).toBeInTheDocument()
  expect(load).not.toHaveBeenCalled()
  await user.click(other.querySelector('summary')!)
  await within(other).findByRole('heading', { name: 'Observations' })
  expect(load.mock.calls).toEqual([[H.batch, H.otherJob, H.attempt]])
})

test('a session of one lot shows its brief itself', () => {
  render(<SessionBriefs reference={briefRef()} context={context} load={vi.fn<BriefLoader>()} />)

  expect(screen.getAllByRole('group')).toHaveLength(1)
})
