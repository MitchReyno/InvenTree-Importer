import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { TargetChip } from './TargetChip'

test('the target is named beside a dot only for the eye', () => {
  const chip = render(<TargetChip>inventree.local</TargetChip>).container.firstElementChild!

  expect(chip).toHaveAttribute('data-target')
  expect(chip).toHaveTextContent(/^inventree\.local$/)
  expect(chip.firstElementChild).toHaveAttribute('aria-hidden', 'true')
})
