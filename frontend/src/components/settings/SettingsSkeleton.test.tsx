import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { SettingsSkeleton } from './SettingsSkeleton'

test('it has the rows asked for, two unless said, hidden from assistive technology', () => {
  const card = (rows?: number) =>
    render(<SettingsSkeleton rows={rows} />).container.firstElementChild!

  expect(card()).toHaveAttribute('aria-hidden', 'true')
  expect(card().childElementCount).toBe(2)
  expect(card(5).childElementCount).toBe(5)
})
