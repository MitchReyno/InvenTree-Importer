import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { UploadItem } from '#/media/useUploadQueue'
import { render } from '#/test/render'
import { UploadTile } from './UploadTile'

const item = (id: string, status: UploadItem['status'], reason?: string): UploadItem => ({
  id,
  name: `${id}.jpg`,
  pickId: 'pick',
  pickSize: 1,
  status,
  reason,
})

function show(items: UploadItem[], disabled = false) {
  const queue = { retry: vi.fn(), resume: vi.fn(), readAgain: vi.fn(), dismiss: vi.fn() }

  const grid = (shown: UploadItem[]) => (
    <section aria-label="Resistors" tabIndex={-1}>
      {shown.map((each) => (
        <UploadTile key={each.id} item={each} disabled={disabled} queue={queue} />
      ))}
    </section>
  )

  const view = render(grid(items))

  return { queue, update: (next: UploadItem[]) => view.rerender(grid(next)) }
}

const tile = (name: string) => screen.getByRole('group', { name: `Upload of ${name}` })

const names = () =>
  screen.queryAllByRole('button').map((button) => button.getAttribute('aria-label'))

test.each<[UploadItem['status'], RegExp, string[]]>([
  ['waiting', /Uploading…/, []],
  ['uploading', /Uploading…/, []],
  ['preparing', /Preparing…/, []],
  ['paused', /Upload paused/, ['Resume a.jpg', 'Discard a.jpg']],
  ['unread', /read it again rather than uploading/, ['Read a.jpg again']],
  ['ungrouped', /Added to Ungrouped/, ['Dismiss a.jpg']],
])('a file that is %s says so politely, with what can be done', (status, words, actions) => {
  show([item('a', status)])
  expect(screen.getByRole('status')).toHaveTextContent(words)
  expect(names()).toEqual(actions)
})

test.each<[UploadItem['status'], string, string[]]>([
  ['not_added', 'Not added. This file type isn’t supported.', ['Dismiss a.jpg']],
  [
    'unconfirmed',
    'Upload not confirmed. Retry sends the same request, so it cannot be added twice.',
    ['Retry a.jpg'],
  ],
])('a file that is %s interrupts', (status, words, actions) => {
  show([item('a', status, 'This file type isn’t supported.')])
  expect(screen.getByRole('alert')).toHaveTextContent(words)
  expect(names()).toEqual(actions)
})

test.each([
  ['paused', 'Resume a.jpg', 'resume'],
  ['unconfirmed', 'Retry a.jpg', 'retry'],
  ['unread', 'Read a.jpg again', 'readAgain'],
] as const)(
  'a %s file is sent on its way, and its tile keeps focus',
  async (status, name, sent) => {
    const { queue } = show([item('a', status)])
    await userEvent.click(screen.getByRole('button', { name }))
    expect(queue[sent].mock.calls).toEqual([['a']])
    expect(tile('a.jpg')).toHaveFocus()
  },
)

test('while reads are behind, a file can’t be sent but can be let go', async () => {
  const { queue } = show([item('a', 'paused')], true)
  expect(screen.getByRole('button', { name: 'Resume a.jpg' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Discard a.jpg' }))
  expect(queue.dismiss.mock.calls).toEqual([['a']])
})

test('dismissing moves focus to the next tile, then the previous, then the group', async () => {
  const [first, second] = [item('a', 'ungrouped'), item('b', 'ungrouped')]
  const { update } = show([first, second])

  const dismiss = (name: string) => screen.getByRole('button', { name: `Dismiss ${name}` })

  await userEvent.click(dismiss('a.jpg'))
  expect(dismiss('b.jpg')).toHaveFocus()
  await userEvent.click(dismiss('b.jpg'))
  expect(dismiss('a.jpg')).toHaveFocus()

  update([first])
  await userEvent.click(dismiss('a.jpg'))
  expect(screen.getByRole('region', { name: 'Resistors' })).toHaveFocus()
})

test('a tile that leaves with focus hands it to its group', async () => {
  const { update } = show([item('a', 'unconfirmed')])
  await userEvent.click(screen.getByRole('button', { name: 'Retry a.jpg' }))
  update([])
  expect(screen.getByRole('region', { name: 'Resistors' })).toHaveFocus()
})

test('one that leaves without it takes none', () => {
  const { update } = show([item('a', 'uploading')])
  update([])
  expect(document.body).toHaveFocus()
})
