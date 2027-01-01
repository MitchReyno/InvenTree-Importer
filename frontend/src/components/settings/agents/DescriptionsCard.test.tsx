import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { DescriptionsCard } from './DescriptionsCard'

test('the saved style comes first, and the rules still to come can’t be set', () => {
  render(<DescriptionsCard style={<p>The style row</p>} />)

  const card = screen.getByRole('region', { name: 'Descriptions and naming' })
  expect(card.firstElementChild).toHaveTextContent('The style row')
  const switches = within(card).getAllByRole('switch')
  expect(switches).toHaveLength(7)
  expect(switches.filter((item) => item.matches(':checked, [aria-checked="true"]'))).toEqual([
    within(card).getByRole('switch', { name: 'Parts · up to 250' }),
  ])
  for (const control of [...switches, ...within(card).getAllByRole('radio')]) {
    expect(control).toHaveAttribute('aria-disabled', 'true')
  }
})
