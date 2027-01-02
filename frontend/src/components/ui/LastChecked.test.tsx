import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { LastChecked } from './LastChecked'

test('a value kept elsewhere says when it was last read, and how that read stands', () => {
  const at = new Date(2026, 10, 6, 9, 12).getTime()
  const { container, rerender } = render(<LastChecked at={at} standing="current" />)
  expect(container).toHaveTextContent(/^Last checked at 0?9:12( am)?$/i)

  rerender(<LastChecked at={at} standing="updating" />)
  expect(container).toHaveTextContent(/9:12.* Updating…$/i)
})
