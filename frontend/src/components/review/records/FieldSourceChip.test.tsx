import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto, RecordFieldDto } from '@invimport/contracts'
import { FieldSourceChip } from './FieldSourceChip'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

// Only what the chip reads: the batch's ID, observations and notes.
const batch = { id: id(1), notes: [], evidence_observations: [] } as unknown as CaptureSnapshotDto

const sources = (count: number, conflicting = 0) => ({
  count,
  kinds: count > 0 ? [{ kind: 'note' as const, count }] : [],
  entries: Array.from({ length: count }, (_, index) => ({
    kind: 'note' as const,
    note_id: id(50 + index),
  })),
  conflict: conflicting > 0,
  conflicting,
  others: [],
})

function field(
  origin: RecordFieldDto['origin'],
  value: string | null = 'New, sealed',
): RecordFieldDto {
  return { name: 'condition', value, origin }
}

describe('FieldSourceChip', () => {
  it('shows an agent’s value with its level and the number of its sources', () => {
    render(
      <FieldSourceChip
        batch={batch}
        label="Condition"
        field={field({
          kind: 'step',
          step: 'examine',
          proposal_id: id(9),
          confidence: 'medium',
          sources: sources(0),
        })}
      />,
    )

    expect(
      screen.getByRole('button', {
        name: 'Condition: Medium confidence, no sources. Show details.',
      }),
    ).toHaveTextContent(/^Medium!No sources$/)
  })

  it('gives Examine’s reason for a fact, and what an estimate does after it', async () => {
    const user = userEvent.setup()
    const said = { proposal_id: id(9), confidence: 'high' as const, sources: sources(1) }
    const view = render(
      <FieldSourceChip
        batch={batch}
        label="Condition"
        field={field({
          kind: 'step',
          step: 'examine',
          ...said,
          stated_reason: 'The leads are bright.',
        })}
      />,
    )
    await user.click(screen.getByRole('button', { name: /^Condition: High confidence/ }))
    expect(screen.getByText('The leads are bright.')).toBeInTheDocument()
    view.unmount()

    render(
      <FieldSourceChip
        batch={batch}
        label="Quantity"
        field={field(
          {
            kind: 'estimate',
            step: 'examine',
            ...said,
            confidence: 'medium',
            stated_reason: 'Two rows of 20?',
            used: 'provisional',
            reasons: ['medium'],
          },
          '40',
        )}
      />,
    )
    await user.click(screen.getByRole('button', { name: /^Quantity: Medium confidence/ }))
    expect(
      screen.getByText(
        'Two rows of 20? Examine’s estimate. Unconfirmed because its confidence is Medium. Not imported unless confirmed.',
      ),
    ).toBeInTheDocument()
  })

  it('keeps the attribution chip for a retained value with no level', () => {
    render(
      <FieldSourceChip
        batch={batch}
        label="Frequency"
        field={field({ kind: 'step', step: 'research', proposal_id: id(9) }, '16 MHz')}
      />,
    )

    expect(
      screen.getByRole('button', { name: 'Source: Research, Proposed. Show details.' }),
    ).toBeInTheDocument()
  })

  it('says a field could not be determined, with the reason and no level', () => {
    render(
      <FieldSourceChip
        batch={batch}
        label="Date code"
        field={field(
          {
            kind: 'undetermined',
            step: 'examine',
            proposal_id: id(9),
            why: 'The code is scratched off.',
          },
          null,
        )}
      />,
    )

    expect(
      screen.getByRole('button', { name: 'Date code: could not determine. Show why.' }),
    ).toBeInTheDocument()
    expect(screen.getByText('The code is scratched off.')).toBeInTheDocument()
    expect(screen.queryByText(/confidence/)).not.toBeInTheDocument()
  })

  it('shows the operator’s own value as theirs, with no level', () => {
    render(<FieldSourceChip batch={batch} label="Condition" field={field({ kind: 'operator' })} />)

    expect(
      screen.getByRole('button', { name: 'Source: You, Your edit. Show details.' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/confidence/)).not.toBeInTheDocument()
  })
})
