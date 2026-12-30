import type { ConnectionStatusDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import {
  approvalDestination,
  approvalSentence,
  approvalTarget,
  designated,
  type ApprovalTarget,
} from './approval-target'

const target = (value: Partial<ApprovalTarget>): ApprovalTarget => ({
  writes: 'owned_test',
  label: null,
  writer: null,
  stockDetails: false,
  purchaseOrders: false,
  ...value,
})

const workshop = target({
  writes: 'designated_server',
  label: 'Workshop InvenTree',
  writer: 'intake-writer',
})
const local = target({
  writes: 'local_inventree',
  label: 'Local development InvenTree',
  writer: 'intake-writer',
})
const readOnly = target({ writes: 'none' })

describe('approvalTarget', () => {
  it('is undefined until the connection read says where approvals write', () => {
    expect(approvalTarget(undefined)).toBeUndefined()
    expect(approvalTarget({ state: 'reachable' })).toBeUndefined()
  })

  it('takes the target, label and writer the connection reports', () => {
    const reported: Partial<ConnectionStatusDto['target']> = {
      writes: 'designated_server',
      write_label: 'Workshop InvenTree',
      writer_username: 'intake-writer',
    }
    expect(approvalTarget(reported)).toEqual(workshop)
  })

  it('applies stock details only when the server says so', () => {
    const applied = approvalTarget({ writes: 'owned_test', stock_details: true })
    expect(applied).toEqual(target({ stockDetails: true }))
    expect(approvalTarget({ writes: 'owned_test', stock_details: false })).toEqual(target({}))
  })

  it('keeps an answer that names no label or writer', () => {
    expect(approvalTarget({ writes: 'none' })).toEqual(readOnly)
  })
})

describe('designated', () => {
  it.each([
    ['the local stack', local, true],
    ['an external server', workshop, true],
    ['the owned test inventory', target({}), false],
    ['a read-only target', readOnly, false],
    ['an unknown target', undefined, false],
  ])('%s', (_, value, expected) => {
    expect(designated(value)).toBe(expected)
  })
})

it('says whether a batch can ask for a purchase order', () => {
  const read = (purchase_orders?: boolean) =>
    approvalTarget({ writes: 'local_inventree', purchase_orders } as never)?.purchaseOrders

  expect(read(true)).toBe(true)
  expect(read(false)).toBe(false)
  expect(read()).toBe(false)
})

describe('approvalSentence', () => {
  it.each([
    ['the owned test inventory', target({}), /only to this test InvenTree/],
    ['the local stack', local, /local development InvenTree/],
    ['an external server', workshop, /add records to Workshop InvenTree\./],
    [
      'an external server without a label',
      target({ writes: 'designated_server' }),
      /the designated InvenTree/,
    ],
    ['a read-only target', readOnly, /can’t write anywhere/],
  ])('%s', (_, value, expected) => {
    expect(approvalSentence(value)).toMatch(expected)
  })

  it('claims nothing before the target is known', () => {
    expect(approvalSentence(undefined)).toBeUndefined()
  })
})

describe('approvalDestination', () => {
  it.each([
    ['an external server by its label', workshop, 'Workshop InvenTree'],
    ['the owned test inventory', target({ label: 'Ignored' }), 'InvenTree'],
    ['an unknown target', undefined, 'InvenTree'],
  ])('names %s', (_, value, expected) => {
    expect(approvalDestination(value)).toBe(expected)
  })
})
