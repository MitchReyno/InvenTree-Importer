import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { BriefStepGuidance } from './BriefStepGuidance'

test.each([
  ['examine', 'Examine'],
  ['research', 'Research'],
  ['images', 'Images'],
] as const)('guidance for %s is named for its step', (stage, step) => {
  const text = 'Open the maker’s own datasheet first.'
  const { stepGuidance } = viewOf({ kind: 'step_guidance', source: 'human', stage, text })
  render(<BriefStepGuidance guidance={stepGuidance} />)

  expect(screen.getByRole('list', { name: 'Operator guidance for this step' })).toHaveTextContent(
    `${step} instructions ${text}`,
  )
})

test('a step queued without any shows nothing', () => {
  const { container } = render(<BriefStepGuidance guidance={viewOf().stepGuidance} />)
  expect(container).toBeEmptyDOMElement()
})
