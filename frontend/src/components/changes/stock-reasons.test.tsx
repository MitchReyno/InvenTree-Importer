import { cleanup, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type {
  CaptureSnapshotDto,
  LotRoundDto,
  ManualRunDto,
  ManualWorkspaceDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { LotRoundNote } from '#/components/operator/LotRoundNote'
import { render } from '#/test/render'
import { ReadyToAdd } from './ReadyToAdd'
import { RoundOutcome } from './RoundOutcome'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>

const LOT = testId('b', 1)
const batch = {
  id: testId('a', 1),
  archived: false,
  parts: [],
  observations: [],
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'unset' } },
  lots: [{ id: LOT, label: 'Packet A', part_subject_id: null }],
} as unknown as CaptureSnapshotDto

interface Said {
  effect: Partial<SupportedEffectResultDto>
  round: Partial<LotRoundDto>
  added: string
  lot: string
  ready: string
}

const CORRECT = 'Correct it if you need to, then prepare it again.'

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
      'InvenTree refused this stock item’s currency, so it was not created. Correct it in Review, then prepare again.',
    lot: `InvenTree refused its currency. ${CORRECT}`,
    ready: 'InvenTree refused its currency.',
  },
  deleted: {
    effect: { target_deleted: true },
    round: { target_deleted: true },
    added:
      'Not added: its Part, or a location it needs, was deleted in InvenTree. Choose another in Review, then prepare again.',
    lot: `a record it needs was deleted in InvenTree. ${CORRECT}`,
    ready: 'A record it needs was deleted in InvenTree.',
  },
  part_refused: {
    effect: { not_sent_because: 'not_made' },
    round: { ruled_out_by: { kind: 'create_part', rejected: true, refused_fields: ['name'] } },
    added:
      'Not created, and this round never will: a record it needs was never made. Preparing again sends this too, once what it needs can be made.',
    lot: `its Part wasn’t made: InvenTree refused its name. ${CORRECT}`,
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
  },
  earlier_stock_found: {
    effect: { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
    round: { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
    added: `Not added: stock item #60 may be this lot’s already. ${EARLIER}`,
    lot: `stock item #60 may be this lot’s already. ${EARLIER}`,
    ready: `Stock item #60 may be this lot’s already. ${EARLIER}`,
  },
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

it.each(cases)('a lot never added, %s, reads the same on every page', (_name, said) => {
  const effect: SupportedEffectResultDto = {
    operation_key: LOT,
    part_subject_id: LOT,
    kind: 'create_stock',
    label: 'Create stock',
    dependencies: [],
    inputs: {},
    certainty: 'none',
    remote_pks: [],
    verification: null,
    recovery_action: null,
    may_prepare_again: true,
    ...said.effect,
  }
  const run = {
    run_id: testId('e', 2),
    batch_id: batch.id,
    round_number: '2',
    state: 'settled_incomplete',
    dispatch_state: 'finished',
    confirmed_stock_ids: [],
    supported_effects: [effect],
    operations: [
      { operation_key: LOT, lot_id: LOT, lot_label: 'Packet A', quantity: '10', certainty: 'none' },
    ],
  } as unknown as ManualRunDto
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
  expect(screen.getByText('Packet A · 10').nextElementSibling?.textContent).toBe(said.added)
  // The way on is said once, on the line; the step's own row keeps the link.
  const wayOn = said.added.slice(said.added.lastIndexOf('. ', said.added.length - 2) + 2)
  expect(document.body.textContent.split(wayOn)).toHaveLength(2)
  cleanup()

  const round: LotRoundDto = {
    round_number: '2',
    run_id: null,
    outcome: 'not_made',
    live: false,
    ...said.round,
  }
  const { container } = render(<LotRoundNote batchId={batch.id} round={round} closed={false} />)
  expect(container.textContent).toMatch(/Round 2 didn’t add this lot: /)
  expect(container.textContent.split('didn’t add this lot: ')[1]).toBe(said.lot)
  cleanup()

  render(
    <ReadyToAdd
      batch={batch}
      workspace={
        {
          lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
          preparations: [],
        } as unknown as ManualWorkspaceDto
      }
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
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toHaveAccessibleDescription(
    `Not added in round 2 ${said.ready}`,
  )
})
