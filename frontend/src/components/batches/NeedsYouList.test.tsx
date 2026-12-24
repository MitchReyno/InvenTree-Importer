import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { validate, type AttentionItemDto, type BatchAttentionDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { NeedsYouList } from './NeedsYouList'

const item = (key: string, extra: Partial<AttentionItemDto>): AttentionItemDto => ({
  key,
  group: 'problem',
  tab: 'review',
  title: `Item ${key}`,
  detail: null,
  route: `${H.batch}/review`,
  ...extra,
})

function show(items: AttentionItemDto[], truncated = false) {
  items.forEach((given) => validate('AttentionItem', given))
  const onChoose = vi.fn()
  // The list reads only the items and whether there are more.
  const attention = { items, items_truncated: truncated } as BatchAttentionDto
  const { container } = render(<NeedsYouList attention={attention} onChoose={onChoose} />)

  return { container, onChoose }
}

const headings = () => screen.getAllByRole('region').map((region) => region.ariaLabel)

test('items are grouped by tab, then by kind, whatever order they came in', () => {
  const { container } = show([
    item('r', { tab: 'changes', group: 'result' }),
    item('p', { group: 'problem', detail: 'No quantity' }),
    item('c', { group: 'changed_lot' }),
    item('q', { tab: 'processing', group: 'question', route: `${H.batch}/processing/research/q` }),
  ])

  expect(headings()).toEqual([
    'Questions · Processing',
    'Problems · Review',
    'Lots · Review',
    'Results · Changes',
  ])
  expect(container).toHaveTextContent('No quantity')
  // Only a question has a step; the rest say what is wrong.
  expect(screen.getByRole('region', { name: 'Problems · Review' })).toHaveTextContent(
    'Holds approval',
  )
  expect(container).toHaveTextContent('Each item opens the tab that owns it.')
  expect(container).not.toHaveTextContent('Showing the first')
})

test('a question names its step, what kind of answer it wants and the assumption', async () => {
  const { onChoose } = show([
    item('one', {
      tab: 'processing',
      group: 'question',
      route: `${H.batch}/processing/research/one`,
      question: { steps: [{ kind: 'choice', options: 3, assumption: 'ATmega328P-AU' }] },
    }),
  ])
  const group = within(screen.getByRole('region', { name: 'Questions · Processing' }))
  const row = group.getByRole('listitem')
  expect(row).toHaveTextContent('Research')
  expect(row).toHaveTextContent('choose one of 3')
  expect(row).toHaveTextContent('ATmega328P-AU')
  const link = group.getAllByRole('link')[0]
  expect(link).toHaveAttribute('href', `#${H.batch}/processing/research/one`)

  await userEvent.click(link)
  expect(onChoose).toHaveBeenCalledTimes(1)
})

test('a list cut short says so', () => {
  expect(show([item('p', {})], true).container).toHaveTextContent('Showing the first 1.')
})

test('nothing open says so', () => {
  expect(show([]).container).toHaveTextContent(/^Nothing needs you\.$/)
})
