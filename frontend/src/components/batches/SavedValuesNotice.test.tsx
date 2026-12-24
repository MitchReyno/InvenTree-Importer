import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { SavedValuesNotice } from './SavedValuesNotice'

type Props = Parameters<typeof SavedValuesNotice>[0]

function show(labels: string[], dirty = labels.length > 0) {
  const [onTryNow, onDiscard] = [vi.fn(), vi.fn()]
  // The notice reads only what each change is called.
  const unsaved = labels.map((label) => ({ label })) as unknown as Props['unsaved']
  render(
    <SavedValuesNotice
      shownAt={Date.UTC(2026, 10, 2, 12)}
      dirty={dirty}
      unsaved={unsaved}
      onTryNow={onTryNow}
      onDiscard={onDiscard}
    />,
  )

  return { notice: screen.getByRole('status'), onDiscard, onTryNow }
}

test.each([
  [['Title'], 'Your unsaved changes to Title are kept.'],
  [['Title', 'Notes'], 'Your unsaved changes to Title and Notes are kept.'],
  [['Title', 'Notes', 'Title', 'Tags'], 'Your unsaved changes to Title, Notes and Tags are kept.'],
])('unsaved %j are named', (labels, words) => {
  const { notice } = show(labels)
  expect(notice).toHaveTextContent(words)
  expect(notice).not.toHaveTextContent('Showing what was loaded')
})

test('named changes can be dropped, and the read tried now', async () => {
  const { onDiscard, onTryNow } = show(['Title'])
  await userEvent.click(screen.getByRole('button', { name: 'Try now' }))
  expect([onTryNow.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 0])
  await userEvent.click(screen.getByRole('button', { name: 'Discard my changes' }))
  expect(onDiscard).toHaveBeenCalledTimes(1)
})

test('changes nothing names are kept but can’t be dropped here', () => {
  const { notice } = show([], true)
  expect(notice).toHaveTextContent('Your unsaved changes are kept. Trying again…')
  expect(screen.getAllByRole('button')).toHaveLength(1)
})

test('with nothing unsaved it says when the values shown were loaded', () => {
  const { notice } = show([])
  expect(notice).toHaveTextContent('Showing what was loaded at')
  expect(notice.querySelector('time')).toHaveAttribute('datetime', '2026-11-02T12:00:00.000Z')
  expect(notice).not.toHaveTextContent('unsaved')
})
