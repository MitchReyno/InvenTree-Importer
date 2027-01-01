import { expect, test } from 'vitest'
import type { ProcessingView } from '#/processing/types'
import { render } from '#/test/render'
import { ProcessingSkeleton } from './ProcessingSkeleton'

const cards = (view: ProcessingView) =>
  render(<ProcessingSkeleton view={view} />).container.firstElementChild!.childElementCount

test('the overview’s skeleton has its three cards, and a step’s has two', () => {
  expect(cards('overview')).toBe(3)
  expect(cards('examine')).toBe(2)
})
