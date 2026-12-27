import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { LeaveDialog } from './LeaveDialog'

type Props = Parameters<typeof LeaveDialog>[0]

function show(props: Pick<Props, 'sent' | 'count'> & Partial<Props>) {
  const [onKeep, onLeave] = [vi.fn(), vi.fn()]
  render(<LeaveDialog held={[]} onKeep={onKeep} onLeave={onLeave} {...props} />)

  return { dialog: screen.getByRole('dialog'), onKeep, onLeave }
}

test.each([
  [1, [], 'Discard 1 unsaved change?', /haven’t been saved\.$/],
  [
    2,
    ['the new key'],
    'Discard 2 unsaved changes?',
    /saved\. the new key will be thrown away too\./,
  ],
  [
    3,
    ['A', 'B', 'C'],
    'Discard 3 unsaved changes?',
    /saved\. A, B and C will be thrown away too\./,
  ],
])('%i unsent changes, holding %j, are named as lost', (count, held, title, words) => {
  const { dialog } = show({ sent: 'none', count, held })
  expect(dialog).toHaveAccessibleName(title)
  expect(dialog.querySelector('p')).toHaveTextContent(words)
})

test('a sent save is never said to be discarded', () => {
  const { dialog } = show({ sent: 'unknown', count: 0, held: ['the new key'] })
  expect(dialog).toHaveAccessibleName('Leave before this save is confirmed?')
  expect(dialog).toHaveTextContent('The save you sent may still be applied.')
  expect(dialog).not.toHaveTextContent(/discarded|thrown away/)
})

test.each([
  [1, '1 change made since hasn’t been sent and will be discarded.'],
  [2, '2 changes made since haven’t been sent and will be discarded.'],
])('changes made after an applied save are: %i', (count, words) => {
  const { dialog } = show({ sent: 'applied', count })
  expect(dialog).toHaveAccessibleName('Leave Agent settings?')
  expect(dialog).toHaveTextContent(`couldn’t be read back. ${words}`)
})

test('what a sent save doesn’t carry is still named as lost', () => {
  const { dialog } = show({ sent: 'applied', count: 1, held: ['the new key'] })
  expect(dialog).toHaveTextContent('will be discarded. the new key will be thrown away too.')
  expect(screen.getByRole('button', { name: 'Leave' })).toBeVisible()
})

test('staying and leaving are each their own button', async () => {
  const { onKeep, onLeave } = show({ sent: 'none', count: 1 })
  await userEvent.click(screen.getByRole('button', { name: 'Discard and leave' }))
  expect([onKeep.mock.calls.length, onLeave.mock.calls.length]).toEqual([0, 1])
  await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
  expect(onKeep).toHaveBeenCalledTimes(1)
})
