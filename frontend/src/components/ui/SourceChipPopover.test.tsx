import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { SourceChipPopover } from './SourceChipPopover'

type Props = Parameters<typeof SourceChipPopover>[0]

const show = (props: Partial<Props> = {}) =>
  render(<SourceChipPopover certainty="Likely" tone="likely" close={vi.fn()} {...props} />)
    .container

test('with nothing more to say it gives only the certainty', () => {
  expect(show()).toHaveTextContent(/^\?\s*Likely$/)
  expect(screen.queryByRole('button')).toBeNull()
})

test('the field, its value, why and the evidence are said', () => {
  const container = show({
    field: 'Resistance',
    value: '47 Ω',
    why: 'Read from the bands.',
    evidence: 'Bench bag, page 1',
  })
  for (const words of ['Resistance · 47 Ω', 'Read from the bands.', 'Bench bag, page 1']) {
    expect(container).toHaveTextContent(words)
  }
  expect(show({ field: 'Resistance' })).not.toHaveTextContent('·')
})

test.each([
  ['Open evidence', 'onOpen'],
  ['Edit value', 'onEdit'],
] as const)('%s closes the popover, then acts', async (name, action) => {
  const calls: string[] = []
  show({ close: () => calls.push('close'), [action]: () => calls.push('act') })
  expect(screen.getAllByRole('button')).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name }))
  expect(calls).toEqual(['close', 'act'])
})
