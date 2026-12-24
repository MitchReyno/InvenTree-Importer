import { screen } from '@testing-library/react'
import { useRef } from 'react'
import { expect, it } from 'vitest'
import { render } from '#/test/render'
import { focusAfter, useFocusOnLeaving } from './focus-after'

const page = (
  <>
    <h3 tabIndex={-1}>Changes</h3>
    <button type="button">Clear</button>
    <input aria-label="MPN" />
  </>
)

it('moves focus on from the pressed button, or from nowhere, but not from another field', () => {
  render(page)
  const [title, clear, mpn] = [
    screen.getByRole('heading'),
    screen.getByRole('button'),
    screen.getByRole('textbox'),
  ]
  clear.focus()
  focusAfter(clear, title)
  expect(title).toHaveFocus()
  title.blur()
  focusAfter(clear, title)
  expect(title).toHaveFocus()
  mpn.focus()
  focusAfter(clear, title)
  expect(mpn).toHaveFocus()
})

function Record({ open }: { open: boolean }) {
  const title = useRef<HTMLHeadingElement>(null)
  const { ref } = useFocusOnLeaving(title)
  return (
    <>
      <h2 ref={title} tabIndex={-1}>
        RES-0144
      </h2>
      <input aria-label="Name" />
      {open && (
        <section ref={ref}>
          <input aria-label="MPN" />
        </section>
      )}
    </>
  )
}

it('moves focus on from a section that goes, only while focus is in it', () => {
  const { rerender } = render(<Record open />)
  screen.getByLabelText('MPN').focus()
  rerender(<Record open />)
  expect(screen.getByLabelText('MPN')).toHaveFocus()
  rerender(<Record open={false} />)
  expect(screen.getByRole('heading')).toHaveFocus()
  rerender(<Record open />)
  screen.getByLabelText('Name').focus()
  rerender(<Record open={false} />)
  expect(screen.getByLabelText('Name')).toHaveFocus()
})
