import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ConfidenceDto } from '@invimport/contracts'
import { ObservationReading } from './ObservationReading'

type Observation = Parameters<typeof ObservationReading>[0]['observation']

const show = (authorship: Observation['authorship'], confidence?: ConfidenceDto) =>
  render(
    <ObservationReading
      batchId="b"
      observation={{
        id: 'o',
        evidence_id: 'e',
        evidence_version_id: 'v',
        page: 1,
        region: {
          kind: 'pixels',
          x: 0,
          y: 0,
          width: 9,
          height: 9,
          source_width: 99,
          source_height: 99,
        },
        readings: { markings: ['LM337T'], ...(confidence ? { confidence } : {}) },
        visible_count: 2,
        status: 'active',
        lot_id: null,
        authorship,
      }}
    />,
  )

const operators = { name: /^Source: You, Your edit\./ }

describe('ObservationReading', () => {
  it('marks a reading the operator made or corrected as theirs', () => {
    const corrected = show({ origin: 'agent', operator_edited: true })
    expect(screen.getByRole('button', operators)).toBeInTheDocument()
    expect(corrected.container).toHaveTextContent('LM337T')
    expect(corrected.container).toHaveTextContent('2 visible')
    corrected.unmount()

    show({ origin: 'operator', operator_edited: false })
    expect(screen.getByRole('button', operators)).toBeInTheDocument()
  })

  it('opens its crop larger', () => {
    show({ origin: 'agent', operator_edited: false })
    expect(
      screen.getByRole('button', { name: /^Enlarge: Crop of the observation: .*LM337T/ }),
    ).toBeVisible()
  })

  it('keeps Examine’s level on a reading the operator only moved', () => {
    const { container } = show({ origin: 'agent', operator_edited: true }, 'high')

    expect(screen.queryByRole('button', operators)).not.toBeInTheDocument()
    expect(container).toHaveTextContent('High')
  })

  it('credits Examine with a reading it made', () => {
    show({ origin: 'agent', operator_edited: false })

    expect(screen.getByRole('button', { name: /^Source: Examine/ })).toBeInTheDocument()
  })
})
