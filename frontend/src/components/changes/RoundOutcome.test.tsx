import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type ManualRunDto,
  type PartOutputDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import type { FileNames } from '#/changes/file-effects'
import type { ApprovalTarget } from '#/header/approval-target'
import { batchHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import {
  activeRequest,
  activeRun,
  refused,
  RoundOutcome,
  roundStatus,
  roundSummary,
  uncertain,
} from './RoundOutcome'

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const LOT = id(101)
const PART = id(10)
const batch = {
  ...EMPTY_CAPTURE,
  id: id(1),
  archived: false,
  parts: [],
  observations: [{ model: 'location', pk: '43', label: 'Drawer 1' }],
  lots: [{ ...OPERATOR_LOT, id: LOT, label: 'Packet A', part_subject_id: PART }],
} as unknown as CaptureSnapshotDto

type Operation = ManualRunDto['operations'][number]

const line = (extra: Partial<Operation> = {}): Operation => ({
  operation_key: LOT,
  lot_id: LOT,
  lot_label: 'Packet A',
  part_label: 'Resistor',
  location_label: 'Drawer 1',
  quantity: '10',
  certainty: 'none',
  remote_pk: null,
  ...extra,
})

const effect = (extra: Partial<SupportedEffectResultDto> = {}): SupportedEffectResultDto => ({
  operation_key: id(20),
  part_subject_id: PART,
  kind: 'create_part',
  label: 'Create Part',
  dependencies: [],
  inputs: { name: 'Resistor' },
  certainty: 'none',
  remote_pks: [],
  verification: null,
  recovery_action: null,
  ...extra,
})

const output = (extra: Partial<PartOutputDto> = {}): PartOutputDto => ({
  label: 'Resistor',
  operation_key: id(20),
  part_subject_id: PART,
  spec_sha256: 'a'.repeat(64),
  certainty: 'none',
  remote_pks: [],
  usable: false,
  verification: null,
  ...extra,
})

/** One word for what a round sent came to, as `runs.service.ts` works out `effectCertainty`. */
function certaintyOf({ operations = [] }: Partial<ManualRunDto>): ManualRunDto['effect_certainty'] {
  const certainties = new Set(operations.map(({ certainty }) => certainty))

  return certainties.size > 1 ? 'mixed' : (operations[0]?.certainty ?? 'none')
}

/** A finished round, changed as a case needs and checked against its contract. */
function round(extra: Partial<ManualRunDto> = {}): ManualRunDto {
  const run: ManualRunDto = {
    run_id: id(500),
    approval_id: id(600),
    preparation_id: id(700),
    batch_id: batch.id,
    revision: '3',
    round_number: '1',
    approved_at: '2026-11-08T09:30:00.000Z',
    capability: 'owned-fake-effects/5',
    state: 'settled_complete',
    effect_certainty: certaintyOf(extra),
    confirmed_stock_ids: [],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [],
    cursor: { stream_id: id(3), sequence: '1' },
    ...extra,
  }
  validate('ManualRun', run)

  return run
}

const queued = { state: 'queued', effect_certainty: 'none' } as const
const checking = { state: 'recovery_required' } as const

function show(
  run: ManualRunDto,
  {
    busy = false,
    writesTo,
    targetUrl = 'https://inventory.example.test/',
    files = new Map(),
    batch: shown = batch,
    claimed = [],
    later = [],
  }: Shown = {},
) {
  const command = vi.fn()
  render(
    <RoundOutcome
      batch={shown}
      run={run}
      runs={[run, ...later]}
      claimed={new Set(claimed)}
      files={files}
      busy={busy}
      command={command}
      targetUrl={targetUrl}
      writesTo={writesTo}
    />,
  )

  return command
}

type Shown = {
  later?: ManualRunDto[]
  claimed?: readonly string[]
  busy?: boolean
  writesTo?: ApprovalTarget
  targetUrl?: string | null
  files?: FileNames
  batch?: CaptureSnapshotDto
}

const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))

/** A round with one change InvenTree refused, and nothing left to send. */
const refusedRound: Partial<ManualRunDto> = {
  state: 'settled_incomplete',
  effect_certainty: 'none',
  supported_effects: [effect({ rejected: true })],
}
/** A round, or a check of one, whose write InvenTree hasn’t answered while the runner works. */
const sending: Partial<ManualRunDto> = {
  state: 'running',
  dispatch_state: 'running',
  supported_effects: [effect({ certainty: 'unknown' })],
}
/** A round whose operator kept the one record that differed. */
const keptRound: Partial<ManualRunDto> = {
  state: 'settled_incomplete',
  effect_certainty: 'none',
  supported_effects: [effect({ conflict: 'record_kept_as_found', remote_pks: ['55'] })],
}
/** A round the operator cancelled, whose unsent change can still be resumed. */
const cancelledRound: Partial<ManualRunDto> = {
  state: 'settled_incomplete',
  effect_certainty: 'none',
  supported_effects: [effect({ recovery_action: 'resume_effect' })],
}

test.each<[string, Partial<ManualRunDto>]>([
  ['Approved, waiting to be queued', { ...queued, dispatch_state: 'not_requested' }],
  ['Queued for the supervised runner', { ...queued, dispatch_state: 'queued' }],
  [
    'Queued, waiting for the writer check',
    { ...queued, dispatch_state: 'queued', dispatch_waiting: 'writer_identity_changed' },
  ],
  ['Working in InvenTree', { state: 'running', dispatch_state: 'running' }],
  ['Cancelling; nothing more is sent', { state: 'stopping', dispatch_state: 'queued' }],
  ['Stopping', { state: 'stopping', dispatch_state: 'running' }],
  ['Needs checking', { ...checking, dispatch_state: 'interrupted' }],
  ['Request queued for the supervised runner', { ...checking, dispatch_state: 'queued' }],
  ['Added', {}],
  ['Some changes weren’t made', refusedRound],
  ['Stopped before every record was added', cancelledRound],
  ['Finished; you kept what InvenTree had', keptRound],
])('a round reads “%s”', (status, state) => {
  expect(roundStatus(round(state))).toBe(status)
})

test.each<[string, Partial<ManualRunDto>]>([
  ['waiting to be queued', { ...queued, dispatch_state: 'not_requested' }],
  ['queued for the supervised runner', { ...queued, dispatch_state: 'queued' }],
  ['needs checking', checking],
  ['working in InvenTree', { ...sending, effect_certainty: 'unknown' }],
  ['1 stock item added', { confirmed_stock_ids: ['7'] }],
  ['2 stock items added', { confirmed_stock_ids: ['7', '8'] }],
  [
    'finished, and you kept what InvenTree had, 1 stock item added',
    { ...keptRound, confirmed_stock_ids: ['7'] },
  ],
  ['stopped, 1 stock item added', { ...cancelledRound, confirmed_stock_ids: ['7'] }],
  [
    'some changes weren’t made, 1 stock item added',
    { ...refusedRound, confirmed_stock_ids: ['7'] },
  ],
])('a round is summed up as “%s”', (summary, state) => {
  expect(roundSummary(round(state))).toBe(summary)
})

test('a round is active while the runner holds or will take it', () => {
  expect(activeRun(round({ ...queued, dispatch_state: 'not_requested' }))).toBe(false)
  expect(activeRun(round({ ...queued, dispatch_state: 'queued' }))).toBe(true)
  expect(activeRun(round())).toBe(false)
  expect(activeRequest(round({ ...checking, dispatch_state: 'queued' }))).toBe(true)
  expect(activeRequest(round(checking))).toBe(false)
})

test('a refused stock line is counted as refused, not as unknown twice', () => {
  const stock = { kind: 'create_stock', operation_key: LOT, part_subject_id: LOT } as const
  const unknown = {
    operations: [line({ certainty: 'unknown' })],
    supported_effects: [effect({ ...stock, certainty: 'unknown' })],
  }
  expect(uncertain(round(unknown))).toBe(1)
  const refusal = effect({ ...stock, rejected: true })
  const run = round({ operations: [line()], supported_effects: [refusal] })
  expect(uncertain(run)).toBe(0)
  expect(refused(run)).toEqual([refusal])
})

test('an approved round is queued by the operator', async () => {
  const run = round({ ...queued, dispatch_state: 'not_requested', part_outputs: [output()] })
  const command = show(run)
  expect(screen.getByText('Approved. Nothing has been sent to InvenTree yet.')).toBeVisible()
  expect(screen.getByText('Will be created once this round is queued')).toBeVisible()
  await press('Queue supervised apply')
  expect(command.mock.calls).toEqual([[run, 'start']])
})

test('a queued round can be cancelled, once', async () => {
  const run = round({ ...queued, dispatch_state: 'queued' })
  const command = show(run)
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for the supervised runner.')
  await press('Request cancellation')
  expect(command.mock.calls).toEqual([[run, 'cancel']])
})

test('a round the runner refused or left to be checked can be cancelled, unless a result is unknown', async () => {
  const stuck = { state: 'recovery_required', dispatch_state: 'interrupted' } as const
  const run = round(stuck)
  const command = show(run)
  await press('Request cancellation')
  expect(command.mock.calls).toEqual([[run, 'cancel']])

  cleanup()
  const uncancellable: Partial<ManualRunDto>[] = [
    { ...stuck, operations: [line({ certainty: 'unknown' })] },
    // A check of a complete round was refused; the server cancels nothing there.
    { ...stuck, state: 'settled_complete' },
  ]
  for (const shown of uncancellable) {
    show(round(shown))
    expect(screen.queryByRole('button', { name: 'Request cancellation' })).toBeNull()
    cleanup()
  }
})

test('a round waiting for an answer says so on its line alone, with nothing to cancel', () => {
  const lost = line({ certainty: 'unknown' })
  show(round({ ...sending, operations: [lost], effect_certainty: 'unknown' }))
  expect(screen.getByRole('heading')).toHaveTextContent('Working in InvenTree')
  expect(
    screen.getByText(
      /may be being added to InvenTree now, or it is being checked\. Its result isn’t known yet\./,
    ),
  ).toBeVisible()
  expect(screen.queryByText(/hasn’t confirmed/)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('a stopping round says cancellation was asked for, and can’t be asked again', () => {
  show(round({ state: 'stopping', dispatch_state: 'running', cancellation_requested: true }))
  expect(screen.getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
  expect(screen.getByText('Cancellation was requested.')).toBeVisible()
})

test('a finished round offers nothing to press, and warns of nothing', () => {
  show(round({ operations: [line({ certainty: 'confirmed', remote_pk: '7' })] }))
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/Nothing is created again|Cancellation|Matched/)).toBeNull()
})

const writer: ApprovalTarget = {
  writes: 'designated_server',
  label: 'Bench',
  writer: 'importer',
  stockDetails: true,
  purchaseOrders: false,
}

test.each([
  ['writer_identity_changed', /didn’t identify as importer, so nothing is sent\. The round starts/],
  ['writer_identity_unreadable', /couldn’t confirm with .*Bench.* whose token it holds/],
  [
    'server_version_unsupported',
    /Bench.* runs a version this round can’t be sent to.* It needs InvenTree 1\.7\.8 or later in 1\.7 \(API 570\)\./,
  ],
  ['server_version_unreadable', /couldn’t confirm which version .*Bench.* runs/],
] as const)('a round held by %s says why', (reason, words) => {
  show(
    round({
      ...queued,
      capability: 'inventree-effects/2',
      dispatch_state: 'queued',
      dispatch_waiting: reason,
    }),
    { writesTo: writer },
  )
  expect(screen.getByText(words)).toBeVisible()
})

test.each<[string, Partial<PartOutputDto>, string]>([
  ['not made yet', {}, 'Not created yet'],
  [
    'of unknown result',
    { certainty: 'unknown' },
    'Its result isn’t known yet; this round never creates it again.',
  ],
  [
    'deleted since',
    { certainty: 'confirmed', remote_pks: ['55'], deleted: true },
    'Part 55 was deleted in InvenTree. It isn’t created again.',
  ],
  [
    'changed since',
    { certainty: 'confirmed', remote_pks: ['55'], verification: 'missing_or_changed' },
    'Part 55 was created, but its latest inspection found it missing or changed. It isn’t created again.',
  ],
  [
    'that couldn’t be read',
    { certainty: 'confirmed', remote_pks: ['55'], verification: 'unavailable' },
    'Part 55 was created, but its latest inspection couldn’t read it. It isn’t created again.',
  ],
])('a Part %s says so', (_case, part, words) => {
  show(round({ part_outputs: [output(part)] }))
  expect(screen.getByText(words)).toBeVisible()
})

test('a Part that is ready links to it', () => {
  const ready = output({ certainty: 'confirmed', remote_pks: ['55'], usable: true })
  show(round({ part_outputs: [ready] }))
  expect(screen.getByRole('link', { name: 'Part 55' })).toHaveAttribute(
    'href',
    'https://inventory.example.test/web/part/55/',
  )
})

test.each<[string, Partial<SupportedEffectResultDto>, RegExp]>([
  ['refused', { rejected: true }, /^InvenTree refused this Part, so/],
  ['ruled out', { target_deleted: true }, /^Not created, and this round never will/],
])('a Part whose create was %s says so', (_case, step, words) => {
  show(round({ part_outputs: [output()], supported_effects: [effect(step)] }))
  expect(screen.getByText(words)).toBeVisible()
})

test('added stock links to its item', () => {
  show(round({ operations: [line({ certainty: 'confirmed', remote_pk: '7' })] }))
  expect(screen.getByRole('link', { name: 'Stock item 7' })).toHaveAttribute(
    'href',
    'https://inventory.example.test/web/stock/item/7/',
  )
})

test.each<[string, string, string]>([
  [
    'names the location',
    '43',
    'The lot has no location. InvenTree has the item in Drawer 1 (#43).',
  ],
  [
    'numbers one the batch never read',
    '55',
    'The lot has no location. InvenTree has the item in location #55.',
  ],
])('added stock whose lot gives no location %s InvenTree has it in', (_case, pk, words) => {
  show(
    round({
      operations: [line({ certainty: 'confirmed', remote_pk: '7', unplaced: { location_pk: pk } })],
    }),
  )
  expect(screen.getByText(words)).toBeVisible()
})

test('added stock says nothing of a location that InvenTree gave it none of', () => {
  show(
    round({
      operations: [
        line({ certainty: 'confirmed', remote_pk: '7', unplaced: { location_pk: null } }),
      ],
    }),
  )
  expect(screen.queryByText(/The lot has no location/)).toBeNull()
})

const lost = { certainty: 'unknown' } as const

test.each<[string, Partial<Operation>, RegExp]>([
  [
    'names what to look for',
    { part_label: 'Resistor', location_label: 'Drawer 1' },
    /Look there for a stock item of Resistor in Drawer 1\./,
  ],
  [
    'says InvenTree may have placed it, when its lot gives no location',
    { part_label: 'Resistor', location_label: 'No location', unplaced: { location_pk: null } },
    /Look there for a stock item of Resistor in the Part’s default location, or with none\./,
  ],
  [
    'keeps the item it matched',
    { remote_pk: '7' },
    /^Packet A’s result isn’t known yet\. This round never/,
  ],
])('a stock line whose reply was lost %s', (_case, place, words) => {
  show(round({ ...checking, operations: [line({ ...lost, ...place })] }))
  expect(screen.getByText(words)).toBeVisible()
})

const stockStep = (extra: Partial<SupportedEffectResultDto>) =>
  effect({
    kind: 'create_stock',
    operation_key: LOT,
    part_subject_id: LOT,
    wanted_by: [LOT],
    ...extra,
  })

test.each<[string, SupportedEffectResultDto[], Partial<Operation>, string]>([
  ['not sent yet', [], {}, 'Not added yet.'],
  [
    'refused',
    [stockStep({ rejected: true })],
    {},
    'InvenTree refused this stock item without naming a field, so it was not created.',
  ],
  [
    'whose location was deleted',
    [stockStep({ target_deleted: true })],
    {},
    'Not added: its Part, or a location it needs, was deleted in InvenTree.',
  ],
  [
    'whose Part can’t be made',
    [effect({ target_deleted: true }), stockStep({ target_deleted: true })],
    {},
    'Not added: its Part, a location it needs, or a record its Part needs, was deleted in InvenTree.',
  ],
])('a stock line %s says so', (_case, steps, operation, words) => {
  show(
    round({
      state: 'settled_incomplete',
      supported_effects: steps,
      operations: [line(operation)],
    }),
  )
  const row = within(screen.getByText('Packet A · 10').parentElement!)
  expect(row.getByText(words)).toBeVisible()
})

test('an unknown result, which nobody refused, links to nothing to correct', () => {
  show(round({ ...checking, supported_effects: [toVerify] }))
  expect(screen.queryByRole('link', { name: /^See in/ })).toBeNull()
})

test('a refusal says so, and doesn’t warn of an unconfirmed change', () => {
  const refusal = effect({ rejected: true })
  show(
    round({ state: 'settled_incomplete', effect_certainty: 'none', supported_effects: [refusal] }),
  )
  expect(screen.getByText(/InvenTree refused/)).toBeVisible()
  expect(screen.queryByText(/InvenTree may have made a change/)).toBeNull()
})

const stockPlace = batchHref(batch.id, {
  tab: 'review',
  view: 'records',
  recordType: 'stock_item',
  recordId: LOT,
})
const partPlace = batchHref(batch.id, {
  tab: 'review',
  view: 'records',
  recordType: 'part',
  recordId: PART,
})

test.each<[string, SupportedEffectResultDto, string, string]>([
  ['Part', effect(), 'Records', partPlace],
  ['stock item', stockStep({}), 'Records', stockPlace],
  [
    'stock location',
    effect({ kind: 'create_location' }),
    'Capture',
    batchHref(batch.id, { tab: 'capture' }),
  ],
])('a refused %s links to where its value is set', (_case, step, place, href) => {
  const refusal = { ...step, rejected: true as const }
  show(
    round({
      state: 'settled_incomplete',
      operations: [line()],
      effect_certainty: 'none',
      supported_effects: [refusal],
    }),
  )
  expect(screen.getByRole('link', { name: new RegExp(`^See in ${place}`) })).toHaveAttribute(
    'href',
    href,
  )
})

const toVerify = effect({
  certainty: 'unknown',
  remote_pks: ['55'],
  recovery_action: 'verify_effect',
})

// A step is offered to resume only once its round has settled (`supported-effect-result.ts`).
test.each<[string, string, Partial<ManualRunDto>]>([
  ['check', 'assessment', { ...checking, supported_effects: [toVerify] }],
  [
    'resume',
    'effect',
    {
      state: 'settled_incomplete',
      effect_certainty: 'none',
      supported_effects: [effect({ recovery_action: 'resume_effect' })],
    },
  ],
])('a step to %s is sent as its own kind of recovery', async (_case, kind, state) => {
  const run = round(state)
  const [step] = run.supported_effects!
  const command = show(run)
  await userEvent.click(screen.getAllByRole('button')[0])
  expect(command.mock.calls).toEqual([[run, 'recover', { kind, keys: [step.operation_key] }]])
})

test('records matched to an unknown result are named', () => {
  show(
    round({
      ...checking,
      part_outputs: [output({ certainty: 'unknown', remote_pks: ['55', '56'] })],
      operations: [line({ certainty: 'unknown', remote_pk: '7' })],
    }),
  )
  expect(screen.getByText('Matched records: 55, 56')).toBeVisible()
  expect(screen.getByText(/^Matched stock item 7; its full result is not confirmed/)).toBeVisible()
})

test('a check cancelled before it began still warns of what it left unknown', () => {
  const left = { state: 'stopping', effect_certainty: 'unknown', dispatch_state: 'queued' } as const
  show(round({ ...left, operations: [line({ certainty: 'unknown' })] }))
  expect(screen.getByText(/InvenTree may have made a change/)).toBeVisible()
})

test('a stock item deleted before it was confirmed is never made again', () => {
  const step = stockStep({ certainty: 'none', conflict: 'own_record_missing' })
  show(
    round({
      state: 'settled_incomplete',
      supported_effects: [step],
      operations: [line({ remote_pk: '7' })],
    }),
  )
  expect(
    screen.getByText('Stock item 7 was deleted in InvenTree. It isn’t created again.'),
  ).toBeVisible()
})

test('stock held back by an item an earlier round may have made isn’t waiting', () => {
  const step = stockStep({ conflict: 'earlier_stock_found' })
  show(round({ state: 'settled_incomplete', supported_effects: [step], operations: [line()] }))
  expect(
    screen.getByText('Not added: an item InvenTree has may be this lot’s already.'),
  ).toBeVisible()
  expect(screen.queryByText(/Not added yet/)).not.toBeInTheDocument()
})

test('a step of an excluded lot leads to that lot, where it is included again', () => {
  const step = stockStep({ rejected: true, may_prepare_again: true })
  const excluded = { reason: 'Damaged', at: '2026-12-27T00:00:00Z' }
  const [lot] = batch.lots
  const run = round({
    state: 'settled_incomplete',
    supported_effects: [step],
    operations: [line()],
  })
  show(run, { batch: { ...batch, lots: [{ ...lot!, excluded }] } })
  const row = screen.getByText('Packet A · 10').parentElement!
  expect(row).toHaveTextContent(
    /The only lot that could still send it is excluded, so it isn’t sent unless you include/,
  )
  expect(within(row).getByRole('link', { name: `See in Lots: ${lot!.label}` })).toHaveAttribute(
    'href',
    batchHref(batch.id, { tab: 'review', view: 'lots', lotId: LOT }),
  )
})

test('a step of a Part leads to a lot of it that can still be prepared', () => {
  const [added, left] = [id(21), id(22)]
  const image = effect({
    kind: 'part_image',
    part_subject_id: PART,
    certainty: 'none',
    rejected: true,
    may_prepare_again: true,
    wanted_by: [added, left],
  })
  const lots = [added, left].map((lot) => ({ id: lot, label: lot, part_subject_id: PART }))
  const run = round({
    state: 'settled_incomplete',
    supported_effects: [image],
    operations: lots.map(({ id: lot }) =>
      line({ operation_key: lot, lot_id: lot, lot_label: lot, certainty: 'confirmed' }),
    ),
  })
  const shown = { ...batch, lots } as unknown as CaptureSnapshotDto
  show(run, { batch: shown, claimed: [added] })
  expect(screen.getByRole('link', { name: /^See in Processing › Images/ })).toHaveAttribute(
    'href',
    `#${id(1)}/processing/images?lot=${left}`,
  )
})

test('a change to a Part the batch has twice leads to the one whose lot still wants it', () => {
  const [cleared, wanting, other] = [id(21), id(22), id(11)]
  const change = effect({
    kind: 'parameter_change',
    part_subject_id: PART,
    certainty: 'none',
    rejected: true,
    may_prepare_again: true,
    wanted_by: [wanting],
  })
  const lots = [
    { id: cleared, label: 'First', part_subject_id: PART },
    { id: wanting, label: 'Second', part_subject_id: other },
  ]
  const shown = { ...batch, lots } as unknown as CaptureSnapshotDto
  show(round({ state: 'settled_incomplete', supported_effects: [change] }), { batch: shown })
  expect(screen.getByRole('link', { name: /^See in Records/ })).toHaveAttribute(
    'href',
    batchHref(batch.id, { tab: 'review', view: 'records', recordType: 'part', recordId: other }),
  )
})

test('without an address for InvenTree its records are named, not linked', () => {
  show(round({ operations: [line({ certainty: 'confirmed', remote_pk: '7' })] }), {
    targetUrl: null,
  })
  expect(screen.getByText(/Stock item 7 added/)).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
})

test('nothing can be pressed while a command is being sent', () => {
  show(round({ ...queued, dispatch_state: 'not_requested' }), { busy: true })
  expect(screen.getByRole('button', { name: 'Queue supervised apply' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
})

test('each file of a Part says its name, its role and the record it is on, once', () => {
  const [pages, book] = [id(801), id(802)]
  const maker = { manufacturer_part: '88' }
  const existing = { destination_key: 'existing:144' }

  const file = (
    n: number,
    kind: 'part_attachment' | 'manufacturer_datasheet',
    inputs: SupportedEffectResultDto['inputs'],
  ) =>
    effect({
      operation_key: id(n),
      kind,
      label: `Attach “${inputs.comment}” to the ${kind === 'part_attachment' ? 'Part' : 'manufacturer part'}`,
      inputs,
    })

  const cut = { comment: 'Datasheet', version_id: pages }
  const whole = { comment: 'Datasheet (full document)', version_id: book }
  show(
    round({
      ...queued,
      supported_effects: [
        file(31, 'part_attachment', { ...existing, ...cut }),
        file(32, 'part_attachment', { ...existing, ...whole }),
        file(33, 'manufacturer_datasheet', { ...maker, ...cut }),
        file(34, 'manufacturer_datasheet', { ...maker, ...whole }),
      ],
    }),
    {
      files: new Map([
        [pages, 'timers.pdf · pages 140–142'],
        [book, 'timers.pdf'],
      ]),
    },
  )
  const rows = screen.getAllByText(/^Attach/).map((title) => title.parentElement!)
  expect(rows.map((row) => row.firstElementChild!.textContent)).toEqual([
    'Attach “Datasheet” to the Part: timers.pdf · pages 140–142',
    'Attach “Datasheet (full document)” to the Part: timers.pdf',
    'Attach “Datasheet” to the manufacturer part: timers.pdf · pages 140–142',
    'Attach “Datasheet (full document)” to the manufacturer part: timers.pdf',
  ])
  expect(rows.map((row) => within(row).getByText(/^On/).textContent)).toEqual([
    'On Part #144',
    'On Part #144',
    'On manufacturer part #88',
    'On manufacturer part #88',
  ])
  expect(within(rows[0]).getByRole('link', { name: 'Part #144' })).toHaveAttribute(
    'href',
    'https://inventory.example.test/web/part/144/',
  )
})

const ADDING =
  'InvenTree may be adding this now, or it is being checked. Its result isn’t known yet.'
const SAVING =
  'InvenTree may be saving this now, or it is being checked. Its result isn’t known yet.'
const KEPT = 'It isn’t known whether InvenTree kept this. This round never sends it again.'
const SAVED = 'It isn’t known whether InvenTree saved this. This round never sends it again.'

const STATUS_READ = 'It isn’t known whether InvenTree saved this. A check reads the order’s status.'

const createdOr = (record: string) =>
  `The new ${record} may have been created; this round never creates it again`

/** What each kind says while it is sent, and once its round stopped with an ID and no result. */
const UNKNOWN: Record<SupportedEffectResultDto['kind'], [sent: string, stopped: string]> = {
  create_stock: [ADDING, KEPT],
  create_part: [ADDING, KEPT],
  parameter: [ADDING, KEPT],
  manufacturer: [ADDING, KEPT],
  supplier: [ADDING, KEPT],
  part_attachment: [ADDING, KEPT],
  create_location: [ADDING, createdOr('location')],
  create_company: [ADDING, createdOr('supplier')],
  create_category: [ADDING, createdOr('category')],
  create_template: [ADDING, createdOr('parameter template')],
  create_category_link: [ADDING, createdOr('template link')],
  create_manufacturer: [ADDING, createdOr('manufacturer')],
  part_image: [SAVING, SAVED],
  datasheet_fill: [ADDING, KEPT],
  parameter_fill: [ADDING, SAVED],
  parameter_change: [
    SAVING,
    'It isn’t known whether the value changed from “5%” to “1%”. An inspection reads what the parameter holds now, so entering “1%” yourself in InvenTree settles this too. This round never sends it again.',
  ],
  add_manufacturer_part: [
    ADDING,
    'This manufacturer part may have been added to the Part. This round never sends it again.',
  ],
  add_supplier_part: [
    ADDING,
    'This supplier part may have been added to the Part. This round never sends it again.',
  ],
  manufacturer_datasheet: [ADDING, KEPT],
  link_stock_barcode: [SAVING, 'It isn’t known whether InvenTree saved this.'],
  stock_tags: [
    SAVING,
    'It isn’t known whether the tags were set. An inspection reads what the item has now, so tags you set yourself in InvenTree settle this too.',
  ],
  stock_note: [ADDING, KEPT],
  stock_attachment: [ADDING, KEPT],
  create_order: [ADDING, createdOr('purchase order')],
  order_note: [ADDING, KEPT],
  create_order_line: [ADDING, KEPT],
  issue_order: [SAVING, STATUS_READ],
  complete_order: [SAVING, STATUS_READ],
}
const UNKNOWN_KINDS = Object.entries(UNKNOWN) as [
  SupportedEffectResultDto['kind'],
  [string, string],
][]

test.each(UNKNOWN_KINDS)(
  '%s says what is known of it while it is sent, and after',
  (kind, said) => {
    const [sent, stopped] = said
    const inputs = { expected: '5%', data: '1%' }
    const step = effect({ kind, inputs, certainty: 'unknown' })
    const answered = { ...step, remote_pks: ['55'] }
    // An update has an ID from its request, and a create once InvenTree answers.
    const withId = kind === 'parameter_fill' ? SAVING : sent
    for (const [each, says] of [
      [step, sent],
      [answered, withId],
    ] as const) {
      show(round({ ...sending, supported_effects: [each] }))
      expect(screen.getByText(says)).toBeVisible()
      expect(screen.queryByText(/never|It isn’t known/)).toBeNull()
      cleanup()
    }

    show(round({ ...checking, supported_effects: [answered] }))
    expect(screen.getByText(stopped)).toBeVisible()
  },
)

const NOTE_REFUSED = 'InvenTree refused this stock note’s text, so nothing was created.'
const BY_HAND = 'Add it to the stock item in InvenTree instead.'

test.each<[string, Partial<SupportedEffectResultDto>, string]>([
  [
    'refused on stock that was made',
    { rejected: true, refused_fields: ['content'] },
    `${NOTE_REFUSED} It isn’t sent again. ${BY_HAND}`,
  ],
  [
    'said not made',
    { conflict: 'create_not_made' },
    `You said nothing was made. It isn’t sent again. If InvenTree still finishes it later, this round won’t know of it. ${BY_HAND}`,
  ],
  [
    'of an item deleted before it',
    { target_deleted: true, stock_item: undefined, goes_on: undefined },
    'Not sent, and never will be: its stock item was deleted in InvenTree.',
  ],
  [
    'whose stock was refused',
    {
      not_sent_because: 'not_made',
      may_prepare_again: true,
      stock_item: undefined,
      goes_on: undefined,
    },
    'Not sent by this round: a record it needs was never made. Preparing again sends this too, once what it needs can be made.',
  ],
])('a stock note %s says what can be done, and nothing else', (_state, extra, says) => {
  const note = effect({
    kind: 'stock_note',
    label: 'Add the stock item’s notes',
    part_subject_id: LOT,
    inputs: { title: 'Import notes' },
    stock_item: '7101',
    goes_on: { model: 'stockitem', pk: '7101' },
    ...extra,
  })
  show(round({ state: 'settled_incomplete', supported_effects: [note] }))
  const row = screen.getByText('Add the stock item’s notes').parentElement!
  expect(row.querySelector('p')).toHaveTextContent(says)
  expect(row.querySelector('p')!.textContent).toHaveLength(says.length)
})

describe('a step no round can send', () => {
  const note = (extra: Partial<SupportedEffectResultDto>) =>
    effect({
      kind: 'stock_note',
      label: 'Stock note',
      part_subject_id: LOT,
      inputs: { title: 'Import notes' },
      stock_item: '7101',
      rejected: true,
      refused_fields: ['content'],
      goes_on: { model: 'stockitem', pk: '7101' },
      ...extra,
    })

  const showNote = (extra: Partial<SupportedEffectResultDto>, options?: Shown) =>
    show(round({ state: 'settled_incomplete', supported_effects: [note(extra)] }), options)

  test('takes the operator’s answer', async () => {
    const command = showNote({ hand_answers: ['done', 'nothing_to_do'] })
    await press('Done in InvenTree: Stock note')
    await press('Nothing to do: Stock note')
    expect(command.mock.calls.map(([, ...rest]) => rest)).toEqual([
      ['recordByHand', { kind: 'by_hand', key: id(20), answer: 'done' }],
      ['recordByHand', { kind: 'by_hand', key: id(20), answer: 'nothing_to_do' }],
    ])
  })

  test('offers only the answers the server gives', () => {
    showNote({ hand_answers: ['nothing_to_do'] })
    expect(screen.getByRole('button', { name: 'Nothing to do: Stock note' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^Done in InvenTree/ })).toBeNull()
  })

  test('says what was answered and when, and still that the round didn’t make it', async () => {
    const answered_at = '2026-12-01T10:00:00.000Z'
    const command = showNote({ hand_record: { answer: 'done', answered_at } })
    const row = screen.getByText('Stock note').parentElement!
    expect(row.querySelector('p')).toHaveTextContent(`${NOTE_REFUSED} It isn’t sent again.`)
    expect(row).not.toHaveTextContent(BY_HAND)
    expect(within(row).getByText(/^You said this was done in InvenTree/)).toBeVisible()
    expect(row.querySelector('time')).toHaveAttribute('dateTime', answered_at)
    // Its record stays linked, and nothing sends the operator to change what was refused.
    const [link, ...others] = within(row).getAllByRole('link')
    expect(link).toHaveAttribute('href', 'https://inventory.example.test/web/stock/item/7101/')
    expect(others).toEqual([])
    expect(screen.queryByRole('button', { name: /^(Done|Nothing)/ })).toBeNull()

    await press('Take back your answer: Stock note')
    expect(command.mock.calls[0]?.slice(1)).toEqual([
      'recordByHand',
      { kind: 'by_hand', key: id(20), answer: null },
    ])
  })

  test('can’t be answered while a command is being sent', () => {
    showNote({ hand_answers: ['done', 'nothing_to_do'] }, { busy: true })
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled()
    }
  })

  test('without an answer to give or take back says nothing of one', () => {
    showNote({})
    expect(screen.queryByRole('button')).toBeNull()
  })
})

test('a filled value kept as it is leads to Records, only while a lot of its round is open', () => {
  const fill = effect({
    kind: 'parameter_fill',
    label: 'Power',
    conflict: 'record_kept_as_found',
    remote_pks: ['9101'],
    wanted_by: [LOT],
  })
  const run = round({
    state: 'settled_incomplete',
    operations: [line()],
    supported_effects: [fill],
  })

  const row = () => screen.getByText('Power').parentElement!.querySelector('p')!.textContent

  const keptWords = 'You kept #9101 as it is. This round writes nothing more to it.'

  show(run)
  expect(row()).toBe(`${keptWords} Preparing checks InvenTree again.`)
  expect(screen.getByRole('link', { name: /^See in Records/ })).toBeVisible()
  cleanup()

  show(run, { claimed: [LOT] })
  expect(row()).toBe(keptWords)
})

test('a round that left its order open stops saying so once a later one finishes it', () => {
  const orderRead = (status: 'placed' | 'complete', hour: number) => ({
    draft_id: id(30),
    pk: '12',
    number: 'PO-0012',
    last_read: { status, read_at: `2026-12-30T0${hour}:00:00.000Z` },
  })

  const first = round({ round_order: orderRead('placed', 1) })
  show(first)
  expect(screen.getByText(/It was still open when last read/)).toBeVisible()
  cleanup()

  const last = { run_id: id(501), round_number: '2', round_order: orderRead('complete', 2) }
  show(first, { later: [round(last)] })
  expect(screen.getByText(/^Placed when last read/)).toBeVisible()
  expect(screen.queryByText(/still open/)).toBeNull()
})

test('a round’s order is named, and so is one InvenTree deleted under stock only linked to it', () => {
  const round_order = {
    draft_id: id(30),
    pk: '12',
    number: 'PO-0012',
    last_read: { status: 'deleted', read_at: '2026-12-30T01:00:00.000Z' },
  } as const
  show(
    round({
      state: 'settled_incomplete',
      round_order,
      operations: [line()],
      supported_effects: [
        effect({ operation_key: LOT, kind: 'create_stock', target_deleted: true }),
      ],
    }),
  )
  expect(screen.getByRole('link', { name: 'PO-0012' })).toHaveAttribute(
    'href',
    'https://inventory.example.test/web/purchasing/purchase-order/12/',
  )
  expect(
    screen.getByText(
      /^Not added: its Part, a location it needs, or its purchase order, PO-0012, was deleted in InvenTree\./,
    ),
  ).toBeVisible()
})

test('a receipt with no answer never says it can’t go again, and offers what can be done', () => {
  const lost = (recovery_action: SupportedEffectResultDto['recovery_action']) =>
    round({
      ...checking,
      operations: [line({ certainty: 'unknown' })],
      supported_effects: [
        effect({ operation_key: LOT, kind: 'create_stock', certainty: 'unknown', recovery_action }),
      ],
    })

  show(lost('resend_receive'))
  expect(screen.getByText('It isn’t known yet whether InvenTree received Packet A.')).toBeVisible()
  expect(screen.getByText(/InvenTree won’t take it twice/)).toBeVisible()
  expect(screen.getByRole('button', { name: /^Receive it once more/ })).toBeEnabled()
  expect(screen.queryByText(/never (?:sends|creates) it again/)).toBeNull()
  cleanup()
  show(lost('settle_not_received'))
  expect(screen.getByRole('button', { name: /^Settle it as not received/ })).toBeEnabled()
})
