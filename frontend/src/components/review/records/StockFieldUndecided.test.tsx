import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { StockFieldUndecided } from './StockFieldUndecided'

type Props = Parameters<typeof StockFieldUndecided>[0]

function show(props: Pick<Props, 'mode' | 'fallback'> & Partial<Props>) {
  const onInherit = vi.fn()
  const { container } = render(
    <StockFieldUndecided label="Packaging" onInherit={onInherit} {...props} />,
  )

  return { container, onInherit }
}

test('a field merged lots disagreed on says it is undecided', async () => {
  const { onInherit } = show({ mode: 'unknown', fallback: 'Reel' })
  expect(screen.getByRole('group', { name: 'Packaging is undecided' })).toHaveTextContent(
    'The merged lots disagreed on this.',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Use the batch default: Reel' }))
  expect(onInherit).toHaveBeenCalledTimes(1)
})

test('without a batch default it can only be left unset, and not during a save', () => {
  show({ mode: 'unknown', fallback: undefined, disabled: true })
  expect(screen.getByRole('button', { name: 'Leave it unset' })).toBeDisabled()
})

test('a cleared field says so only when there is a default it leaves out', () => {
  show({ mode: 'clear', fallback: 'Reel' })
  expect(screen.getByRole('group', { name: 'Packaging is set to none' })).toHaveTextContent(
    'None for this lot, not the batch default.',
  )
  expect(show({ mode: 'clear', fallback: undefined }).container).toBeEmptyDOMElement()
})
