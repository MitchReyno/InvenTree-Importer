import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { observationNames } from './observation-names'

type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]

const observation = (id: string, readings: Observation['readings']) =>
  ({ id, readings }) as Observation

it('names an observation by its markings, else its text, and numbers names that repeat', () => {
  const long = 'x'.repeat(90)
  const names = observationNames([
    observation('marked', { markings: ['ST', '9834'], text: 'other' }),
    observation('text', { markings: [], text: 'RES 10K' }),
    observation('same', { markings: ['RES 10K'] }),
    observation('neither', { markings: [] }),
    observation('neither too', { markings: [] }),
    observation('long', { markings: [], text: `${long}1` }),
    observation('long too', { markings: [], text: `${long}2` }),
  ])

  expect([...names.values()]).toEqual([
    'ST · 9834',
    'RES 10K',
    'RES 10K (2)',
    'unread item',
    'unread item (2)',
    `${'x'.repeat(80)}…`,
    `${'x'.repeat(80)}… (2)`,
  ])
})
