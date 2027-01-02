import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ModalFrame, ModalTitle } from '#/components/ui'
import { choiceQuestion, Q, quantityQuestion } from '#/test/answered-questions'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { DrawerAnswers } from './DrawerAnswers'

type Props = Parameters<typeof DrawerAnswers>[0]

const labels = choiceQuestion()
const count = quantityQuestion()
const LABELS =
  'Session question: Are package labels reliable descriptions of their current contents?'
const COUNT = 'Session question: How many 1N4148 diodes are in the loose bag?'

/** The drawer's forms, with the drafts its owner keeps. */
function show(start: Partial<Props> = {}, answeredGroup = true) {
  const dirty = new Set<string>()
  const answer = vi.fn<Props['answer']>(async () => undefined)
  let props: Props = {
    batchId: 'batch',
    lotLabel: () => 'Packet A',
    questions: [labels, count],
    lookup: (id) => [labels, count].find((question) => question.id === id),
    captureRevision: '4',
    fresh: true,
    disabled: false,
    readOnly: false,
    saving: false,
    isDirty: (id) => dirty.has(id),
    otherAnswerDirty: (id) => [...dirty].some((other) => other !== id),
    answer,
    reportFor: (id) => (changed) => void (changed ? dirty.add(id) : dirty.delete(id)),
    fallback: (question) => <a href={`#${question.id}`}>Answer on the page</a>,
    ...start,
  }

  const drawer = () => (
    <ModalFrame labelledBy="drawer-title" onClose={() => undefined}>
      <ModalTitle id="drawer-title" tabIndex={-1}>
        Examine session
      </ModalTitle>
      {answeredGroup && (
        <h3 data-answered-heading tabIndex={-1}>
          Answered
        </h3>
      )}
      <button type="button">Elsewhere</button>
      <DrawerAnswers {...props} />
    </ModalFrame>
  )

  const view = render(drawer())

  return {
    answer,
    update: (next: Partial<Props>) => {
      props = { ...props, ...next }
      view.rerender(drawer())
    },
  }
}

const form = (name: string) => screen.queryByRole('form', { name })

const send = (name: string) => within(form(name)!).getByRole('button', { name: 'Send answer' })

const number = () => screen.getByLabelText('Quantity')

test('each open question gets a form, once Processing is read afresh', () => {
  const { update } = show({ fresh: false })
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getAllByRole('link', { name: 'Answer on the page' })).toHaveLength(2)
  update({ fresh: true })
  expect(form(LABELS)).toBeVisible()
  expect(form(COUNT)).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
})

test('a form for a session of several lots names its lot', () => {
  const { update } = show({ questions: [labels] })
  expect(screen.queryByText('Packet A')).toBeNull()
  update({ nameLots: true })
  expect(screen.getByText('Packet A')).toBeVisible()
  expect(form(LABELS.replace('question:', 'question for Packet A:'))).toBeVisible()
})

test('a draft keeps its form when the capture revision moves, and says it changed', async () => {
  const { update } = show()
  await userEvent.type(number(), '180')
  update({ captureRevision: '5' })
  expect(number()).toHaveValue('180')
  expect(form(COUNT)).toHaveTextContent(/changed/i)
})

test('a form with no draft follows the capture revision', async () => {
  const { answer, update } = show({ questions: [count] })
  update({ captureRevision: '5' })
  await userEvent.type(number(), '180')
  await userEvent.click(send(COUNT))
  expect(answer).toHaveBeenCalledOnce()
  expect(answer.mock.calls[0][0]).toBe(Q.question(6))
  expect(answer.mock.calls[0][1]).toMatchObject({ expected_capture_revision: '5' })
})

test('a question that closes takes its form along, unless it holds a draft', async () => {
  const { update } = show()
  await userEvent.type(number(), '180')
  update({ questions: [], lookup: () => undefined })
  expect(form(LABELS)).toBeNull()
  expect(number()).toHaveValue('180')
})

test('while one form holds a draft the others wait for it', async () => {
  const { update } = show()
  await userEvent.type(number(), '180')
  // The page renders again as the draft is reported.
  update({})
  const words = 'Save or discard the other answer first; saving it reloads Processing.'
  expect(within(form(LABELS)!).getByText(words)).toBeVisible()
  expect(within(form(COUNT)!).queryByText(words)).toBeNull()
})

/** Sends the count, whose question then closes. */
async function sendCount({ answer, update }: ReturnType<typeof show>, left: Props['questions']) {
  await userEvent.type(number(), '180')
  await userEvent.click(send(COUNT))
  await waitFor(() => expect(answer).toHaveBeenCalledOnce())
  update({ questions: left, captureRevision: '5' })
}

test('once an answer is saved, focus moves to the next form', async () => {
  await sendCount(show({ questions: [count, labels] }), [labels])
  await waitFor(() => expect(form(LABELS)).toContainElement(document.activeElement as HTMLElement))
})

test('and to the answered group after the last', async () => {
  await sendCount(show({ questions: [count] }), [])
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Answered' })).toHaveFocus())
})

test('or to the drawer’s title, with no answered group to show', async () => {
  await sendCount(show({ questions: [count] }, false), [])
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Examine session' })).toHaveFocus(),
  )
})

test('focus the operator has moved meanwhile stays where it is', async () => {
  const saving = deferred<undefined>()
  const { update } = show({ questions: [count, labels], answer: () => saving.promise })
  await userEvent.type(number(), '180')
  await userEvent.click(send(COUNT))
  await act(async () => saving.resolve(undefined))
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
  act(() => elsewhere.focus())
  update({ questions: [labels], captureRevision: '5' })
  expect(elsewhere).toHaveFocus()
})

test('a drawer opened again after an answer waits for its fresh read to move focus', async () => {
  const { update } = show({ questions: [labels], fresh: false, focusNext: true })
  expect(screen.queryByRole('form')).toBeNull()
  update({ fresh: true })
  await waitFor(() => expect(form(LABELS)).toContainElement(document.activeElement as HTMLElement))
})

test('a read that fails gives the move up', async () => {
  const { update } = show({ questions: [labels], fresh: false, focusNext: true })
  update({ readFailed: true })
  update({ readFailed: false, fresh: true })
  expect(form(LABELS)).toBeVisible()
  expect(form(LABELS)).not.toContainElement(document.activeElement as HTMLElement)
})

test('a conversation’s question shows its row only while no form asks it', () => {
  const row = { closed: <p>Asked: How many?</p>, asking: <p>Open lot in Review</p> }
  const { update } = show({ fresh: false, row })
  expect(screen.getByText('Asked: How many?')).toBeVisible()
  expect(screen.queryByText('Open lot in Review')).toBeNull()

  update({ fresh: true })
  expect(screen.queryByText('Asked: How many?')).toBeNull()
  expect(screen.getByText('Open lot in Review')).toBeVisible()

  update({ questions: [] })
  expect(screen.getByText('Asked: How many?')).toBeVisible()
})
