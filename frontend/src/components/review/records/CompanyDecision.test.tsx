import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { CompanyDecision } from './CompanyDecision'

type Props = Parameters<typeof CompanyDecision>[0]

function show(props: Partial<Props> = {}) {
  const onUseLikely = vi.fn()
  render(
    <CompanyDecision
      role="supplier"
      proposed={{ name: 'Digi Key', reason: 'Named on the invoice' }}
      likely={null}
      scope="Used by 2 Parts"
      note="New suppliers can be created."
      onUseLikely={onUseLikely}
      {...props}
    />,
  )

  return onUseLikely
}

test('a proposal with no match or draft only explains itself', () => {
  show()
  const card = screen.getByLabelText('Proposed new supplier: Digi Key')
  for (const words of [
    'Proposed because: Named on the invoice',
    'Or pick another observed supplier below.',
    'New suppliers can be created.',
    'Used by 2 Parts',
  ]) {
    expect(card).toHaveTextContent(words)
  }
  expect(screen.queryByRole('button')).toBeNull()
})

test('the likely match and a new company are separate choices', async () => {
  const onClick = vi.fn()
  const onUseLikely = show({
    likely: { label: 'DigiKey', reason: 'Same name without the space' },
    create: { label: 'Draft Digi Key', detail: 'Created once approved', onClick },
  })
  expect(screen.getByText('Same name without the space')).toBeVisible()
  expect(screen.getByText('Created once approved')).toBeVisible()

  await userEvent.click(screen.getByRole('button', { name: 'Use DigiKey' }))
  expect([onUseLikely.mock.calls.length, onClick.mock.calls.length]).toEqual([1, 0])
  await userEvent.click(screen.getByRole('button', { name: 'Draft Digi Key' }))
  expect([onUseLikely.mock.calls.length, onClick.mock.calls.length]).toEqual([1, 1])
})

test('neither can be chosen while records can’t be edited', () => {
  show({
    disabled: true,
    likely: { label: 'DigiKey', reason: 'Same name' },
    create: { label: 'Draft Digi Key', detail: 'Later', onClick: vi.fn() },
  })
  for (const button of screen.getAllByRole('button')) {
    expect(button).toBeDisabled()
  }
})
