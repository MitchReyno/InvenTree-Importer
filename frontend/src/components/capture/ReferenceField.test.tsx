import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObserve, Reference } from '#/capture/types'
import { batch, context, observedLocation } from '#/test/operator-review'
import { pickOption, picker } from '#/test/picker'
import { render } from '#/test/render'
import { ReferenceField } from './ReferenceField'

function show(value: Reference, defaults = false) {
  const onChange = vi.fn<(value: Reference) => void>()
  const observe = vi.fn<CaptureObserve>()
  render(
    <ReferenceField
      title="Location"
      model="location"
      value={value}
      defaults={defaults}
      batch={batch}
      onChange={onChange}
      observe={observe}
    />,
  )

  return { observe, onChange }
}

const options = async () => {
  await userEvent.click(picker('Location selection'))
  return screen.getAllByRole('option').map((option) => option.textContent)
}

test('an observed record or a plain choice is chosen', async () => {
  const { onChange } = show({ mode: 'unset' })
  const user = userEvent.setup()
  await pickOption(user, 'Location selection', 'Drawer 4 (#43) · observed')
  await pickOption(user, 'Location selection', 'Explicitly clear')

  expect(onChange.mock.calls).toEqual([
    [
      {
        mode: 'set',
        value: {
          observation_id: observedLocation,
          target_context_id: context,
          model: 'location',
          pk: '43',
        },
      },
    ],
    [{ mode: 'clear' }],
  ])
})

test('a lot can use the batch default, which the default itself can’t', async () => {
  show({ mode: 'inherit' })
  // Only locations are listed, not the batch's observed Parts.
  expect(await options()).toEqual([
    'Use batch default',
    'Not selected',
    'Explicitly unknown',
    'Explicitly clear',
    'Drawer 4 (#43) · observed',
  ])
})

test('the batch default lists no batch default', async () => {
  show({ mode: 'unset' }, true)
  expect(await options()).not.toContain('Use batch default')
})

test('a chosen record shows as the selection', () => {
  const value = {
    observation_id: observedLocation,
    target_context_id: context,
    model: 'location' as const,
    pk: '43',
  }
  show({ mode: 'set', value })
  expect(screen.getByText('Drawer 4 (#43) · observed')).toBeVisible()
})

test('a search that matches nothing names what was searched', async () => {
  show({ mode: 'unset' })
  await userEvent.type(picker('Location selection'), 'zzz')
  expect(await screen.findByText('No locations match')).toBeVisible()
})

test('a record is read by its number, which chooses nothing', async () => {
  const { observe, onChange } = show({ mode: 'unset' })
  await userEvent.type(screen.getByRole('textbox', { name: 'Location record ID' }), '51')
  await userEvent.click(screen.getByRole('button', { name: 'Read location' }))
  expect(observe.mock.calls).toEqual([['location', '51']])
  expect(onChange).not.toHaveBeenCalled()
})
