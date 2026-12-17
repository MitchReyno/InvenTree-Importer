import { describe, expect, test } from 'vitest'

describe('scratch', () => {
  test('fails on purpose, to leave the unit level unmeasured', () => {
    expect(1).toBe(2)
  })
})
