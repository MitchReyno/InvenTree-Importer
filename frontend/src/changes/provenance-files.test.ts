import { describe, expect, it } from 'vitest'
import { validate, type CaptureSnapshotDto, type ManualRunDto } from '@invimport/contracts'
import {
  filesLine,
  filesOffered,
  filesUnattached,
  plannedFiles,
  recordShown,
  type RecordFiles,
} from './provenance-files'

type Unattached = RecordFiles['unattached'][number]

const missing = (count: number, reason: Unattached['reason'] = 'not_sent'): Unattached[] =>
  Array.from({ length: count }, (_, index) => ({ model: 'stockitem', pk: `${index + 1}`, reason }))

/** A round's files with `total` in all, as `record-files-read.service.ts` counts them. */
function files(
  total: number,
  unattached: Unattached[],
  extra: Partial<RecordFiles> = {},
): RecordFiles {
  const ended = !extra.state || extra.state === 'ended'
  const owed = unattached.some(({ reason }) => reason !== 'record_deleted')
  return {
    state: 'ended',
    ended: ended ? (owed ? 'failed' : 'done') : null,
    total,
    attached: total - unattached.length,
    unattached,
    can_attach: ended && owed,
    can_stop: extra.state === 'queued' || extra.state === 'sending',
    ...extra,
  }
}

describe('the line on a round’s provenance files', () => {
  it.each<[string, RecordFiles, string | null]>([
    ['none were due', files(0, []), null],
    ['none were due yet', files(0, [], { state: 'waiting' }), null],
    ['all are attached', files(40, []), '40 provenance files attached.'],
    ['its one is attached', files(1, []), '1 provenance file attached.'],
    ['some failed', files(40, missing(2)), '38 of 40 provenance files attached.'],
    ['all failed', files(1, missing(1)), '0 of 1 provenance file attached.'],
    [
      'a record is gone',
      files(2, missing(1, 'record_deleted')),
      '1 of 2 provenance files attached.',
    ],
    [
      'they were stopped',
      files(3, missing(2), { ended: 'stopped' }),
      '1 of 3 provenance files attached. Sending was stopped.',
    ],
    [
      'the round was cancelled',
      files(2, missing(2), { ended: 'cancelled' }),
      '0 of 2 provenance files attached. A cancelled round’s files aren’t sent by themselves.',
    ],
    [
      'the runner died',
      files(2, missing(1), { ended: 'interrupted' }),
      '1 of 2 provenance files attached. Sending was interrupted.',
    ],
    [
      'the app writes elsewhere now',
      files(2, missing(1), { ended: 'unavailable', can_attach: false }),
      '1 of 2 provenance files attached. The app’s setup doesn’t let the rest be sent.',
    ],
    [
      'the app’s setup was refused, and may be right by now',
      files(2, missing(1), { ended: 'unavailable' }),
      '1 of 2 provenance files attached. The app’s setup didn’t let the rest be sent.',
    ],
    [
      'the app wrote elsewhere before any was sent',
      files(2, missing(2), { ended: 'unavailable', can_attach: false }),
      '0 of 2 provenance files attached. The app’s setup doesn’t let them be sent.',
    ],
    [
      'a result wasn’t known',
      files(2, missing(1), { ended: 'not_settled' }),
      '1 of 2 provenance files attached. No more were sent while a result of the round wasn’t known.',
    ],
    [
      'the round is being worked on again, which may add more',
      files(3, missing(1), { state: 'waiting' }),
      '2 provenance files attached so far.',
    ],
    ['none is attached yet', files(2, missing(2), { state: 'waiting' }), null],
    [
      'they are queued',
      files(3, missing(3), { state: 'queued' }),
      '3 provenance files queued for the supervised runner.',
    ],
    [
      'the rest are queued',
      files(3, missing(1), { state: 'queued' }),
      '2 of 3 provenance files attached; the rest queued for the supervised runner.',
    ],
    [
      'they wait for a check',
      files(1, missing(1), { state: 'queued', waiting_on: 'server_version_unreadable' }),
      '1 provenance file queued, waiting for the server version check.',
    ],
    [
      'they are being sent',
      files(40, missing(28), { state: 'sending' }),
      'Attaching provenance files: 12 of 40.',
    ],
    [
      'they are stopping',
      files(40, missing(28), { state: 'stopping' }),
      'Stopping. 12 of 40 provenance files attached.',
    ],
    ['nothing is left to send', files(2, [], { state: 'queued' }), '2 provenance files attached.'],
  ])('when %s', (_when, given, line) => {
    expect(filesLine(given)).toBe(line)
  })
})

describe('what can be asked of them', () => {
  it.each<[string, RecordFiles, ReturnType<typeof filesOffered>]>([
    ['files that failed', files(2, missing(1)), 'attach'],
    ['files on their way', files(2, missing(1), { state: 'sending' }), 'stop'],
    ['files in the queue', files(2, missing(1), { state: 'queued' }), 'stop'],
    ['files all attached', files(2, []), null],
    ['none left to send', files(2, [], { state: 'queued' }), null],
    // The server takes a stop for a step resumed since, which the page can't tell apart.
    ['a stop asked for', files(2, missing(1), { state: 'stopping', can_stop: true }), null],
  ])('of %s', (_what, given, offered) => {
    expect(filesOffered(given)).toBe(offered)
  })
})

describe('the files that aren’t attached', () => {
  const mixed = [
    ...missing(1, 'refused'),
    ...missing(2),
    ...missing(1, 'refused'),
    ...missing(1, 'record_deleted'),
  ]

  it('are listed under each reason, those never sent last', () => {
    const { summary, groups } = filesUnattached(files(9, mixed), false)!
    expect(summary).toBe('Files not attached · 5')
    expect(groups.map(({ why, files: listed }) => [why, listed.length])).toEqual([
      ['InvenTree refused them, though it may have kept them.', 2],
      ['The record was deleted in InvenTree, so it gets no file.', 1],
      ['Not sent before the last attempt ended.', 2],
    ])
  })

  it('leave out those still to be sent while more are', () => {
    for (const state of ['waiting', 'queued', 'sending', 'stopping'] as const) {
      const shown = filesUnattached(files(9, mixed, { state }), false)!
      expect(shown.summary).toBe('Tried and not attached · 3')
      expect(shown.notes).toEqual([])
      expect(filesUnattached(files(9, missing(2), { state }), false)).toBeNull()
    }
  })

  it('leave out a file on its way, whose result isn’t known yet', () => {
    const tried = [...missing(1, 'not_known'), ...missing(1, 'refused')]
    for (const state of ['sending', 'stopping'] as const) {
      const { groups } = filesUnattached(files(3, tried, { state }), false)!
      expect(groups.map(({ reason }) => reason)).toEqual(['refused'])
      expect(filesUnattached(files(3, missing(1, 'not_known'), { state }), false)).toBeNull()
    }
    const queued = files(3, tried, { state: 'queued' })
    expect(filesUnattached(queued, false)!.summary).toBe('Tried and not attached · 2')
  })

  it.each<[Unattached['reason'], string]>([
    ['refused', 'InvenTree refused it, though it may have kept it.'],
    ['not_allowed', 'InvenTree didn’t let the runner’s user read the record or attach to it.'],
    ['not_known', 'It isn’t known whether InvenTree has it.'],
    ['changed', 'What InvenTree has isn’t what was sent, or was deleted there.'],
    ['record_deleted', 'The record was deleted in InvenTree, so it gets no file.'],
    ['not_sent', 'Not sent before the last attempt ended.'],
  ])('say why, for one %s', (reason, why) => {
    expect(filesUnattached(files(2, missing(1, reason)), false)!.groups[0].why).toBe(why)
  })

  it('that were never sent say only that where the line says why', () => {
    const stopped = files(2, missing(1), { ended: 'stopped' })
    expect(filesUnattached(stopped, false)!.groups[0].why).toBe('Not sent.')
  })

  it('say what Try again does, and that it looks first only where one may be there', () => {
    const sends = 'Try again sends each file that isn’t attached.'
    const looks =
      'Try again sends each file that isn’t attached. It first looks in InvenTree for any that may be there already.'
    expect(filesUnattached(files(2, missing(1)), false)!.notes).toEqual([sends])
    expect(filesUnattached(files(2, missing(1, 'not_known')), false)!.notes).toEqual([looks])
    expect(filesUnattached(files(2, missing(1, 'record_deleted')), false)!.notes).toEqual([])
  })

  it('that were stopped say what sends them, which for a cancelled round is Try again alone', () => {
    const stopped = files(2, missing(1), { ended: 'stopped' })
    expect(filesUnattached(stopped, false)!.notes[0]).toBe(
      'They wait for Try again, or for the runner to work on this round again.',
    )
    expect(filesUnattached(stopped, true)!.notes).toHaveLength(1)
  })

  it('are none when all are attached', () => {
    expect(filesUnattached(files(2, []), false)).toBeNull()
  })
})

describe('a record in the list', () => {
  const run = {
    part_outputs: [{ label: 'Resistor', remote_pks: ['77'] }],
    operations: [{ lot_label: 'Packet A', remote_pk: '7101' }],
    supported_effects: [
      { kind: 'add_manufacturer_part', inputs: { MPN: 'R-47' }, remote_pks: ['12'] },
      { kind: 'supplier', inputs: { SKU: 'S-47' }, remote_pks: ['12'] },
      { kind: 'create_company', inputs: { name: 'Acme' }, remote_pks: ['5'] },
      { kind: 'parameter', inputs: { name: 'Not a company' }, remote_pks: ['6'] },
      { kind: 'create_order', inputs: { supplier_reference: 'SO-1' }, remote_pks: ['12'] },
    ],
  } as unknown as ManualRunDto
  const batch = {
    observations: [{ model: 'part', pk: '144', label: 'BC547' }],
  } as unknown as CaptureSnapshotDto

  it.each([
    ['part', '77', 'Part 77 · Resistor', 'web/part/77/'],
    ['part', '144', 'Part 144 · BC547', 'web/part/144/'],
    ['stockitem', '7101', 'Stock item 7101 · Packet A', 'web/stock/item/7101/'],
    [
      'manufacturerpart',
      '12',
      'Manufacturer part 12 · R-47',
      'web/purchasing/manufacturer-part/12/',
    ],
    ['supplierpart', '12', 'Supplier part 12 · S-47', 'web/purchasing/supplier-part/12/'],
    ['company', '5', 'Company 5 · Acme', 'web/company/5/'],
    ['company', '6', 'Company 6', 'web/company/6/'],
    ['purchaseorder', '12', 'Purchase order 12 · SO-1', 'web/purchasing/purchase-order/12/'],
  ] as const)('%s %s is %s', (model, pk, name, path) => {
    expect(recordShown({ model, pk, reason: 'refused' }, run, batch)).toEqual({ name, path })
  })

  it('has no link once it was deleted in InvenTree', () => {
    const deleted = { model: 'part', pk: '77', reason: 'record_deleted' } as const
    expect(recordShown(deleted, run, batch)).toEqual({ name: 'Part 77 · Resistor', path: null })
  })
})

describe('the files a preparation can attach', () => {
  it('are counted by kind', () => {
    expect(
      plannedFiles([
        { model: 'part', count: '10' },
        { model: 'manufacturerpart', count: '1' },
        { model: 'company', count: '2' },
      ]),
    ).toEqual({
      line: 'Also attaches up to 13 provenance files, one to each record that can have one.',
      kinds: 'They are for 10 Parts, 1 manufacturer part and 2 companies.',
    })
  })

  it('are one for a lone record', () => {
    expect(plannedFiles([{ model: 'stockitem', count: '1' }])).toEqual({
      line: 'Also attaches a provenance file to the stock item.',
      kinds: null,
    })
  })

  it('are none for a plan without them', () => {
    expect(plannedFiles(undefined)).toBeNull()
  })
})

it('the fixtures are runs the contract allows', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  validate('ManualRun', {
    run_id: id,
    approval_id: id,
    preparation_id: id,
    batch_id: id,
    revision: '3',
    round_number: '1',
    approved_at: '2026-11-08T09:30:00.000Z',
    capability: 'owned-fake-effects/5',
    state: 'settled_complete',
    effect_certainty: 'none',
    confirmed_stock_ids: [],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [],
    cursor: { stream_id: id, sequence: '1' },
    record_files: files(3, missing(2, 'refused')),
  } satisfies ManualRunDto)
})
