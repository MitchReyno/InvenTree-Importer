import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import { quantityOf, type NumberDraft, type SteppedFields } from '#/processing/stepped-answer'
import { render } from '#/test/render'
import { SuggestedQuantities } from './SuggestedQuantities'

const start: NumberDraft = {
  kind: 'number',
  value: '',
  basis: 'counted',
  picked: '',
  inWords: false,
  words: '',
}

function show() {
  const onEdited = vi.fn()
  const held = { draft: start }

  function Form() {
    const { control, register, watch } = useForm<SteppedFields>({
      defaultValues: { steps: [start] },
    })
    held.draft = watch('steps.0') as NumberDraft
    return (
      <SuggestedQuantities
        name="count"
        index={0}
        control={control}
        suggestions={[{ value: '33', detail: '25 + 8, as written' }, { value: '25' }]}
        draft={held.draft}
        another={<input aria-label="Another number" {...register('steps.0.value')} />}
        onEdited={onEdited}
      />
    )
  }

  render(<Form />)

  return { onEdited, quantity: () => quantityOf(held.draft) }
}

const pick = (name: RegExp | string) => userEvent.click(screen.getByRole('radio', { name }))

test('none is picked for the operator', () => {
  const { quantity } = show()
  expect(screen.getAllByRole('radio', { checked: false })).toHaveLength(3)
  expect(quantity()).toBe('')
})

test('a typed number survives trying a suggestion', async () => {
  const { quantity, onEdited } = show()
  await pick('Another number')
  await userEvent.type(screen.getByRole('textbox', { name: 'Another number' }), '40')
  expect(quantity()).toBe('40')

  await pick(/^33/)
  expect(quantity()).toBe('33')
  await pick('Another number')
  expect(screen.getByRole('textbox', { name: 'Another number' })).toHaveValue('40')
  expect(quantity()).toBe('40')
  expect(onEdited).toHaveBeenCalledTimes(3)
})
