import { useRef } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { ClosedFormContext, ReloadContext } from '#/context'
import { createEdits } from '#/edits/edits'
import { partName } from '#/edits/part-text'
import { partA, readBatch } from '#/test/records-stage'
import { captureSnapshot } from '@invimport/contracts/testing'
import { SaveRow, useFieldDraft, useRecordSave } from './draft'
import { KeptForm } from './KeptForm'
import { render } from '#/test/render'

type FieldProps = { saved: string; disabled: boolean; report: (dirty: boolean) => void }

function Field({ saved, disabled, report }: FieldProps) {
  const { value, setValue } = useFieldDraft(saved, report)
  const { send, problem, busy, retry } = useRecordSave(batch, async () => false)
  const note = { kind: 'note' as const, subject_id: null, text: value }
  return (
    <>
      <input
        aria-label="Value"
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
      />
      <SaveRow
        disabled={disabled}
        busy={busy}
        problem={problem}
        retry={retry}
        onSave={() => void send(note)}
      />
    </>
  )
}

const report = vi.fn()

const batch = captureSnapshot({})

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

it('offers no reload for a refused save once nothing can be saved', async () => {
  const record = (saved: string | null) => (
    <ReloadContext.Provider value={async () => true}>
      <Record saved={saved} />
    </ReloadContext.Provider>
  )

  const reload = () => screen.queryByRole('button', { name: /^Load current values/ })

  const { rerender } = render(record('Carbon'))
  await userEvent.type(value()!, ' film')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(reload()).toBeVisible()
  rerender(record(null))
  expect(value()).toHaveValue('Carbon film')
  expect(reload()).toBeNull()
})

it('reads how a save ended before it drops a form, also inside one that closed', async () => {
  const load = vi.fn(async () => true)
  const edits = createEdits()
  edits.read(readBatch)
  const name = partName(partA)
  edits.type(name, 'Mine', name.read(readBatch)!)
  await edits.save(name, { send: async () => null, forget: () => {} })

  const record = (saved: string | null) => (
    <ReloadContext.Provider value={load}>
      <ClosedFormContext.Provider value={true}>
        <Record saved={saved} />
      </ClosedFormContext.Provider>
    </ReloadContext.Provider>
  )

  const { rerender } = render(record('Carbon'), { edits })
  await userEvent.type(value()!, ' film')
  rerender(record(null))
  await userEvent.click(screen.getByRole('button', { name: 'Discard this change' }))
  expect(load).toHaveBeenCalledOnce()
  expect(value()).toBeNull()
})
