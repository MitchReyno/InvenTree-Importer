import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { expect, test } from 'vitest'
import type { CropAspect, CropForm } from '#/media/crop-model'
import { render } from '#/test/render'
import { MediaCropFields } from './MediaCropFields'

const frame = { centerX: 10, centerY: 20, width: 80, height: 50, degrees: 0 }

function Fields({ aspect, disabled }: { aspect: CropAspect; disabled: boolean }) {
  const form = useForm<CropForm>({ defaultValues: { frame, aspect } as CropForm })

  return (
    <MediaCropFields
      control={form.control}
      setValue={form.setValue}
      width={form.watch('frame.width')}
      aspect={form.watch('aspect')}
      disabled={disabled}
    />
  )
}

function show(aspect: CropAspect = 'free', disabled = false) {
  render(<Fields aspect={aspect} disabled={disabled} />)

  const field = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name })

  const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })

  return { set, value: (name: string) => field(name).value }
}

test('unlocked, each measurement changes alone', () => {
  const { set, value } = show()
  set('Width', '40')
  set('Clockwise angle', '1.5')
  expect(['Center X', 'Center Y', 'Width', 'Height', 'Clockwise angle'].map(value)).toEqual([
    '10',
    '20',
    '40',
    '50',
    '1.5',
  ])
})

test('locked, width and height keep the ratio, and nothing else moves them', () => {
  const { set, value } = show('4:3')
  set('Width', '40')
  expect(value('Height')).toBe('30')
  set('Height', '60')
  expect(value('Width')).toBe('80')
  set('Center X', '5')
  expect([value('Width'), value('Height')]).toEqual(['80', '60'])
})

test('locking a ratio sets the height from the width; unlocking changes nothing', async () => {
  const { value } = show()
  const ratio = screen.getByRole('combobox', { name: 'Aspect ratio' })
  await userEvent.selectOptions(ratio, 'Locked 16:9')
  expect(value('Height')).toBe('45')
  await userEvent.selectOptions(ratio, 'Unlocked')
  expect([value('Width'), value('Height')]).toEqual(['80', '45'])
})

test('an emptied measurement stays empty', () => {
  const { set, value } = show()
  set('Width', '')
  expect(value('Width')).toBe('')
})

test('nothing can be measured while the crop is saving', () => {
  show('free', true)
  expect(screen.getByRole('spinbutton', { name: 'Width' })).toBeDisabled()
})
