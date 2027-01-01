import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureEdit } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { ReadingEdit } from './ReadingEdit'

type Observation = Parameters<typeof ReadingEdit>[0]['observation']
type Readings = Observation['readings']

const region = {
  kind: 'pixels',
  x: 10,
  y: 20,
  width: 300,
  height: 200,
  source_width: 4000,
  source_height: 3000,
} as const

const reading = (readings: Readings) =>
  ({
    id: H.observation,
    evidence_version_id: H.version,
    page: 1,
    region,
    readings,
  }) as Observation

const LM358 = { markings: ['LM358P', '2348'], text: 'TI' }

function show(readings: Readings = LM358, { save = vi.fn(async () => true), locked = false } = {}) {
  const onDirty = vi.fn()

  const edit = (next: Readings) => (
    <ReadingEdit
      observation={reading(next)}
      save={save as unknown as CaptureEdit}
      locked={locked}
      onDirty={onDirty}
    />
  )

  const view = render(edit(readings))

  return { save, onDirty, reread: (next: Readings) => view.rerender(edit(next)) }
}

const field = (name: RegExp) => screen.getByRole('textbox', { name })

const button = (name: RegExp) => screen.queryByRole('button', { name })

test('a correction keeps the kind of source, not the agent’s confidence', async () => {
  const { save } = show({ markings: ['100R'], source_kind: 'handwriting', confidence: 'low' })
  await userEvent.type(field(/^Marking 1 /), ' 1%')
  await userEvent.click(button(/^Save readings/)!)
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ readings: { markings: ['100R 1%'], source_kind: 'handwriting' } }),
    undefined,
    undefined,
    expect.any(Function),
  )
})

test('markings and text are saved trimmed, an emptied marking dropped', async () => {
  const { save, onDirty } = show()
  await userEvent.type(field(/^Marking 1 /), ' ')
  // Spacing alone would be saved as it was.
  expect(button(/^Save readings/)).toBeDisabled()
  await userEvent.type(field(/^Marking 1 /), 'N')
  await userEvent.clear(field(/^Marking 2 /))
  expect(onDirty).toHaveBeenLastCalledWith(true)
  await userEvent.click(button(/^Save readings/)!)

  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'observation',
        observation_id: H.observation,
        evidence_version_id: H.version,
        page: 1,
        region,
        readings: { markings: ['LM358P N'], text: 'TI' },
      },
      undefined,
      undefined,
      expect.any(Function),
    ],
  ])
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(button(/^Save readings/)).toBeDisabled()
})

test('a marking can be added, and other text cleared', async () => {
  const { save } = show({ markings: [], text: 'TI' })
  await userEvent.click(button(/^Add a marking/)!)
  await userEvent.type(field(/^Marking 1 /), 'NE555')
  await userEvent.clear(field(/^Text for/))
  await userEvent.click(button(/^Save readings/)!)
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ readings: { markings: ['NE555'] } }),
    undefined,
    undefined,
    expect.any(Function),
  )
})

test('a refused save keeps the draft, which can be discarded', async () => {
  const { onDirty } = show(LM358, { save: vi.fn(async () => false) })
  await userEvent.type(field(/^Text for/), ' Dallas')
  await userEvent.click(button(/^Save readings/)!)
  expect(field(/^Text for/)).toHaveValue('TI Dallas')
  expect(onDirty).toHaveBeenLastCalledWith(true)

  await userEvent.click(button(/^Discard/)!)
  expect(field(/^Text for/)).toHaveValue('TI')
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(button(/^Discard/)).toBeNull()
})

test('nothing can be typed while the save is on its way', async () => {
  const saving = deferred<boolean>()
  show(LM358, { save: vi.fn(() => saving.promise) })
  await userEvent.type(field(/^Text for/), 'x')
  await userEvent.click(button(/^Save readings/)!)
  expect(field(/^Marking 1 /)).toBeDisabled()
  expect(button(/^Discard/)).toBeDisabled()
  await act(async () => saving.resolve(true))
  expect(field(/^Marking 1 /)).toBeEnabled()
})

test('an untouched form follows newer readings, before and after a save', async () => {
  const { onDirty, reread } = show()
  reread({ ...LM358, text: 'Texas' })
  expect(field(/^Text for/)).toHaveValue('Texas')
  expect(onDirty).toHaveBeenLastCalledWith(false)

  await userEvent.type(field(/^Text for/), 'x')
  await userEvent.click(button(/^Save readings/)!)
  reread({ ...LM358, text: 'Texasx' })
  expect(onDirty).toHaveBeenLastCalledWith(false)
  reread({ ...LM358, text: 'Texas Instruments' })
  expect(field(/^Text for/)).toHaveValue('Texas Instruments')
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

test('newer readings leave what was typed, compared with them', async () => {
  const { onDirty, reread } = show()
  await userEvent.type(field(/^Text for/), ' Dallas')
  reread({ ...LM358, text: 'Texas' })
  expect(field(/^Text for/)).toHaveValue('TI Dallas')
  expect(onDirty).toHaveBeenLastCalledWith(true)
  await userEvent.click(button(/^Discard/)!)
  expect(field(/^Text for/)).toHaveValue('Texas')
})

test('another unsaved correction holds this one', () => {
  show(LM358, { locked: true })
  expect(field(/^Text for/)).toBeDisabled()
  expect(button(/^Add a marking/)).toBeDisabled()
})

test('at 32 markings no more can be added', () => {
  show({ markings: Array.from({ length: 32 }, (_, index) => `M${index}`) })
  expect(button(/^Add a marking/)).toBeNull()
})
