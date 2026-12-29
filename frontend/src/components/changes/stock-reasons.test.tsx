import { cleanup, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type {
  CaptureSnapshotDto,
  LotRoundDto,
  ManualRunDto,
  ManualWorkspaceDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { testId, EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { LotRoundNote } from '#/components/operator/LotRoundNote'
import { render } from '#/test/render'
import { Added } from './Added'
import { ReadyToAdd } from './ReadyToAdd'
import { RoundOutcome } from './RoundOutcome'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>

const LOT = testId('b', 1)
const batch = {
  ...EMPTY_CAPTURE,
  id: testId('a', 1),
  archived: false,
  parts: [],
  observations: [],
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'unset' } },
  lots: [{ ...OPERATOR_LOT, id: LOT, label: 'Packet A', part_subject_id: testId('d', 1) }],
  catalogue_drafts: [],
} as unknown as CaptureSnapshotDto

interface Said {
  effect: Partial<SupportedEffectResultDto>
  round: Partial<LotRoundDto>
  added: string
  /** The page the line links to. */
  place?: 'Records' | 'Lots' | 'Capture'
  lot: string
  ready: string
  /** The next round would stop at it again. */
  stops?: true
}

const CORRECT = 'Correct it if you need to, then prepare again.'

/** The two the next round's search or scan would find again, so each page says what to do first. */
const EARLIER = 'If it is this lot’s, exclude the lot. If it isn’t, add the lot again as a new one.'
const TAKEN =
  'If that item is this lot’s, exclude the lot. If it isn’t, take the barcode off it in InvenTree, then prepare again.'

/** Every reason a stock step can have. Null for a conflict only other kinds have, or one that keeps the lot. */
const REASONS: Record<Conflict | 'rejected' | 'deleted' | 'part_refused', Said | null> = {
  rejected: {
    effect: { rejected: true, refused_fields: ['purchase_price_currency'] },
    round: { rejected: true, refused_fields: ['purchase_price_currency'] },
    added:
      'InvenTree refused this stock item’s currency, so it was not created. Correct it in Records, then prepare again.',
    place: 'Records',
    lot: 'InvenTree refused its currency. Correct it in Records, then prepare again.',
    ready: 'InvenTree refused its currency.',
  },
  deleted: {
    effect: { target_deleted: true },
    round: { target_deleted: true },
    added:
      'Not added: its Part, or a location it needs, was deleted in InvenTree. Choose another in Lots, then prepare again.',
    place: 'Lots',
    lot: 'a record it needs was deleted in InvenTree. Choose another in Lots, then prepare again.',
    ready: 'A record it needs was deleted in InvenTree.',
  },
  part_refused: {
    effect: { not_sent_because: 'not_made' },
    round: { ruled_out_by: { kind: 'create_part', rejected: true, refused_fields: ['name'] } },
    added:
      'Not created, and this round never will: a record it needs was never made. Preparing again sends this too, once what it needs can be made.',
    lot: 'its Part wasn’t made: InvenTree refused its name. Correct it in Records, then prepare again.',
    ready: 'Its Part wasn’t made: InvenTree refused its name.',
  },
  create_not_made: {
    effect: { conflict: 'create_not_made' },
    round: { conflict: 'create_not_made' },
    added:
      'Not created: you said nothing was made. This round never creates it again. Prepare the lot again to send it in a new round.',
    lot: `you said nothing was made. ${CORRECT}`,
    ready: 'You said nothing was made.',
  },
  attribution_key_taken: {
    effect: { conflict: 'attribution_key_taken', key_owner: '60' },
    round: { conflict: 'attribution_key_taken', key_owner: '60' },
    added: `Not added: stock item #60 already has its intake barcode. ${TAKEN}`,
    lot: `stock item #60 already has its intake barcode. ${TAKEN}`,
    ready: `Stock item #60 already has its intake barcode. ${TAKEN}`,
    stops: true,
  },
  earlier_stock_found: {
    effect: { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
    round: { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
    added: `Not added: stock item #60 may be this lot’s already. ${EARLIER}`,
    lot: `stock item #60 may be this lot’s already. ${EARLIER}`,
    ready: `Stock item #60 may be this lot’s already. ${EARLIER}`,
    stops: true,
  },
  order_differs: {
    effect: { conflict: 'order_differs' },
    round: { conflict: 'order_differs' },
    added:
      'Not added: the order had another supplier, number or date in InvenTree. Correct the order in InvenTree, or start a new one in Capture. Then prepare again.',
    place: 'Capture',
    lot: 'the order had another supplier, number or date in InvenTree. Correct the order in InvenTree, or start a new one in Capture. Then prepare again.',
    ready:
      'The order had another supplier, number or date in InvenTree. Correct the order in InvenTree, or start a new one in Capture. Then prepare again.',
    stops: true,
  },
  order_status_changed: {
    effect: { conflict: 'order_status_changed', existing_record: { pk: '7', value: 'Cancelled' } },
    round: { conflict: 'order_status_changed', existing_record: { pk: '7', value: 'Cancelled' } },
    added: 'Not added: the order was “Cancelled” by then. Preparing checks InvenTree again.',
    lot: `the order was “Cancelled” by then. ${CORRECT}`,
    ready: 'The order was “Cancelled” by then.',
  },
  order_line_differs: {
    effect: { conflict: 'order_line_differs' },
    round: { conflict: 'order_line_differs' },
    added: 'Not added: its line on the order wasn’t as planned. Preparing checks InvenTree again.',
    lot: `its line on the order wasn’t as planned. ${CORRECT}`,
    ready: 'Its line on the order wasn’t as planned.',
  },
  order_line_received: {
    effect: { conflict: 'order_line_received' },
    round: { conflict: 'order_line_received' },
    added:
      'Not added: something was already received on its order line. Preparing checks InvenTree again.',
    lot: `something was already received on its order line. ${CORRECT}`,
    ready: 'Something was already received on its order line.',
  },
  order_settings_changed: {
    effect: { conflict: 'order_settings_changed' },
    round: { conflict: 'order_settings_changed' },
    added:
      'Not added: an InvenTree setting would have completed the order early, or converted the price. Preparing checks InvenTree again.',
    lot: `an InvenTree setting would have completed the order early, or converted the price. ${CORRECT}`,
    ready: 'An InvenTree setting would have completed the order early, or converted the price.',
  },
  part_virtual: {
    effect: { conflict: 'part_virtual' },
    round: { conflict: 'part_virtual' },
    added:
      'Not added: InvenTree had made its Part virtual, and receives no stock of one. Preparing checks InvenTree again.',
    lot: `InvenTree had made its Part virtual, and receives no stock of one. ${CORRECT}`,
    ready: 'InvenTree had made its Part virtual, and receives no stock of one.',
  },
  // Only an order's own steps have these.
  order_not_unique: null,
  order_left_as_is: null,
  // The lot's item was made or kept, so no round has it again.
  own_record_missing: null,
  record_kept_as_found: null,
  image_present: null,
  datasheet_present: null,
  parameter_present: null,
  parameter_filled: null,
  parameter_missing: null,
  attribution_conflict: null,
  attribution_key_unlinked: null,
  link_not_attributed: null,
  attachment_parent_missing: null,
  link_item_missing: null,
  part_missing: null,
  tags_conflict: null,
  existing_value_changed: null,
  part_locked: null,
  parameter_value_refused: null,
  manufacturer_part_present: null,
  supplier_part_present: null,
  company_role_missing: null,
  part_not_purchaseable: null,
}

const cases = Object.entries(REASONS).flatMap(([name, said]) =>
  said ? ([[name, said]] as const) : [],
)

const step = (facts: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
  operation_key: LOT,
  part_subject_id: LOT,
  kind: 'create_stock',
  label: 'Packet A',
  dependencies: [],
  inputs: {},
  certainty: 'none',
  remote_pks: [],
  verification: null,
  recovery_action: null,
  may_prepare_again: true,
  ...facts,
})

const PHOTO = step({
  operation_key: testId('c', 1),
  kind: 'stock_attachment',
  label: 'Attach its photo',
  dependencies: [LOT],
  not_sent_because: 'not_made',
})

const roundOf = (...effects: SupportedEffectResultDto[]) =>
  ({
    run_id: testId('e', 2),
    batch_id: batch.id,
    round_number: '2',
    state: 'settled_incomplete',
    dispatch_state: 'finished',
    confirmed_stock_ids: [],
    supported_effects: effects,
    operations: [
      { operation_key: LOT, lot_id: LOT, lot_label: 'Packet A', quantity: '10', certainty: 'none' },
    ],
  }) as unknown as ManualRunDto

const showRound = (run: ManualRunDto) =>
  render(
    <RoundOutcome
      batch={batch}
      run={run}
      runs={[run]}
      claimed={new Set()}
      files={new Map()}
      busy={false}
      command={() => {}}
      targetUrl={null}
    />,
  )

const roundFor = (said: Said): LotRoundDto => ({
  round_number: '2',
  run_id: null,
  outcome: 'not_made',
  live: false,
  ...said.round,
})

const ready = {
  lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
  preparations: [],
  runs: [],
} as unknown as ManualWorkspaceDto

function showNotIncluded(round: LotRoundDto, archived = false) {
  render(
    <Added
      batch={{ ...batch, archived }}
      workspace={ready}
      busy={false}
      command={() => {}}
      targetUrl={null}
      released={new Map([[LOT, round]])}
    />,
  )
  return within(screen.getByRole('region', { name: 'Not included' })).getByRole('listitem')
}

function showReady(round: LotRoundDto) {
  render(
    <ReadyToAdd
      batch={batch}
      workspace={ready}
      preview={null}
      busy={false}
      choose={() => {}}
      prepareLots={async () => null}
      approve={async () => null}
      readTree={async () => {
        throw new Error('no preparation to read')
      }}
      writesTo={undefined}
      released={new Map([[LOT, round]])}
    />,
  )
  return screen.getByRole('checkbox', { name: 'Packet A' })
}

it.each(cases)('a lot never added, %s, reads the same on every page', (_name, said) => {
  showRound(roundOf(step(said.effect)))
  expect(screen.getByText('Packet A · 10').nextElementSibling?.textContent).toBe(said.added)
  // The way on is said once, on the line, with its link.
  const links = screen.queryAllByRole('link', { name: /^See in/ })
  expect(links).toHaveLength(said.place ? 1 : 0)
  if (said.place) {
    expect(links[0]).toHaveAccessibleName(`See in ${said.place}: Packet A`)
    expect(links[0]!.parentElement).toContainElement(screen.getByText('Packet A · 10'))
  }
  const wayOn = said.added.slice(said.added.lastIndexOf('. ', said.added.length - 2) + 2)
  expect(document.body.textContent.split(wayOn)).toHaveLength(2)
  cleanup()

  const round = roundFor(said)
  const { container } = render(
    <LotRoundNote batch={batch} lot={batch.lots[0]!} round={round} on="Lots" />,
  )
  expect(container.textContent).toMatch(/Round 2 didn’t add this lot: /)
  expect(container.textContent.split('didn’t add this lot: ')[1]).toBe(said.lot)
  cleanup()

  const box = showReady(round)
  expect(box).toHaveAccessibleDescription(`Not added in round 2 ${said.ready}`)
  expect(box).toBeEnabled()
  // The operator ticks one the next round would stop at again, once that is settled.
  expect(box).toHaveProperty('checked', said.stops !== true)
  cleanup()

  expect(showNotIncluded(round)).toHaveTextContent(
    `Packet A${said.stops ? said.ready : 'Ready, not prepared yet'}`,
  )
})

it.each(cases)(
  'the steps of a lot never added, %s, leave the reason to its line',
  (_name, said) => {
    showRound(roundOf(step(said.effect), PHOTO))
    const row = screen.getByText('Packet A').nextElementSibling!
    const photo = screen.getByText('Attach its photo').nextElementSibling!
    if (said.stops || said.effect.rejected) {
      expect(row.textContent).toBe('Not added by this round.')
    }
    expect(photo.textContent).toMatch(
      said.stops
        ? /Settle its stock item first: (stock item #60 (may be|already has)|the order had)/
        : /Preparing again sends this too, once what it needs can be made\.$/,
    )
  },
)

it('a lot whose new location lost its parent is sent to Capture on every page', () => {
  const location = step({
    operation_key: testId('c', 2),
    kind: 'create_location',
    part_subject_id: testId('c', 2),
    label: 'Create location Shelf',
    target_deleted: true,
  })
  const stock = step({ target_deleted: true, deleted_need: location.operation_key })
  const photo = { ...PHOTO, not_sent_because: undefined }
  showRound(roundOf(location, stock, photo))
  const line = screen.getByText('Packet A · 10').parentElement!
  expect(line).toHaveTextContent(/Choose another in Capture, then prepare again\./)
  expect(line).not.toHaveTextContent(/in Lots/)
  expect(within(line).getByRole('link', { name: /^See in Capture/ })).toBeVisible()
  expect(screen.getByText('Attach its photo').nextElementSibling).toHaveTextContent(
    /^Not sent by this round: .* Preparing again sends this too/,
  )
  cleanup()

  const round = {
    ...roundFor(REASONS.deleted!),
    ruled_out_by: { kind: 'create_location', target_deleted: true },
  } satisfies LotRoundDto
  const { container } = render(
    <LotRoundNote batch={batch} lot={batch.lots[0]!} round={round} on="Lots" />,
  )
  expect(container).toHaveTextContent(/Choose another in Capture, then prepare again\.$/)
  expect(screen.getByRole('link', { name: 'Capture' })).toBeVisible()
})

it('a refused new Part may be there already, on the lot’s page and in Ready to add', () => {
  const round = {
    ...roundFor(REASONS.part_refused!),
    ruled_out_by: { kind: 'create_part', rejected: true },
  } satisfies LotRoundDto
  const says = /InvenTree refused it without naming a field, and may already have the same record\./
  expect(showNotIncluded(round)).toBeVisible()
  cleanup()
  const { container } = render(
    <LotRoundNote batch={batch} lot={batch.lots[0]!} round={round} on="Lots" />,
  )
  expect(container).toHaveTextContent(says)
  cleanup()
  expect(showReady(round)).toHaveAccessibleDescription(says)
})

it('an archived batch gives a lot’s reason and nothing to do about it', () => {
  const round = roundFor(REASONS.earlier_stock_found!)
  expect(showNotIncluded(round, true)).toHaveTextContent(
    /Stock item #60 may be this lot’s already\.$/,
  )
})
