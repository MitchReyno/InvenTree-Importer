import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import type { ProvenanceFileFact } from '@invimport/contracts'
import { render } from '#/test/render'
import { PlannedProvenanceFiles } from './PlannedProvenanceFiles'

/** The words that tell the operator of each fact a file holds. */
const SAID: Record<ProvenanceFileFact, string> = {
  record: 'a JSON file that says what the round did to the record',
  steps: 'each step and how it ended',
  values: 'each value sent, stock notes included',
  replaced: 'any value that one replaced',
  givers:
    'who each value came from (you, an agent or the app), its sources, how sure an agent was of it',
  sources: 'its sources',
  files: 'the names and web addresses of the photos and documents behind it',
  batch: 'the names of the batch',
  lots: 'of the record’s lots',
  round: 'the round’s number and times',
  related: 'the other records made or changed for those lots',
  ids: 'the app’s IDs for these',
}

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
  expect(screen.getByText('They are for 10 Parts and 30 stock items.')).not.toBeVisible()

  await userEvent.click(screen.getByText('What a provenance file holds'))

  expect(screen.getByText('They are for 10 Parts and 30 stock items.')).toBeVisible()
  for (const words of Object.values(SAID)) {
    expect(screen.getByText((text) => text.includes(words))).toBeVisible()
  }
  // The stock item's proposed notes are built from the lot's, the batch's and the markings.
  expect(
    screen.getByText(
      /^It leaves out the photos and documents themselves\. Notes, messages and transcribed markings are in it only where a value or a name repeats them, as the stock item’s notes often do\./,
    ),
  ).toBeVisible()
  expect(screen.getByText(/^The files are sent once the round has finished/)).toBeVisible()
})

it('a plan without provenance files says nothing of them', () => {
  const { container } = render(<PlannedProvenanceFiles counts={undefined} />)
  expect(container).not.toHaveTextContent(/provenance/)
})
