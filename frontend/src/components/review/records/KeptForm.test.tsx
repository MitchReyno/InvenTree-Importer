import { useRef } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { useFieldDraft } from './draft'
import { KeptForm } from './KeptForm'
import { render } from '#/test/render'

type FieldProps = { saved: string; disabled: boolean; report: (dirty: boolean) => void }

function Field({ saved, disabled, report }: FieldProps) {
  const { value, setValue } = useFieldDraft(saved, report)
  return (
    <input
      aria-label="Value"
      value={value}
      disabled={disabled}
      onChange={(event) => setValue(event.target.value)}
    />
  )
}

const report = vi.fn()

function Record({ saved, dropped = false }: { saved: string | null; dropped?: boolean }) {
  const title = useRef<HTMLHeadingElement>(null)
  return (
    <>
      <h2 ref={title} tabIndex={-1}>
        Composition
      </h2>
      <KeptForm
        view={saved === null ? null : { saved }}
        why="It was removed."
        disabled={false}
        report={report}
        dropped={dropped}
        recordTitle={title}
      >
        {(view, form) => (
          <Field {...view} disabled={form.disabled} report={form.reportFor('value')} />
        )}
      </KeptForm>
    </>
  )
}

const value = () => screen.queryByLabelText('Value')

it('keeps a form with unsaved work, disabled, and says why and how to drop it', async () => {
  const { rerender } = render(<Record saved="Carbon" />)
  await userEvent.type(value()!, ' film')
  expect(screen.queryByRole('alert')).toBeNull()
  rerender(<Record saved={null} />)
  expect(value()).toHaveValue('Carbon film')
  expect(value()).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent(
    /It was removed\. Your unsaved change is kept/,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Discard this change' }))
  expect(value()).toBeNull()
  expect(screen.getByRole('heading')).toHaveFocus()
})

it('closes a clean form, and gives the record’s title the focus it held', async () => {
  const { rerender } = render(<Record saved="Carbon" />)
  await userEvent.click(value()!)
  rerender(<Record saved={null} />)
  expect(value()).toBeNull()
  expect(screen.getByRole('heading')).toHaveFocus()
})

it('leaves the notice to a record that is gone itself', async () => {
  const { rerender } = render(<Record saved="Carbon" />)
  await userEvent.type(value()!, ' film')
  rerender(<Record saved={null} dropped />)
  expect(value()).toHaveValue('Carbon film')
  expect(screen.queryByRole('alert')).toBeNull()
})
