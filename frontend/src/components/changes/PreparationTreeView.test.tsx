import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { validate, type PreparationNodeDto } from '@invimport/contracts'
import { categoryTree } from '#/changes/model'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { PreparationTreeView } from './PreparationTreeView'

const node = (
  key: string,
  kind: PreparationNodeDto['kind'],
  state: PreparationNodeDto['state'],
  parent: string | null,
  extra: Partial<PreparationNodeDto> = {},
): PreparationNodeDto => ({
  key,
  kind,
  label: key,
  detail: null,
  state,
  parent_key: parent,
  location_key: null,
  lot_id: null,
  part_subject_id: null,
  ...extra,
})

/** Resistors gains a Part with one lot's stock and leaves another out; Capacitors only exists. */
const nodes = [
  node('Resistors', 'category', 'exists', null),
  node('RES-0144', 'part', 'new', 'Resistors', { detail: 'Carbon film' }),
  node('Packet A', 'stock_item', 'new', 'RES-0144', { lot_id: H.lot }),
  node('Packet B', 'stock_item', 'not_ticked', 'RES-0144', {
    lot_id: H.otherLot,
    detail: 'Needs a quantity.',
  }),
  node('Capacitors', 'category', 'exists', null),
  node('CAP-0001', 'part', 'exists', 'Capacitors'),
]

function show(shown = nodes, lotHref?: (lotId: string) => string) {
  validate('PreparationTree', {
    preparation_id: H.job,
    plan_version: 'manual-plan/6',
    nodes: shown,
    complete: true,
  })
  render(
    <PreparationTreeView label="What will change" items={categoryTree(shown)} lotHref={lotHref} />,
  )
}

const item = (name: string) => screen.queryByText(name)

const button = (name: string) => screen.getByRole('button', { name })

test('the counts cover the whole tree, and leave out lots not ticked', () => {
  show()
  const counts = within(screen.getByRole('group', { name: 'Tree counts' }))
  for (const words of ['2 new', '0 update', '3 existing']) {
    expect(counts.getByText(words)).toBeVisible()
  }
  expect(item('Carbon film')).toBeVisible()
  expect(item('Needs a quantity.')).toBeVisible()
})

test('folding every row sums up what is inside it', async () => {
  show()
  expect(screen.getAllByText('2 new')).toHaveLength(1)
  await userEvent.click(button('Collapse all'))
  expect(item('Packet A · No location')).toBeNull()
  // Resistors’ total, beside the whole tree’s count of new records.
  expect(screen.getAllByText('2 new')).toHaveLength(2)
  expect(item('1 existing')).toBeVisible()

  await userEvent.click(button('Expand all'))
  expect(item('Packet A · No location')).toBeVisible()
})

test('Only changes keeps what changes, and the rows that lead to it', async () => {
  show()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Only changes' }))
  expect(
    ['Resistors', 'RES-0144', 'Packet A · No location'].every((name) => item(name) !== null),
  ).toBe(true)
  expect(['Packet B', 'Capacitors', 'CAP-0001'].every((name) => item(name) === null)).toBe(true)
  // The counts are still of everything prepared.
  expect(
    within(screen.getByRole('group', { name: 'Tree counts' })).getByText('3 existing'),
  ).toBeVisible()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Only changes' }))
  expect(item('Capacitors')).toBeVisible()
})

test('a lot left out links to Review, and a lot going in doesn’t', () => {
  show(nodes, (lotId) => `#review/${lotId}`)
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual([
    'Review Packet B',
  ])
  expect(screen.getByRole('link')).toHaveAttribute('href', `#review/${H.otherLot}`)
})

test('without an address for Review there is no link', () => {
  show()
  expect(screen.queryByRole('link')).toBeNull()
})

test('a tree with nothing to fold can’t be folded', () => {
  show([node('Resistors', 'category', 'exists', null)])
  expect(button('Expand all')).toBeDisabled()
})
