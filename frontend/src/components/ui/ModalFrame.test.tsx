import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { ModalFrame, ModalTitle, OPEN_MODAL_SELECTOR } from './ModalFrame'

type Props = Omit<Parameters<typeof ModalFrame>[0], 'onClose' | 'children'>

function show(props: Props = {}, content: ReactNode = <button type="button">Save</button>) {
  const onClose = vi.fn()
  render(
    <ModalFrame onClose={onClose} {...props}>
      {/* Without one, the title keeps the id the frame gives it. */}
      <ModalTitle {...(props.labelledBy ? { id: props.labelledBy } : {})}>Crop photo</ModalTitle>
      {content}
    </ModalFrame>,
  )

  return onClose
}

const dialog = () => screen.getByRole('dialog', { name: 'Crop photo' })

test('it is a modal dialog, named by its title', () => {
  show()
  expect(dialog()).toHaveAttribute('aria-modal', 'true')
  expect(dialog().matches(OPEN_MODAL_SELECTOR)).toBe(true)
})

test('an editor can keep Escape from closing it, but not the backdrop', async () => {
  const onClose = show({ closeOnEscape: false })
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.click(dialog().previousElementSibling!)
  expect(onClose).toHaveBeenCalledOnce()
})

test('otherwise Escape closes it', async () => {
  const onClose = show()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledOnce()
})

test('it opens on its first control that can be used', () => {
  show(
    {},
    <>
      <button type="button" disabled>
        Undo
      </button>
      <input type="hidden" />
      <textarea aria-label="Note" />
      <button type="button">Save</button>
    </>,
  )
  expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus()
})

test('a control that takes focus itself keeps it', () => {
  show(
    {},
    <>
      <button type="button">Cancel</button>
      <input aria-label="Reason" autoFocus />
    </>,
  )
  expect(screen.getByRole('textbox', { name: 'Reason' })).toHaveFocus()
})

test('a notice comes before the content', () => {
  show({ notice: <p>The crop was refused.</p> })
  const notice = screen.getByText('The crop was refused.')
  const title = screen.getByText('Crop photo')
  expect(notice.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})

test('it can be labelled before Radix finds its title', () => {
  show({ labelledBy: 'crop-title' })
  expect(dialog()).toHaveAttribute('aria-labelledby', 'crop-title')
})

test.each(['center', 'side'] as const)('it says it sits at the %s', (placement) => {
  show({ placement })
  expect(dialog()).toHaveAttribute('data-placement', placement)
})
