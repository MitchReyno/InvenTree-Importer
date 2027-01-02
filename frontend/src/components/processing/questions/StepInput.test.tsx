import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import type { QuestionViewStep } from '@invimport/contracts'
import { questionView } from '@invimport/contracts'
import {
  ANOTHER_NUMBER,
  emptyDraft,
  OTHER_OPTION,
  STEP_TEXT_MAX_CHARACTERS,
  type StepDraft,
  type SteppedFields,
} from '#/processing/stepped-answer'
import { choiceQuestion, quantityQuestion } from '#/test/answered-questions'
import { render } from '#/test/render'
import { StepInput } from './StepInput'

const [choice] = questionView(choiceQuestion()).steps
const [number] = questionView(quantityQuestion()).steps
const text: QuestionViewStep = { ...number, answer: { kind: 'text' } }

function show(step: QuestionViewStep, start: Partial<StepDraft> = {}, refusal?: string) {
  const onEdited = vi.fn()
  const held: { draft?: StepDraft } = {}

  function Form() {
    const { register, control, watch } = useForm<SteppedFields>({
      defaultValues: { steps: [{ ...emptyDraft(step), ...start } as StepDraft] },
    })
    const draft = watch('steps.0')
    held.draft = draft
    return (
      <StepInput
        step={step}
        index={0}
        draft={draft}
        register={register}
        control={control}
        idPrefix="q"
        onEdited={onEdited}
        refusal={refusal}
      />
    )
  }

  render(<Form />)

  return { onEdited, draft: () => held.draft }
}

const field = (name: string) => screen.getByRole('textbox', { name })

const tooLong = 'x'.repeat(STEP_TEXT_MAX_CHARACTERS + 1)

test('an option is chosen, and “something else” asks for words', async () => {
  const { draft, onEdited } = show(choice)
  await userEvent.click(screen.getByRole('radio', { name: /Contents verified/ }))
  expect(draft()).toMatchObject({ option: 'verified' })
  expect(onEdited).toHaveBeenCalledOnce()
  expect(screen.queryByRole('textbox')).toBeNull()

  await userEvent.click(screen.getByRole('radio', { name: /Something else…/ }))
  await userEvent.type(field('In your own words'), 'Half')
  expect(draft()).toMatchObject({ other: 'Half' })
})

test('a question that takes only its options offers no other', () => {
  if (choice.answer.kind !== 'choice') {
    throw new Error('fixture_not_a_choice')
  }
  show({ ...choice, answer: { ...choice.answer, other: false } })
  expect(screen.getAllByRole('radio')).toHaveLength(2)
})

test('a quantity is checked as it is typed, and says how it was found', async () => {
  const { draft, onEdited } = show(number)
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.type(field('Quantity'), 'about 5')
  expect(field('Quantity')).toBeInvalid()
  expect(field('Quantity')).toHaveAccessibleDescription(/Enter just the number/)
  await userEvent.clear(field('Quantity'))
  await userEvent.type(field('Quantity'), '5')
  expect(field('Quantity')).toBeValid()
  expect(screen.queryByRole('alert')).toBeNull()

  onEdited.mockClear()
  await userEvent.click(screen.getByRole('button', { name: 'Estimated' }))
  expect(draft()).toMatchObject({ value: '5', basis: 'estimated' })
  expect(onEdited).toHaveBeenCalledOnce()
})

test('a quantity can be given in words instead, and back again', async () => {
  const { draft } = show(number, { value: 'about 5' })
  await userEvent.click(screen.getByRole('button', { name: /Answer in words$/ }))
  // The unfinished number no longer matters.
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText(/leaves the lot’s quantity as it is/)).toBeVisible()
  await userEvent.type(field('Your answer in words'), 'A handful')
  expect(draft()).toMatchObject({ inWords: true, words: 'A handful' })

  await userEvent.click(screen.getByRole('button', { name: 'Give a number instead' }))
  expect(field('Quantity')).toHaveValue('about 5')
})

test.each<[string, QuestionViewStep, Partial<StepDraft>]>([
  ['Your answer', text, { text: tooLong }],
  ['Your answer in words', number, { inWords: true, words: tooLong }],
  ['In your own words', choice, { option: OTHER_OPTION, other: tooLong }],
])('“%s” says when it is too long', (name, step, start) => {
  show(step, start)
  expect(field(name)).toBeInvalid()
  expect(field(name)).toHaveAccessibleDescription(
    `Keep it to ${STEP_TEXT_MAX_CHARACTERS} characters.`,
  )
})

test('length is counted in characters, so an emoji counts once', () => {
  show(text, { text: '🔧'.repeat(STEP_TEXT_MAX_CHARACTERS) })
  expect(field('Your answer')).toBeValid()
  expect(screen.queryByRole('alert')).toBeNull()
})

test.each<[string, QuestionViewStep, Partial<StepDraft>]>([
  ['a choice', choice, {}],
  ['a number', number, {}],
  ['words for a number', number, { inWords: true }],
  ['text', text, {}],
])('a refusal of %s is shown at the step', (_case, step, start) => {
  show(step, start, 'That quantity can’t be saved.')
  expect(screen.getByRole('alert')).toHaveTextContent('That quantity can’t be saved.')
})

const suggested: QuestionViewStep = {
  ...number,
  answer: {
    kind: 'number',
    suggestions: [{ value: '33', detail: '25 + 8, as written on the tape' }, { value: '25' }],
  },
}

test('a suggested quantity is picked with one click', async () => {
  const { draft, onEdited } = show(suggested)
  expect(screen.queryByRole('textbox')).toBeNull()

  await userEvent.click(screen.getByRole('radio', { name: /^33/ }))
  expect(draft()).toMatchObject({ picked: '33' })
  expect(screen.getByRole('radio', { name: /^33/ })).toBeChecked()
  expect(onEdited).toHaveBeenCalledOnce()
})

test('another number can always be typed, even one that was suggested', async () => {
  const { draft } = show(suggested)
  await userEvent.click(screen.getByRole('radio', { name: /^25/ }))
  await userEvent.click(screen.getByRole('radio', { name: 'Another number' }))
  expect(field('Another number')).toHaveValue('')

  await userEvent.type(field('Another number'), '33')
  expect(draft()).toMatchObject({ value: '33', picked: ANOTHER_NUMBER })
  expect(screen.getByRole('radio', { name: 'Another number' })).toBeChecked()

  await userEvent.type(field('Another number'), ' or so')
  expect(field('Another number')).toBeInvalid()
})

test('a suggested quantity still says how it was found, or gives way to words', async () => {
  const { draft } = show(suggested, { picked: '33' })
  await userEvent.click(screen.getByRole('button', { name: 'Estimated' }))
  expect(draft()).toMatchObject({ picked: '33', basis: 'estimated' })
  await userEvent.click(screen.getByRole('button', { name: /Answer in words$/ }))
  expect(field('Your answer in words')).toBeVisible()
})
