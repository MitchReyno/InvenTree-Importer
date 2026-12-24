import { expect, it } from 'vitest'
import { ratioStyle } from './ratio-style'

it('ratioStyle holds the number under the variable’s name', () => {
  expect(ratioStyle('--ratio', 1.5)).toEqual({ '--ratio': 1.5 })
})
