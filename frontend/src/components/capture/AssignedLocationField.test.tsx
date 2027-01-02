import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureAssignedLocationChangeDto,
  CaptureAssignedLocationDto,
} from '@invimport/contracts'
import { batch, context, observedLocation } from '#/test/operator-review'
import { pickOption, picker } from '#/test/picker'
import { render } from '#/test/render'
import { AssignedLocationField } from './AssignedLocationField'

const drawer = {
  observation_id: observedLocation,
  target_context_id: context,
  model: 'location' as const,
  pk: '43',
}

function show(value: CaptureAssignedLocationDto | undefined, inline = false) {
  const onChange = vi.fn<(value: CaptureAssignedLocationChangeDto) => void>()
  const { container } = render(
    <AssignedLocationField
      label="Shared location"
      scope="Applies to 2 lots"
      value={value}
      batch={batch}
      inline={inline}
      onChange={onChange}
      onReading={vi.fn()}
    />,
  )

  return { container, onChange }
}

test('a location is assigned, or explicitly none', async () => {
  const { container, onChange } = show(undefined)
  expect(container).toHaveTextContent('No assignment')
  expect(container).toHaveTextContent('Applies to 2 lots')
  const user = userEvent.setup()
  await pickOption(user, 'Shared location', 'Drawer 4 (#43)')
  await pickOption(user, 'Shared location', 'Explicitly no location')

  expect(onChange.mock.calls).toEqual([[{ mode: 'set', value: drawer }], [{ mode: 'clear' }]])
})

test('an assignment shows its location, and can be taken off', async () => {
  const { container, onChange } = show({ mode: 'set', value: drawer }, true)
  expect(container).toHaveTextContent('Drawer 4 (#43)')
  await pickOption(userEvent.setup(), 'Shared location', 'No assignment')
  expect(onChange.mock.calls).toEqual([[{ mode: 'unset' }]])
})

test('explicitly no location is not the same as no assignment', () => {
  const { container } = show({ mode: 'clear' })
  expect(container).toHaveTextContent('Explicitly no location')
  expect(picker('Shared location')).toBeEnabled()
})
