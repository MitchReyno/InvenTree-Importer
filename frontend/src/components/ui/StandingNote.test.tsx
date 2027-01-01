import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { StandingNote } from './StandingNote'

test.each([
  ['current', ''],
  ['updating', 'Updating…'],
  ['unavailable', 'Status unavailable'],
] as const)('a %s group says “%s”', (standing, words) => {
  const { container } = render(<StandingNote standing={standing} />)
  expect(container).toHaveTextContent(words)
  expect(container.textContent).toBe(words)
})
