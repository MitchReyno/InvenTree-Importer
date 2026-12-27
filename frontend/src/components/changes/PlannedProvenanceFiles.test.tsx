import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { render } from '#/test/render'
import { PlannedProvenanceFiles } from './PlannedProvenanceFiles'

it('one line says how many files are attached, and opens to what they hold and leave out', async () => {
  render(
    <PlannedProvenanceFiles
      counts={[
        { model: 'part', count: '10' },
        { model: 'stockitem', count: '30' },
      ]}
    />,
  )
  expect(screen.getByText(/^Also attaches up to 40 provenance files/)).toBeVisible()
  expect(screen.getByText('10 Parts and 30 stock items.')).not.toBeVisible()

  await userEvent.click(screen.getByText('What a provenance file holds'))

  expect(screen.getByText('10 Parts and 30 stock items.')).toBeVisible()
  expect(screen.getByText(/each value sent, stock notes included/)).toBeVisible()
  expect(screen.getByText(/leaves out the photos and documents themselves, lot/)).toBeVisible()
  expect(screen.getByText(/^The files are sent once the round has finished/)).toBeVisible()
})

it('a plan without provenance files says nothing of them', () => {
  const { container } = render(<PlannedProvenanceFiles counts={undefined} />)
  expect(container).not.toHaveTextContent(/provenance/)
})
