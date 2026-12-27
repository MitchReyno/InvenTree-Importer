import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { OperatorLotDto } from '@invimport/contracts'
import { LotStatusChips } from './LotStatusChips'

const lot = (overrides: Partial<OperatorLotDto>) =>
  ({
    approved: false,
    review_state: 'reviewed',
    issues: [],
    shared_lot_ids: [],
    predecessor_lot_ids: [],
    ...overrides,
  }) as unknown as OperatorLotDto

it('shows lot state as the shared Pill, with each status glyph drawn once', () => {
  render(
    <LotStatusChips
      lot={lot({
        issues: [{ id: 'i', severity: 'blocking', disposition: null }] as never,
      })}
    />,
  )
  const reviewed = screen.getByText('Reviewed').closest('[data-tone]')
  expect(reviewed).toHaveAttribute('data-tone', 'ok')
  expect(reviewed).toHaveTextContent('✓Reviewed')
  expect(screen.getByText('1 blocking').closest('[data-tone]')).toHaveAttribute('data-tone', 'bad')
})

it('gives no number for an issue that may stand for several problems', () => {
  const issues = [{ id: 'i', code: 'agent_problem_open', severity: 'blocking', disposition: null }]
  render(<LotStatusChips lot={lot({ issues: issues as never })} />)
  expect(screen.getByText('Blocking')).toBeInTheDocument()
})

it('counts nothing as blocking for a lot that only its round holds', () => {
  const round = { round_number: '1', run_id: null, outcome: 'made', live: true } as const
  const claim = {
    id: 'i',
    code: 'original_contribution_already_approved',
    severity: 'blocking',
    disposition: null,
  }
  const { rerender } = render(
    <LotStatusChips lot={lot({ issues: [claim] as never, last_round: round })} />,
  )
  expect(screen.queryByText(/blocking/i)).toBeNull()
  const other = { ...claim, id: 'j', code: 'quantity_required' }
  rerender(<LotStatusChips lot={lot({ issues: [claim, other] as never, last_round: round })} />)
  expect(screen.getByText('1 blocking')).toBeInTheDocument()
})

it('an excluded lot shows Excluded alone, not the block its exclusion raises', () => {
  render(
    <LotStatusChips
      lot={lot({
        review_state: 'unreviewed',
        issues: [
          { id: 'i', code: 'lot_excluded', severity: 'blocking', disposition: null },
        ] as never,
        excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
      })}
    />,
  )
  expect(screen.getByText('Excluded')).toBeInTheDocument()
  expect(screen.queryByText('1 blocking')).toBeNull()
})
