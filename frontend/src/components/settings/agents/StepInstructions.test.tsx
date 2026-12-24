import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { STEP_INSTRUCTIONS_MAX_CHARACTERS } from '@invimport/contracts'
import { agentsPageCard } from '#/test/agents-page'
import { STAGE_LABEL } from './provider-form'

const NAME = `Instructions for ${STAGE_LABEL.research}`

/** Research's instructions box, holding `text`. */
async function box(text: string) {
  const page = await agentsPageCard('Provider and model per step', {
    stage_instructions: { research: text },
  })
  const step = within(page.card.getByRole('group', { name: STAGE_LABEL.research }))

  return { ...page, step, field: step.getByRole<HTMLTextAreaElement>('textbox', { name: NAME }) }
}

const cut = () => screen.queryByText(/The pasted text was cut at/)

test('the box says who reads it and how much it holds', async () => {
  const { field } = await box('Read the datasheet.')
  expect(field).toHaveAccessibleDescription(
    'Read by new Research sessions, after the app’s own rules. 19 / 1,000',
  )
})

test('a paste over the limit replaces the selection, keeping what follows it', async () => {
  const { field } = await box('Start MIDDLE end')
  await userEvent.click(field)
  field.setSelectionRange(6, 12)
  await userEvent.paste('x'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS))

  const kept = STEP_INSTRUCTIONS_MAX_CHARACTERS - 'Start  end'.length
  expect(field).toHaveValue(`Start ${'x'.repeat(kept)} end`)
  expect(field.selectionStart).toBe(6 + kept)
  expect(cut()).toBeVisible()
})

test('a symbol made of two code units counts as one, and is never split', async () => {
  const { field, step } = await box('a')
  await userEvent.click(field)
  await userEvent.paste('🔧'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS))
  expect(field).toHaveValue(`a${'🔧'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS - 1)}`)
  expect(step.getByText('1,000 / 1,000')).toBeVisible()
})

test('typing in a full box is undone where it was made', async () => {
  const full = `ab${'x'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS - 2)}`
  const { field } = await box(full)
  await userEvent.click(field)
  field.setSelectionRange(1, 1)
  await userEvent.keyboard('!')
  expect(field).toHaveValue(full)
  expect(field.selectionStart).toBe(1)
})

test('the cut is no longer said once the text changes', async () => {
  const { field } = await box('a')
  await userEvent.click(field)
  await userEvent.paste('x'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS + 1))
  expect(cut()).toBeVisible()
  await userEvent.keyboard('{Backspace}')
  expect(cut()).toBeNull()
})

test('typing, and a paste that fits, go in as they are', async () => {
  const { field } = await box('a')
  await userEvent.type(field, 'b')
  await userEvent.paste('c')
  expect(field).toHaveValue('abc')
  expect(cut()).toBeNull()
})

test('a step with no instructions opens an empty box to type in', async () => {
  const { card } = await agentsPageCard('Provider and model per step')
  const step = within(card.getByRole('group', { name: STAGE_LABEL.research }))
  expect(step.queryByRole('textbox', { name: NAME })).toBeNull()
  await userEvent.click(step.getByRole('button', { name: NAME }))
  expect(step.getByRole('textbox', { name: NAME })).toHaveFocus()
})
