import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { OperatorIssueDto } from '@invimport/contracts'
import type { ProblemAction } from '#/operator/problem-actions'
import type { OperatorReviewClient } from '#/operator/types'
import { a, approvedLot, batch, operatorReview } from '#/test/operator-review'
import { render } from '#/test/render'
import { IssuePanel } from './IssuePanel'

type Props = Parameters<typeof IssuePanel>[0]

const [packetA, packetB] = operatorReview.lots
const [part] = batch.parts
const [warning] = packetB.issues

const blocking = (code: string, message: string): OperatorIssueDto => ({
  ...warning,
  code,
  message,
  severity: 'blocking',
  dependency_digest: null,
})

const quantity = blocking('quantity_required', 'Choose an exact positive quantity for this lot.')

function show(issues: OperatorIssueDto[], props: Partial<Props> = {}) {
  const reload = vi.fn(async () => undefined)
  const dismiss = vi.fn(async () => ({}))
  render(
    <IssuePanel
      batch={batch}
      issues={issues}
      partLotLabels={['Packet A', 'Packet B']}
      client={{ dismiss } as unknown as OperatorReviewClient}
      disabled={false}
      reload={reload}
      {...props}
    />,
  )

  return { reload, dismiss }
}

const dismissals = () => screen.queryAllByRole('button', { name: 'Dismiss…' })

test('blocking problems are counted, and can’t be dismissed', () => {
  show([quantity, blocking('part_choice_required', 'Choose the Part for this lot.')])
  expect(screen.getByText('2 blocking problems')).toBeVisible()
  expect(screen.getByText(quantity.message)).toBeVisible()
  expect(dismissals()).toEqual([])
})

test('one issue that stands for several questions isn’t counted as one', () => {
  show([blocking('question_unanswered', 'Answer the open questions about this lot.')])
  expect(screen.getByText('What blocks this lot')).toBeVisible()
  expect(screen.queryByText(/1 blocking problem/)).toBeNull()
})

test('a lot approved before leads to the run that did it', () => {
  show(approvedLot({ ...packetA, issues: [] }).issues)
  expect(screen.getByRole('link', { name: 'Inspect original run' })).toHaveAttribute(
    'href',
    expect.stringContaining('40000000-0000-4000-8000-000000000004'),
  )
  expect(screen.queryByText(/warning/)).toBeNull()
})

test('each problem offers its own fixes', async () => {
  const onEditValues = vi.fn()
  const onEditPart = vi.fn()
  const actions: ProblemAction[] = [
    { kind: 'edit_values', label: 'Edit quantity' },
    { kind: 'edit_part', label: 'Choose Part' },
    { kind: 'link', label: 'Open in Capture', href: '#capture' },
  ]
  show([quantity], { actionsFor: () => actions, onEditValues, onEditPart })
  await userEvent.click(screen.getByRole('button', { name: 'Edit quantity' }))
  expect(onEditValues).toHaveBeenCalledOnce()
  expect(onEditPart).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Choose Part' }))
  expect(onEditPart).toHaveBeenCalledOnce()
  expect(screen.getByRole('link', { name: 'Open in Capture' })).toHaveAttribute('href', '#capture')
})

test('a fix with nowhere to go can’t be pressed', () => {
  const actions: ProblemAction[] = [
    { kind: 'edit_values', label: 'Edit quantity' },
    { kind: 'edit_part', label: 'Choose Part' },
  ]
  show([quantity], { actionsFor: () => actions, onEditValues: vi.fn() })
  expect(screen.getByRole('button', { name: 'Edit quantity' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Choose Part' })).toBeDisabled()
})

test('a warning on the shared Part says how far dismissing it reaches', () => {
  show([warning, { ...warning, subject_id: part.id, message: 'Check the package.' }])
  expect(screen.getByText('2 warnings')).toBeVisible()
  expect(screen.getAllByText(/^On shared Part proposal/)).toHaveLength(1)
  expect(
    screen.getByText(/Shared resistor\. Dismissing it affects 2 lots \(Packet A, Packet B\)/),
  ).toBeVisible()
})

test('one warning is dismissed at a time, and the review is read again after', async () => {
  const { dismiss, reload } = show([warning, { ...warning, subject_id: a, message: 'Another.' }])
  expect(dismissals()).toHaveLength(2)
  await userEvent.click(dismissals()[0])
  expect(dismissals()).toHaveLength(1)
  expect(dismissals()[0]).toBeDisabled()

  await userEvent.type(screen.getByLabelText('Why is this acceptable?'), 'Counted by hand')
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss with this reason' }))
  expect(dismiss).toHaveBeenCalledOnce()
  expect(reload).toHaveBeenCalledOnce()
  expect(dismissals()).toHaveLength(2)
})

test('a dismissed warning keeps its reason, with nothing left to do', () => {
  const disposition = {
    id: 'd0000000-0000-4000-8000-000000000001',
    reason: 'Counted by hand',
    actor_id: a,
    created_at: '2026-11-02T12:00:00Z',
  }
  show([{ ...warning, disposition }])
  expect(screen.getByText(/^Dismissed: “Counted by hand” · /)).toBeVisible()
  expect(dismissals()).toEqual([])
})

test('without a way to dismiss, a warning is only shown', () => {
  show([warning], { client: undefined })
  expect(screen.getByText('1 warning')).toBeVisible()
  expect(within(document.body).queryByRole('button', { name: 'Dismiss…' })).toBeNull()
})

test('a Part on one lot reaches only that lot', () => {
  show([{ ...warning, subject_id: part.id }], { partLotLabels: ['Packet A'] })
  expect(screen.getByText(/Dismissing it affects 1 lot \(Packet A\)/)).toBeVisible()
  expect(screen.queryByText(/blocking/)).toBeNull()
})
