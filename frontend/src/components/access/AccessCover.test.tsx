import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { Dialog, Popover } from '#/components/ui'
import { accessControl, pageAfter } from '#/test/access-control'
import { AccessCover } from './AccessCover'

const access = accessControl({ page: pageAfter('configured', 'access_denied') })
let cover: (shown: boolean) => void

/** A workspace with an edit in a dialog or menu, which closing would lose. */
function Workspace({ kind, onClose }: { kind: 'dialog' | 'menu'; onClose: () => void }) {
  const [covered, setCovered] = useState(false)
  cover = setCovered
  const note = <input aria-label="Note" autoFocus />
  return (
    <>
      <p>Lot 3</p>
      {kind === 'dialog' ? (
        <Dialog title="Edit lot" onClose={onClose}>
          {note}
        </Dialog>
      ) : (
        <Popover label="Edit" open onOpenChange={onClose} trigger={<button>Open</button>}>
          {note}
        </Popover>
      )}
      {covered && <AccessCover access={access} outdated={false} />}
    </>
  )
}

test.each(['dialog', 'menu'] as const)(
  'an open %s is hidden with the page, and nothing done on the cover closes it',
  async (kind) => {
    const onClose = vi.fn()
    render(<Workspace kind={kind} onClose={onClose} />)
    const note = screen.getByLabelText('Note')
    act(() => note.focus())
    await userEvent.type(note, 'kept')

    act(() => cover(true))
    expect(screen.getByText('Lot 3')).not.toBeVisible()
    expect(note).not.toBeVisible()
    expect(screen.getByRole('heading', { name: /permissions required/ })).toHaveFocus()

    const check = screen.getByRole('button', { name: 'Check again' })
    await userEvent.click(check, { pointerEventsCheck: 0 })
    await userEvent.tab()
    await userEvent.keyboard('{Escape}')
    expect(access.checkAgain).toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    act(() => cover(false))
    expect(screen.getByText('Lot 3')).toBeVisible()
    expect(screen.getByLabelText('Note')).toHaveValue('kept')
    expect(note).toHaveFocus()
  },
)

test('something added to the page later is hidden too', () => {
  render(<Workspace kind="menu" onClose={() => undefined} />)
  act(() => cover(true))
  const late = document.createElement('div')
  late.textContent = 'Late dialog'
  document.body.append(late)
  expect(late).not.toBeVisible()
  late.remove()
})

test('the workspace’s shortcuts are off while it is covered', () => {
  const shortcut = vi.fn()
  document.addEventListener('keydown', shortcut)
  render(<Workspace kind="menu" onClose={() => undefined} />)
  act(() => cover(true))
  fireEvent.keyDown(screen.getByRole('heading'), { key: 'j' })
  expect(shortcut).not.toHaveBeenCalled()
  act(() => cover(false))
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(shortcut).toHaveBeenCalledOnce()
  document.removeEventListener('keydown', shortcut)
})

test('a dialog opening underneath can’t hide the cover from screen readers', async () => {
  render(<AccessCover access={access} outdated={false} />)
  const container = screen.getByRole('heading').closest('[data-access-cover]')!
  container.setAttribute('aria-hidden', 'true')
  await waitFor(() => expect(container).not.toHaveAttribute('aria-hidden'))
})
