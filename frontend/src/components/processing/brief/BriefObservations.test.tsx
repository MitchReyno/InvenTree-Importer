import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { briefCorrection, viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { briefObservation, H } from '#/test/session-history'
import { BriefObservations } from './BriefObservations'

const label = (version: string) => (version === H.version ? 'Bench bag' : 'Another photo')

test('an observation says where it was read, with its own corrections beneath it', () => {
  const view = viewOf(
    briefObservation(H.observation, ['1N4007'], { visible_count: 9 }),
    briefCorrection(),
    briefCorrection({ observation_id: H.part, after: { markings: ['LM358N'] } }),
  )
  render(
    <BriefObservations
      rows={view.observations}
      corrections={view.corrections}
      evidenceLabel={label}
    />,
  )

  const own = screen.getByRole('list', { name: 'Your corrections' })
  expect(own.parentElement).toHaveTextContent(/^Bench bag, page 1 · 9 visible: 1N4007/)
  expect(within(own).getAllByRole('listitem')).toHaveLength(1)
  expect(own).toHaveTextContent('Corrected to: 1N4007')
  // One to an observation the brief doesn't list stands on its own.
  const all = screen.getByRole('list', { name: 'Observations' })
  expect(within(all).getAllByRole('listitem').at(-1)).toHaveTextContent('Corrected to: LM358N')
})

test('an uncounted observation gives no count, and an uncorrected one no corrections', () => {
  const entry = briefObservation(H.observation, ['1N4007'])
  if (entry.kind !== 'observation') {
    throw new Error('expected an observation')
  }
  const view = viewOf({ ...entry, observation: { ...entry.observation, visible_count: null } })
  render(<BriefObservations rows={view.observations} corrections={[]} evidenceLabel={label} />)

  expect(screen.getByRole('listitem')).toHaveTextContent(/^Bench bag, page 1: 1N4007$/)
  expect(screen.queryByRole('list', { name: 'Your corrections' })).toBeNull()
})

test('a brief with neither has no such section', () => {
  const { container } = render(
    <BriefObservations rows={[]} corrections={[]} evidenceLabel={label} />,
  )
  expect(container).toBeEmptyDOMElement()
})
