import { describe, expect, it } from 'vitest'
import { captureSnapshot, nextCapture, TEST_IDS } from '@invimport/contracts/testing'
import { display } from './display'
import type { Snapshot } from './types'

const { observation, targetContext } = TEST_IDS

describe('display', () => {
  const place = {
    observation_id: observation,
    target_context_id: targetContext,
    model: 'location',
    pk: '43',
  } as const

  it('reads a quantity or a record, with what a lot inherits', () => {
    const defaults: Snapshot['defaults'] = {
      quantity: { mode: 'set', value: '5' },
      location: { mode: 'set', value: place },
    }
    const read = captureSnapshot({ defaults })

    expect(display({ mode: 'inherit' }, read, 'quantity')).toBe('Inherited · 5 pieces · Human')
    expect(display({ mode: 'inherit' }, read, 'location')).toBe(
      'Inherited · Retained observation (#43) · Human choice',
    )
    const seen = {
      id: observation,
      model: 'location' as const,
      pk: '43',
      target_context_id: targetContext,
      label: 'Bin 43',
      observed_at: '2026-11-02T00:00:00.000Z',
    }
    expect(
      display({ mode: 'set', value: place }, { ...read, observations: [seen] }, 'location'),
    ).toBe('Bin 43 (#43) · Human choice')
    expect(display({ mode: 'unknown' }, read, 'quantity')).toBe('Explicitly unknown')
    expect(display({ mode: 'inherit' }, captureSnapshot(), 'quantity')).toBe(
      'Inherited · Not selected',
    )
  })

  it('names the Part to be created', () => {
    const category = {
      observation_id: observation,
      target_context_id: targetContext,
      model: 'category',
      pk: '81',
    } as const
    const batch = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
      ...read,
      parts: [
        {
          id: TEST_IDS.lot,
          label: 'Resistor',
          revision: '1',
          choice: {
            mode: 'create',
            spec: {
              name: 'Carbon film resistor',
              description: 'Axial, 1/4 W',
              category,
              parameters: [],
              manufacturer: null,
              supplier: null,
              tags: [],
            },
          },
        },
      ],
    }))

    expect(display(batch.parts[0].choice, batch, 'quantity')).toBe(
      'Create Part · Carbon film resistor · Human choice',
    )
  })
})
