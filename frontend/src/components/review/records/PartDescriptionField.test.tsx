import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { partDescription } from '#/edits/part-text'
import { drawLive } from '#/test/live-batch'
import { batch, operatorOrigin, partA } from '#/test/records-stage'
import { render } from '#/test/render'
import { PartDescriptionField } from './PartDescriptionField'

const description = partDescription(partA)

function show() {
  const report = vi.fn()
  const page = drawLive((batch) => (
    <PartDescriptionField
      batch={batch}
      partId={partA}
      shown={description.read(batch)!}
      of="Carbon film resistor"
      disabled={false}
      report={report}
    />
  ))

  return {
    ...page,
    report,
    savedElsewhere: (next: string | null) => page.savedElsewhere(description, next),
  }
}

const box = () => screen.getByRole('textbox', { name: 'Description' })

const button = () => screen.getByRole('button', { name: 'Save description' })

const edit = (value: string | null, base: string | null) => ({
  kind: 'record',
  target: { kind: 'part', part_subject_id: partA },
  operation: { op: 'set_description', value, base },
})

test('a description is saved on one line, over the one it replaces', async () => {
  const { changes, report } = show()
  expect(button()).toBeDisabled()
  expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
  await userEvent.clear(box())
  await userEvent.click(box())
  await userEvent.paste('  Carbon film,\n through-hole ')
  expect(report).toHaveBeenLastCalledWith(true, [
    expect.objectContaining({ label: 'Carbon film resistor · description' }),
  ])
  await userEvent.click(button())

  expect(changes()).toEqual([edit('Carbon film, through-hole', 'Through-hole')])
  expect(box()).toHaveValue('Carbon film, through-hole')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('an emptied description is saved as none', async () => {
  const { changes } = show()
  await userEvent.clear(box())
  await userEvent.click(button())

  expect(changes()).toEqual([edit(null, 'Through-hole')])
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
  const { changes, savedElsewhere } = show()
  await userEvent.type(box(), ', 5%')
  savedElsewhere(null)
  const changed = screen.getByRole('group', {
    name: 'Description changed since you started editing',
  })
  expect(changed).toHaveTextContent('now empty.')
  expect(button()).toBeDisabled()

  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
  await userEvent.click(button())
  expect(changes()).toEqual([edit('Through-hole, 5%', null)])
})

test('using the saved description drops the one typed', async () => {
  const { report, savedElsewhere } = show()
  await userEvent.type(box(), ', 5%')
  savedElsewhere('Axial')
  await userEvent.click(screen.getByRole('button', { name: 'Use the saved one' }))
  expect(box()).toHaveValue('Axial')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('the saved description says where it came from', () => {
  render(
    <PartDescriptionField
      batch={batch}
      partId={partA}
      shown="Through-hole"
      of="Carbon film resistor"
      field={{ name: 'description', value: 'Through-hole', origin: operatorOrigin }}
      disabled={false}
      report={vi.fn()}
    />,
  )
  expect(screen.getByRole('button', { name: /^Source: / })).toBeVisible()
})
