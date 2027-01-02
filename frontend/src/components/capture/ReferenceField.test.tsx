import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObserve, Reference } from '#/capture/types'
import { batch, context, observedLocation } from '#/test/operator-review'
import { pickOption, picker, searchAndPick } from '#/test/picker'
import { place, readId, renderGaining, stockedPart } from '#/test/inventree-picks'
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
      onReading={vi.fn()}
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
  await pickOption(user, 'Location selection', 'Drawer 4 (#43)')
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
    'Drawer 4 (#43)',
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
  expect(screen.getByText('Drawer 4 (#43)')).toBeVisible()
})

test('a search that matches nothing names what was searched', async () => {
  show({ mode: 'unset' })
  await userEvent.type(picker('Location selection'), 'zzz')
  expect(await screen.findByText('No match in this batch’s locations')).toBeVisible()
})

test('a record is read by its number, which chooses nothing', async () => {
  const { observe, onChange } = show({ mode: 'unset' })
  await userEvent.type(screen.getByRole('textbox', { name: 'Location record ID' }), '51')
  await userEvent.click(screen.getByRole('button', { name: 'Read location' }))
  expect(observe.mock.calls).toEqual([['location', '51']])
  expect(onChange).not.toHaveBeenCalled()
})

test.each([
  ['Location', 'location', place('51', 'Lab/Shelf 2'), 'shelf', 'Shelf 2 · Lab/Shelf 2 (#51)'],
  ['Existing Part', 'part', stockedPart('51', 'BC547', 'TR-9'), 'tr-9', 'BC547 · TR-9 (#51)'],
  ['Existing Part', 'part', stockedPart('51', 'BC547', '', false), '51', 'BC547 · inactive (#51)'],
] as const)('a %s is found in InvenTree and read when picked', async (...given) => {
  const [title, model, record, typed, option] = given
  const onChange = vi.fn()
  const { user, observe } = renderGaining(
    (shown) => (
      <ReferenceField
        title={title}
        model={model}
        value={{ mode: 'unset' }}
        defaults
        batch={shown}
        onChange={onChange}
        onReading={vi.fn()}
        observe={vi.fn()}
      />
    ),
    { batch, inventree: [record] },
  )
  await searchAndPick(user, `${title} selection`, typed, option)
  expect(observe.mock.calls.map(([kind, pk]) => [kind, pk])).toEqual([[model, '51']])
  expect(onChange.mock.calls).toEqual([
    [
      {
        mode: 'set',
        value: { observation_id: readId('51'), target_context_id: context, model, pk: '51' },
      },
    ],
  ])
})
