import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { ModelWarning } from './ModelWarning'

test.each([
  ['Opus 4.8', 'current', /Opus 4\.8/, /check/i],
  ['Opus 4.8', 'updating', /Opus 4\.8.*Checking the step’s model…$/, /unavailable/],
  [null, 'unavailable', /^Model check unavailable$/, /Checking/],
] as const)('a model %s, %s, is said as it is known', (name, standing, says, never) => {
  const { container } = render(<ModelWarning name={name} standing={standing} />)
  expect(container).toHaveTextContent(says)
  expect(container).not.toHaveTextContent(never)
})
