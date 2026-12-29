import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { render } from '#/test/render'
import { RecordRoundNote } from './RecordRoundNote'

const [BATCH, RUN] = [
  '0b6f9a52-4e1d-4c1a-9f65-000000000001',
  '0b6f9a52-4e1d-4c1a-9f65-000000000002',
]
const made = { round_number: '1', run_id: RUN, outcome: 'made', pk: '47' } as const

describe('RecordRoundNote', () => {
  it('links the round that made a record, when the reader may open it', () => {
    const { rerender } = render(<RecordRoundNote batchId={BATCH} round={made} />)
    expect(screen.getByRole('link', { name: 'Round 1' }).getAttribute('href')).toContain(RUN)
    expect(screen.getByText(/as number 47/)).toBeTruthy()

    rerender(<RecordRoundNote batchId={BATCH} round={{ ...made, run_id: null }} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText(/Round 1 made this in InvenTree/)).toBeTruthy()
  })

  it('says nothing of a record no round has', () => {
    const { container } = render(<RecordRoundNote batchId={BATCH} round={undefined} />)
    expect(container.textContent).toBe('')
  })
})
