import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { batch, operatorOrigin, partA } from '#/test/records-stage'
import { render } from '#/test/render'
import type { Save } from './draft'
import { PartDescriptionField } from './PartDescriptionField'

/** The batch once Part A's description is `value`. */
const holding = (value: string) =>
  ({
    ...batch,
    parts: batch.parts.map((part) =>
      part.id === partA && part.choice.mode === 'create'
        ? {
            ...part,
            choice: {
              ...part.choice,
              spec: { ...part.choice.spec, description: value || undefined },
            },
          }
        : part,
    ),
  }) as CaptureSnapshotDto

function show(saved = 'Through-hole') {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const field = (value: string) => (
    <PartDescriptionField
      batch={holding(value)}
      partId={partA}
      saved={value}
      save={save}
      disabled={false}
      report={report}
    />
  )

  const view = render(field(saved))

  return { save, report, savedElsewhere: (value: string) => view.rerender(field(value)) }
}

const box = () => screen.getByRole('textbox', { name: 'Description' })

const button = () => screen.getByRole('button', { name: 'Save description' })

const edit = (value: string | null, base: string | null) => ({
  kind: 'record',
  target: { kind: 'part', part_subject_id: partA },
  operation: { op: 'set_description', value, base },
})

test('a description is saved on one line, over the one it replaces', async () => {
  const { save, report } = show()
  expect(button()).toBeDisabled()
  expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
  await userEvent.clear(box())
  await userEvent.click(box())
  await userEvent.paste('  Carbon film,\n through-hole ')
  expect(report).toHaveBeenLastCalledWith(true)
  await userEvent.click(button())

  expect(save.mock.calls).toEqual([[edit('Carbon film, through-hole', 'Through-hole')]])
})

test('an emptied description is saved as none', async () => {
  const { save } = show()
  await userEvent.clear(box())
  await userEvent.click(button())

  expect(save.mock.calls).toEqual([[edit(null, 'Through-hole')]])
})

test('one over InvenTree’s 250 characters waits for a shorter one', async () => {
  show()
  await userEvent.clear(box())
  await userEvent.click(box())
  await userEvent.paste('x'.repeat(251))
  expect(button()).toBeDisabled()
  await userEvent.type(box(), '{Backspace}')
  expect(button()).toBeEnabled()
})

test('a description saved elsewhere meanwhile must be kept or taken first', async () => {
  const { save, savedElsewhere } = show()
  await userEvent.type(box(), ', 5%')
  savedElsewhere('')
  const changed = screen.getByRole('group', {
    name: 'Description changed since you started editing',
  })
  expect(changed).toHaveTextContent('now empty.')
  expect(button()).toBeDisabled()

  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
  await userEvent.click(button())
  expect(save.mock.calls).toEqual([[edit('Through-hole, 5%', null)]])
})

test('taking the new description drops the draft', async () => {
  const { report, savedElsewhere } = show()
  await userEvent.type(box(), ', 5%')
  savedElsewhere('Axial')
  await userEvent.click(screen.getByRole('button', { name: 'Take the new value' }))
  expect(box()).toHaveValue('Axial')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('the saved description says where it came from', () => {
  render(
    <PartDescriptionField
      batch={batch}
      partId={partA}
      saved="Through-hole"
      field={{ name: 'description', value: 'Through-hole', origin: operatorOrigin }}
      save={vi.fn<Save>()}
      disabled={false}
      report={vi.fn()}
    />,
  )
  expect(screen.getByRole('button', { name: /^Source: / })).toBeVisible()
})
