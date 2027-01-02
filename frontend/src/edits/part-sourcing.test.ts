import { expect, test } from 'vitest'
import { applyRecordChange, type CaptureSnapshotDto } from '@invimport/contracts'
import { specOf } from '#/records/model'
import { chooses, partA, partC, readBatch, ref } from '#/test/records-stage'
import {
  NO_SOURCING,
  partSourcing,
  proposedSourcing,
  sourcingOf,
  sourcingText,
  type Sourcing,
} from './part-sourcing'

const ROLES = ['manufacturer', 'supplier'] as const

const bare = chooses(readBatch, partA, {
  mode: 'create',
  spec: { ...specOf(readBatch, partA)!, manufacturer: null, supplier: null },
})

const yageo: Sourcing = { company: ref(909, 'company'), code: 'X-1' }

function saves(batch: CaptureSnapshotDto, role: (typeof ROLES)[number], next: Sourcing) {
  const value = partSourcing(partA, role)
  const change = value.change(next, value.read(batch)!, batch)
  const spec = applyRecordChange(batch, change).specs.get(partA)!
  return value.read(chooses(batch, partA, { mode: 'create', spec }))
}

test.each(ROLES)('a %s is read where its save puts it, over one or none', (role) => {
  expect(partSourcing(partA, role).read(bare)).toEqual(NO_SOURCING)
  expect(saves(bare, role, yageo)).toEqual(yageo)
  expect(saves(readBatch, role, yageo)).toEqual(yageo)
})

test('a Part with nothing chosen has no company of either kind', () => {
  for (const role of ROLES) {
    expect(partSourcing(partC, role).read(readBatch)).toBeUndefined()
  }
})

test('typed text is the number alone', () => {
  const value = partSourcing(partA, 'supplier')
  expect(value.parse(' S-48 ', yageo)).toEqual({ ...yageo, code: 'S-48' })
  expect(value.text(yageo)).toBe('X-1')
})

test('a proposed company’s form holds an edit of its own over the same value', () => {
  const [own, proposed] = [partSourcing(partA, 'supplier'), proposedSourcing(partA, 'supplier')]
  expect(proposed.key).not.toBe(own.key)
  expect(proposed.read(readBatch)).toEqual(own.read(readBatch))
})

test('a company and number are named as they are read', () => {
  expect(sourcingText(readBatch, 'supplier', yageo)).toBe('Yageo, X-1')
  expect(sourcingText(readBatch, 'supplier', NO_SOURCING)).toBe('empty')
  expect(sourcingText({ ...readBatch, observations: [] }, 'supplier', yageo)).toBe(
    'a supplier no longer in this batch, X-1',
  )
  expect(sourcingOf(specOf(readBatch, partA)!, 'supplier').code).toBe('S-47')
})
