import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { distinctNames, observationNames } from './observation-names'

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
    'RES 10K (1)',
    'RES 10K (2)',
    'unread item (1)',
    'unread item (2)',
    `${'x'.repeat(80)}… (1)`,
    `${'x'.repeat(80)}… (2)`,
  ])
})

it('gives no two the same name, also when a reading ends in a number', () => {
  const labels = ['M3', 'M3 (1)', 'M3', 'M3 (3)', 'M3 (1)']
  const names = distinctNames(labels.map((label, n) => ({ id: String(n), label })))

  expect([...names.values()]).toEqual(['M3 (2)', 'M3 (1) (1)', 'M3 (4)', 'M3 (3)', 'M3 (1) (2)'])
})
