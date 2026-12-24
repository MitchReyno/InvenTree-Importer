import { describe, expect, it } from 'vitest'
import { flagSource } from './flag-words'

describe('flagSource', () => {
  it('names the agent and the fields in the operator’s words', () => {
    expect(flagSource({ stage: 'examine', fields: ['markings', 'quantity'] })).toBe(
      'From the Examine agent, about markings, quantity',
    )
    expect(flagSource({ stage: 'research', fields: ['identity', 'research'] })).toBe(
      'From the Research agent, about MPN and manufacturer, part details',
    )
    expect(flagSource({ stage: 'images', fields: ['images'] })).toBe(
      'From the Images agent, about images',
    )
  })
})
