import { expect, test } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { locationPath, locationPathText, stockQuantityText, type ExistingRead } from './locations'

const context = '00000000-0000-4000-8000-000000000001'
const draftId = '00000000-0000-4000-8000-000000000600'
const observationId = '00000000-0000-4000-8000-000000000921'
const checkedAt = new Date(2026, 11, 4, 9, 30).getTime()

const batch = {
  target_context_id: context,
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'unset' } },
  settings_intent: { default_location_draft: draftId },
  observations: [{ id: observationId, model: 'location', pk: '43', target_context_id: context }],
  reference_drafts: [
    {
      draft_id: draftId,
      kind: 'location',
      value: {
        name: 'Bench bin B3',
        description: '',
        parent: {
          observation_id: observationId,
          target_context_id: context,
          model: 'location',
          pk: '43',
        },
      },
    },
  ],
} as unknown as CaptureSnapshotDto

const record = (key: string, mapped: boolean) =>
  ({
    key,
    type: 'location',
    decision: null,
    ...(mapped ? { mapped: { model: 'location', pk: key.slice(9) } } : {}),
  }) as unknown as BatchRecordDto

const closedRead: ExistingRead = {
  data: {
    target_context_id: context,
    truncated: false,
    records: [
      {
        key: 'location:43',
        status: 'found',
        fields: [{ name: 'path', value: 'Workshop › Incoming inspection drawer' }],
      },
    ],
  },
  failed: false,
  pending: false,
  closed: { checkedAt: new Map([['location:43', checkedAt]]) },
}

const at = new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

test('once the lookup closes, a mapped path read before it names its read time and the reload', () => {
  const path = locationPath(batch, record('location:43', true), closedRead)
  expect(path).toEqual({ kind: 'known', path: 'Workshop › Incoming inspection drawer', checkedAt })
  expect(locationPathText(path as Exclude<typeof path, { kind: 'reading' }>)).toBe(
    `Workshop › Incoming inspection drawer (last checked at ${at}; reload the page to read InvenTree again)`,
  )
})

test('once the lookup closes, a new location’s path carries its parent’s read time', () => {
  const path = locationPath(batch, record(`location:draft:${draftId}`, false), closedRead)
  expect(path).toEqual({
    kind: 'known',
    path: 'Workshop › Incoming inspection drawer › Bench bin B3',
    checkedAt,
  })
})

test('once the lookup closes, a path never read asks for a reload', () => {
  const path = locationPath(batch, record('location:44', true), closedRead)
  expect(path).toEqual({ kind: 'closed' })
  expect(locationPathText({ kind: 'closed' })).toBe(
    'Path not read: reload the page to read InvenTree again',
  )
})

test('while the lookup is open a path carries no read time', () => {
  const path = locationPath(batch, record('location:43', true), {
    ...closedRead,
    closed: undefined,
  })
  expect(path).toEqual({ kind: 'known', path: 'Workshop › Incoming inspection drawer' })
})

test('once the lookup closes, a path InvenTree couldn’t give names its read time and the reload', () => {
  const read: ExistingRead = {
    ...closedRead,
    data: {
      target_context_id: context,
      truncated: false,
      records: [{ key: 'location:45', status: 'unavailable' }],
    },
    closed: { checkedAt: new Map([['location:45', checkedAt]]) },
  }
  const path = locationPath(batch, record('location:45', true), read)
  expect(path).toEqual({ kind: 'unavailable', checkedAt })
  expect(locationPathText({ kind: 'unavailable', checkedAt })).toBe(
    `Path unavailable: InvenTree couldn’t be read (last checked at ${at}; reload the page to read InvenTree again)`,
  )
})

test.each([
  ['didn’t find', { key: 'location:43', status: 'not_found' as const }],
  ['found with no path', { key: 'location:43', status: 'found' as const, fields: [] }],
])(
  'once the lookup closes, a location InvenTree %s, and a new one under it, name the read time',
  (_name, found) => {
    const read: ExistingRead = {
      ...closedRead,
      data: { target_context_id: context, truncated: false, records: [found] },
    }
    const text = `Not known (last checked at ${at}; reload the page to read InvenTree again)`
    const mapped = locationPath(batch, record('location:43', true), read)
    expect(mapped).toEqual({ kind: 'unknown', checkedAt })
    expect(locationPathText(mapped as Exclude<typeof mapped, { kind: 'reading' }>)).toBe(text)
    // The new location's parent is location 43, so its path is as unknown, and as old.
    const draft = locationPath(batch, record(`location:draft:${draftId}`, false), read)
    expect(draft).toEqual({ kind: 'unknown', checkedAt })
    expect(locationPathText(draft as Exclude<typeof draft, { kind: 'reading' }>)).toBe(text)
  },
)

test('an estimate says how it is used, and asks to be accepted only where it must be', () => {
  const text = (used?: 'accepted' | 'provisional') =>
    stockQuantityText(
      [
        {
          key: 'stock_item:lot',
          fields: [
            {
              name: 'quantity',
              value: '50',
              origin: { kind: 'estimate', step: 'examine', ...(used ? { used } : {}) },
            },
          ],
        },
      ] as unknown as BatchRecordDto[],
      'lot',
    )

  expect(text('accepted')).toBe('About 50 pcs · Examine’s estimate')
  expect(text('provisional')).toBe('About 50 pcs · Examine’s estimate, unconfirmed')
  expect(text()).toBe('About 50 pcs · Examine’s estimate, not yet accepted')
})
