import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type {
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualRunDto,
  ManualWorkspaceDto,
  PartOutputDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { render } from '#/test/render'
import type { ApprovalTarget } from '#/header/approval-target'
import { eventTimeText } from '#/components/ui'
import { Added } from './Added'

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const [lotA, lotB, lotC, lotD] = [101, 102, 103, 104].map(id)
const partSubject = id(10)
const batch = {
  id: id(1),
  archived: false,
  lots: [
    { id: lotA, label: 'Packet A', part_subject_id: partSubject },
    { id: lotB, label: 'Packet B', part_subject_id: partSubject },
    { id: lotC, label: 'Packet C', part_subject_id: partSubject },
    { id: lotD, label: 'Packet D', part_subject_id: partSubject },
  ],
} as unknown as CaptureSnapshotDto

const operation = (
  lot: string,
  certainty: 'none' | 'confirmed' | 'unknown',
  pk: string | null,
) => ({
  operation_key: lot,
  lot_id: lot,
  lot_label: batch.lots.find((value) => value.id === lot)!.label,
  quantity: '10',
  certainty,
  remote_pk: pk,
  recovery_allowed: false,
})

function run(n: number, value: Partial<ManualRunDto>): ManualRunDto {
  return {
    run_id: id(500 + n),
    approval_id: id(600 + n),
    preparation_id: id(700 + n),
    batch_id: batch.id,
    revision: '3',
    round_number: String(n),
    state: 'settled_complete',
    effect_certainty: 'confirmed',
    confirmed_stock_ids: [],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [],
    cursor: { stream_id: id(9), sequence: '1' },
    ...value,
  } as ManualRunDto
}

const confirmed = run(1, {
  confirmed_stock_ids: ['7101'],
  operations: [operation(lotA, 'confirmed', '7101')],
  part_outputs: [
    {
      operation_key: id(800),
      label: 'Carbon film resistor',
      usable: true,
      certainty: 'confirmed',
      remote_pks: ['77'],
      verification: null,
    },
  ] as ManualRunDto['part_outputs'],
})
const uncertain = run(2, {
  capability: 'owned-fake-effects/3',
  state: 'recovery_required',
  effect_certainty: 'unknown',
  attributed_stock_ids: ['7102'],
  operations: [operation(lotB, 'unknown', '7102')],
  supported_effects: [
    {
      operation_key: id(801),
      part_subject_id: partSubject,
      kind: 'parameter',
      label: 'Create mapped parameter',
      dependencies: [],
      inputs: {},
      certainty: 'unknown',
      remote_pks: [],
      verification: null,
      recovery_action: null,
      rejected: true,
    },
    // Not sent, because the round stopped first: nothing refused.
    {
      operation_key: id(803),
      part_subject_id: partSubject,
      kind: 'supplier',
      label: 'Create supplier relationship',
      dependencies: [],
      inputs: {},
      certainty: 'none',
      remote_pks: [],
      verification: null,
      recovery_action: null,
    },
    // As the server builds them: one create per stock operation, owned by the lot.
    {
      operation_key: lotB,
      part_subject_id: lotB,
      kind: 'create_stock',
      label: 'Create stock',
      dependencies: [],
      inputs: {},
      certainty: 'unknown',
      remote_pks: ['7102'],
      verification: null,
      recovery_action: null,
    },
    {
      operation_key: id(802),
      part_subject_id: partSubject,
      kind: 'manufacturer',
      label: 'Create manufacturer relationship',
      dependencies: [],
      inputs: {},
      certainty: 'none',
      remote_pks: [],
      verification: null,
      recovery_action: null,
    },
  ] as ManualRunDto['supported_effects'],
})

function workspace(
  runs: ManualRunDto[],
  preparations: ManualPreviewDto[] = [],
): ManualWorkspaceDto {
  return {
    lots: [
      {
        lot_id: lotA,
        reviewed: true,
        issues: [
          {
            code: 'original_contribution_already_approved',
            message: 'Added',
            lot_id: lotA,
            run_id: null,
          },
        ],
      },
      {
        lot_id: lotB,
        reviewed: true,
        issues: [
          {
            code: 'original_contribution_already_approved',
            message: 'Added',
            lot_id: lotB,
            run_id: null,
          },
        ],
      },
      { lot_id: lotC, reviewed: false, issues: [] },
    ],
    runs,
    preparations,
  } as unknown as ManualWorkspaceDto
}

const OWNED: ApprovalTarget = { writes: 'owned_test', label: null, writer: null }
const WORKSHOP: ApprovalTarget = {
  writes: 'designated_server',
  label: 'Workshop InvenTree',
  writer: 'intake-writer',
}

function setup(
  runs: ManualRunDto[],
  preparations: ManualPreviewDto[] = [],
  writesTo: ApprovalTarget = OWNED,
) {
  const command = vi.fn()
  const view = render(
    <Added
      batch={batch}
      workspace={workspace(runs, preparations)}
      busy={false}
      command={command}
      targetUrl="https://inventory.example.test/"
      writesTo={writesTo}
    />,
  )
  return { ...view, command }
}

describe('Added', () => {
  it('names the test target only when approvals write to the owned test inventory', () => {
    setup([confirmed], [], WORKSHOP)
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).not.toHaveTextContent('Test InvenTree')
  })

  // A `/4` stock line whose create reply was lost, as the run reports it (`review/runs.service.ts`).
  const lostFourth = (n: number) =>
    run(n, {
      capability: 'inventree-effects/1',
      state: 'recovery_required',
      effect_certainty: 'unknown',
      operations: [
        {
          ...operation(lotC, 'unknown', null),
          part_label: 'RES-0144 10k resistor',
          location_label: 'Drawer 3',
        },
        operation(lotD, 'unknown', '7104'),
      ],
    })

  it('a lost create on a designated server names the Part and location to inspect', () => {
    setup([lostFourth(6)], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to Workshop InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3. It is never created again.',
    )
    expect(round).toHaveTextContent('Packet D’s result isn’t known yet. It is never created again.')
    expect(round).toHaveTextContent('each line below says how its result is checked')
    expect(round).not.toHaveTextContent('import reference')
    expect(within(round).queryByRole('button', { name: /create|retry|again/i })).toBeNull()
  })

  it.each([
    ['restarted read-only', { writes: 'none', label: null, writer: null } as ApprovalTarget],
    ['before the connection is read', undefined],
  ])('a /4 round keeps its own wording %s', (_, writesTo) => {
    render(
      <Added
        batch={batch}
        workspace={workspace([lostFourth(6)])}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
        writesTo={writesTo}
      />,
    )
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).not.toHaveTextContent('import reference')
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3. It is never created again.',
    )
  })

  // As `review/runs.service.ts` reports a queued dispatch the runner refuses to start.
  const waiting = (n: number, reason: ManualRunDto['dispatch_waiting']) =>
    run(n, {
      state: 'queued',
      effect_certainty: 'none',
      dispatch_state: 'queued',
      dispatch_waiting: reason,
      operations: [operation(lotC, 'none', null)],
    })

  it('a waiting round says why the runner has not started it, and that nothing is sent', () => {
    setup(
      [waiting(7, 'writer_identity_changed'), waiting(8, 'writer_identity_unreadable')],
      [],
      WORKSHOP,
    )
    const changed = screen.getByRole('region', { name: 'Round 7' })
    expect(changed).toHaveTextContent('Round 7 · Queued, waiting for the writer check')
    expect(changed).toHaveTextContent('Waiting for the supervised runner.')
    expect(changed).toHaveTextContent(
      'The runner’s InvenTree token didn’t identify as intake-writer, so nothing is sent. The round starts once the runner is restarted with intake-writer’s token.',
    )
    const unreadable = screen.getByRole('region', { name: 'Round 8' })
    expect(unreadable).toHaveTextContent(
      'The runner couldn’t confirm with Workshop InvenTree whose token it holds, so nothing is sent. Possible causes: Workshop InvenTree isn’t answering, it refused the token, or its reply couldn’t be read. The runner keeps checking and starts the round once the check passes; a new token takes effect when the runner restarts.',
    )
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('Waiting for the writer check')
    expect(strip).not.toHaveTextContent('Adding now')
  })

  it('a waiting round cancelled before the runner settles it shows it stopping, not waiting', () => {
    // As `review/runs.service.ts` reports a queued dispatch a newer cancellation revoked.
    setup(
      [
        {
          ...waiting(7, undefined),
          state: 'stopping',
          cancellation_requested: true,
        },
      ],
      [],
      WORKSHOP,
    )
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Cancelling; nothing more is sent')
    expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
    expect(round).not.toHaveTextContent('waiting to be queued')
    expect(round).toHaveTextContent('Cancellation was requested.')
    expect(screen.getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('Stopping')
    expect(strip).not.toHaveTextContent('Adding now')
  })

  it('control: a queued round the runner has not refused gives no reason', () => {
    setup([waiting(9, undefined)], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 9' })
    expect(round).toHaveTextContent('Round 9 · Queued for the supervised runner')
    expect(round).toHaveTextContent('Waiting for the supervised runner.')
    expect(round).not.toHaveTextContent('nothing is sent')
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('Queued')
  })

  const effect = (
    kind: SupportedEffectResultDto['kind'],
    operationKey: string,
    fields: Partial<SupportedEffectResultDto>,
  ): SupportedEffectResultDto => ({
    operation_key: operationKey,
    part_subject_id: partSubject,
    kind,
    label: kind,
    dependencies: [],
    inputs: {},
    certainty: 'none',
    remote_pks: [],
    verification: null,
    recovery_action: null,
    ...fields,
  })

  const partKey = id(810)
  const linkKey = id(811)

  const stockLine = (certainty: 'none' | 'confirmed' | 'unknown', pk: string | null) => ({
    ...operation(lotD, certainty, pk),
    part_label: 'RES-0144 10k resistor',
    location_label: 'Drawer 3',
  })

  const part = (certainty: 'confirmed' | 'unknown', pks: string[]) => ({
    label: 'RES-0144 10k resistor',
    operation_key: partKey,
    part_subject_id: partSubject,
    spec_sha256: 'a'.repeat(64),
    certainty,
    remote_pks: pks,
    usable: certainty === 'confirmed',
    verification: null,
  })

  /**
   * What a `/4` run on a designated server needs checking for, as `review/runs.service.ts` reports
   * it while a request's dispatch is queued or running. A check, a resend and an apply look alike:
   * - an unknown effect makes the run `recovery_required`, and the journal holds one at most
   *   (`execution/authority.service.ts` `snapshot`; `execution/effects/link-recovery.ts`);
   * - the stock operations derive from the `create_stock` effects (`snapshot`);
   * - a link names its confirmed line's item (`runs.service.ts` `lineItem`);
   * - while the dispatch is active, no effect offers a recovery (`review/supported-effect-result.ts`).
   */
  const SNAPSHOTS = {
    // A check of a stock create whose reply was lost after InvenTree named the item.
    check: {
      effect_certainty: 'unknown',
      attributed_stock_ids: ['7104'],
      operations: [stockLine('unknown', '7104')],
      part_outputs: [part('confirmed', ['77'])],
      supported_effects: [
        effect('create_stock', lotD, {
          part_subject_id: lotD,
          certainty: 'unknown',
          remote_pks: ['7104'],
        }),
        effect('link_stock_barcode', linkKey, { dependencies: [lotD] }),
      ],
    },
    // A barcode resend: the stock create is confirmed and its dependent link is unknown.
    resend: {
      effect_certainty: 'confirmed',
      confirmed_stock_ids: ['7104'],
      attributed_stock_ids: ['7104'],
      operations: [stockLine('confirmed', '7104')],
      part_outputs: [part('confirmed', ['77'])],
      supported_effects: [
        effect('create_stock', lotD, {
          part_subject_id: lotD,
          certainty: 'confirmed',
          remote_pks: ['7104'],
        }),
        effect('link_stock_barcode', linkKey, {
          dependencies: [lotD],
          certainty: 'unknown',
          remote_pks: ['7104'],
          stock_item: '7104',
        }),
      ],
    },
    // An ordinary apply whose Part create was sent and whose reply has not come back: its stock
    // create waits on the Part, unsent, with no PK.
    partCreate: {
      effect_certainty: 'none',
      operations: [stockLine('none', null)],
      part_outputs: [part('unknown', [])],
      supported_effects: [
        effect('create_part', partKey, { certainty: 'unknown' }),
        effect('create_stock', lotD, { part_subject_id: lotD, dependencies: [partKey] }),
        effect('link_stock_barcode', linkKey, { dependencies: [lotD] }),
      ],
    },
  } satisfies Record<string, Partial<ManualRunDto>>

  const pending = (n: number, request: keyof typeof SNAPSHOTS, value: Partial<ManualRunDto>) =>
    run(n, {
      capability: 'inventree-effects/1',
      state: 'recovery_required',
      dispatch_state: 'queued',
      ...SNAPSHOTS[request],
      ...value,
    })

  const UNKNOWN_WARNING = 'InvenTree may have made a change this round hasn’t confirmed'
  /** Wording that would claim the request only reads. */
  const CHECK_WORDING = /Check queued|Checking/

  it.each([
    ['a queued check', pending(7, 'check', {})],
    [
      'a check waiting for the writer',
      pending(7, 'check', { dispatch_waiting: 'writer_identity_changed' }),
    ],
    ['a queued resend', pending(7, 'resend', {})],
    ['a running check', pending(7, 'check', { dispatch_state: 'running' })],
    ['an apply with a reply outstanding', pending(7, 'partCreate', { dispatch_state: 'running' })],
    [
      'a cancelled request',
      pending(7, 'check', { state: 'stopping', cancellation_requested: true }),
    ],
  ])('the whole page never says more than is known about %s', (_, snapshot) => {
    const { container } = setup([snapshot], [], WORKSHOP)
    expect(screen.getByRole('region', { name: 'Outcome' })).toBeVisible()
    // Saying a result needs checking, or naming the writer check, is true; a check under way isn't.
    const text = (container.textContent ?? '').replace(/needs checking|writer check/gi, '')
    expect(text).not.toMatch(/being checked|Checking|Check queued/i)
    // A Part create or a barcode link is unknown as often as a stock create.
    expect(text).not.toMatch('Stock may have been created')
  })

  it('a request waiting for the writer says so, keeps its warning and can be cancelled', async () => {
    const waiting = pending(7, 'check', { dispatch_waiting: 'writer_identity_changed' })
    const { command } = setup([waiting], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Request queued, waiting for the writer check')
    expect(round).toHaveTextContent(UNKNOWN_WARNING)
    expect(round).toHaveTextContent('Waiting for the supervised runner.')
    expect(round).toHaveTextContent(
      'The runner’s InvenTree token didn’t identify as intake-writer, so nothing is sent. The request starts once the runner is restarted with intake-writer’s token.',
    )
    expect(round).not.toHaveTextContent(CHECK_WORDING)
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent(
      'Waiting for the writer check',
    )
    await userEvent.click(within(round).getByRole('button', { name: 'Request cancellation' }))
    expect(command).toHaveBeenCalledWith(waiting, 'cancel')
  })

  it.each([
    ['a check', 'check'],
    ['a barcode resend', 'resend'],
  ] as const)('%s queued for the runner is a queued request and can be cancelled', (_, request) => {
    setup([pending(7, request, {})], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Request queued for the supervised runner')
    expect(round).toHaveTextContent(UNKNOWN_WARNING)
    expect(round).toHaveTextContent('Waiting for the supervised runner.')
    expect(round).not.toHaveTextContent('nothing is sent')
    expect(round).not.toHaveTextContent(CHECK_WORDING)
    expect(within(round).getByRole('button', { name: 'Request cancellation' })).toBeEnabled()
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('Queued')
  })

  it.each([
    ['a running check', 'check'],
    ['an apply with a create reply outstanding', 'partCreate'],
  ] as const)(
    '%s says the runner is working on the round, and offers no cancellation',
    (_, request) => {
      setup([pending(7, request, { dispatch_state: 'running' })], [], WORKSHOP)
      const round = screen.getByRole('region', { name: 'Round 7' })
      expect(round).toHaveTextContent('Round 7 · The runner is working on this round')
      expect(round).toHaveTextContent(UNKNOWN_WARNING)
      expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
      expect(round).not.toHaveTextContent(CHECK_WORDING)
      // Once the runner has claimed it, a cancellation is not known to stop it.
      expect(within(round).queryByRole('button', { name: 'Request cancellation' })).toBeNull()
      const strip = screen.getByRole('region', { name: 'Outcome' })
      expect(strip).toHaveTextContent('Working in InvenTree')
      expect(strip).not.toHaveTextContent('Adding now')
    },
  )

  it('an apply with a Part create outstanding says the Part’s result isn’t known yet', () => {
    setup([pending(7, 'partCreate', { dispatch_state: 'running' })], [], WORKSHOP)
    expect(screen.getByRole('region', { name: 'Round 7' })).toHaveTextContent(
      'Its result isn’t known yet; it is never created again.',
    )
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('1 uncertain')
  })

  it('a Part the runner has not sent yet says it is not created yet', () => {
    // An apply under way before its Part create is sent: nothing is unknown.
    setup(
      [
        run(7, {
          capability: 'inventree-effects/1',
          state: 'queued',
          dispatch_state: 'running',
          effect_certainty: 'none',
          operations: [stockLine('none', null)],
          part_outputs: [{ ...part('unknown', []), certainty: 'none' }],
          supported_effects: [
            effect('create_part', partKey, {}),
            effect('create_stock', lotD, { part_subject_id: lotD, dependencies: [partKey] }),
          ],
        }),
      ],
      [],
      WORKSHOP,
    )
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Not created yet')
    expect(round).not.toHaveTextContent('isn’t known yet')
    expect(round).not.toHaveTextContent(UNKNOWN_WARNING)
  })

  // Every Part output the server can report (`review/runs.service.ts` `partOutputs`): a usable one
  // is confirmed as one record with no failed inspection (`execution/effects/state-rules.ts`
  // `recordUsable`), and a verification that matches confirms an unknown create.
  const LOST = 'Its result isn’t known yet; it is never created again.'
  it.each([
    [
      'unsent, before the round is queued',
      { certainty: 'none' },
      { unstarted: true },
      'Will be created once this round is queued',
    ],
    ['unsent, once the round has started', { certainty: 'none' }, {}, 'Not created yet'],
    ['unknown, never inspected', { certainty: 'unknown' }, {}, LOST],
    [
      'unknown, inspected missing or changed',
      { certainty: 'unknown', remote_pks: ['77'], verification: 'missing_or_changed' },
      {},
      LOST,
    ],
    [
      'unknown, inspection unreadable',
      { certainty: 'unknown', remote_pks: ['77'], verification: 'unavailable' },
      {},
      LOST,
    ],
    [
      'confirmed, never inspected',
      { certainty: 'confirmed', remote_pks: ['77'], usable: true },
      {},
      'Part 77 is ready',
    ],
    [
      'confirmed, inspected and matching',
      { certainty: 'confirmed', remote_pks: ['77'], usable: true, verification: 'matches' },
      {},
      'Part 77 is ready',
    ],
    [
      'confirmed, inspected missing or changed',
      { certainty: 'confirmed', remote_pks: ['77'], verification: 'missing_or_changed' },
      {},
      'Part 77 was created, but its latest inspection found it missing or changed. It is never created again.',
    ],
    [
      'confirmed, inspection unreadable',
      { certainty: 'confirmed', remote_pks: ['77'], verification: 'unavailable' },
      {},
      'Part 77 was created, but its latest inspection couldn’t read it. It is never created again.',
    ],
    [
      'deleted in InvenTree',
      { certainty: 'confirmed', remote_pks: ['77'], deleted: true },
      {},
      'Part 77 was deleted in InvenTree. It is never created again.',
    ],
    [
      'refused by InvenTree',
      { certainty: 'unknown' },
      { refused: true },
      'InvenTree refused this Part, so it was not created.',
    ],
  ] satisfies [string, Partial<PartOutputDto>, { unstarted?: true; refused?: true }, string][])(
    'a Part output %s says exactly what is known',
    (_, output, round, line) => {
      const unstarted = 'unstarted' in round
      setup(
        [
          run(7, {
            capability: 'inventree-effects/1',
            state: unstarted ? 'queued' : 'settled_incomplete',
            dispatch_state: unstarted ? 'not_requested' : 'finished',
            effect_certainty: 'none',
            operations: [stockLine('none', null)],
            part_outputs: [{ ...part('unknown', []), usable: false, ...output }],
            supported_effects: [
              effect('create_part', partKey, {
                certainty: output.certainty,
                ...('refused' in round ? { rejected: true } : {}),
              }),
            ],
          }),
        ],
        [],
        WORKSHOP,
      )
      const paragraphs = within(screen.getByRole('region', { name: 'Round 7' })).getAllByText(
        (_, element) => element?.tagName === 'P' && element.textContent === line,
      )
      expect(paragraphs).toHaveLength(1)
    },
  )

  it('a cancelled request shows it stopping and keeps its warning', () => {
    // A queued request a newer cancellation revoked, which the server reports as stopping.
    setup([pending(7, 'check', { state: 'stopping', cancellation_requested: true })], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Cancelling; nothing more is sent')
    expect(round).toHaveTextContent(UNKNOWN_WARNING)
    expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
    expect(within(round).getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('Stopping')
  })

  it('control: a check settled after its cancellation is offered again, and nothing is cancellable', () => {
    setup(
      [
        pending(7, 'check', {
          dispatch_state: 'finished',
          cancellation_requested: true,
          supported_effects: [
            effect('create_stock', lotD, {
              part_subject_id: lotD,
              label: 'Create stock',
              certainty: 'unknown',
              remote_pks: ['7104'],
              recovery_action: 'verify_effect',
            }),
            effect('link_stock_barcode', linkKey, { dependencies: [lotD] }),
          ],
        }),
      ],
      [],
      WORKSHOP,
    )
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Needs checking')
    expect(round).toHaveTextContent(UNKNOWN_WARNING)
    expect(
      within(round).getByRole('button', { name: /Inspect known original effect/ }),
    ).toBeEnabled()
    expect(within(round).queryByRole('button', { name: 'Request cancellation' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Outcome' })).not.toHaveTextContent(
      /Queued|Stopping|Working in InvenTree/,
    )
  })

  it('control: a round being added says it is adding, ahead of a queued request', () => {
    setup(
      [
        run(6, { state: 'running', dispatch_state: 'running', effect_certainty: 'none' }),
        pending(7, 'check', {}),
      ],
      [],
      WORKSHOP,
    )
    expect(screen.getByRole('region', { name: 'Round 6' })).toHaveTextContent(
      'Round 6 · Adding to InvenTree',
    )
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('Adding now')
    expect(strip).not.toHaveTextContent('Working in InvenTree')
  })

  it('a /4 round on the owned test inventory never says it checks by import reference', () => {
    setup([{ ...lostFourth(7), capability: 'owned-fake-effects/4' }], [], OWNED)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).not.toHaveTextContent('import reference')
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3.',
    )
  })

  it('a round that does not name its plan claims no import reference', () => {
    const { capability: _, ...unnamed } = lostFourth(8)
    setup([unnamed as ManualRunDto], [], OWNED)
    const round = screen.getByRole('region', { name: 'Round 8' })
    expect(round).not.toHaveTextContent('import reference')
  })

  it('behind the whole window, backs the outcome strip and the empty state', () => {
    document.documentElement.dataset.masthead = 'window'
    try {
      setup([])

      const grounded = (element: HTMLElement) =>
        getComputedStyle(element).backgroundColor.includes('masthead-ground')

      expect(grounded(screen.getByRole('region', { name: 'Outcome' }))).toBe(true)
      expect(
        grounded(screen.getByText('Nothing has been added to InvenTree from this batch yet.')),
      ).toBe(true)
    } finally {
      document.documentElement.dataset.masthead = 'bar'
    }
  })

  it('opens on an outcome strip that names the test target', () => {
    setup([confirmed, uncertain])
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('1 stock item added')
    expect(strip).toHaveTextContent('1 uncertain')
    expect(strip).toHaveTextContent('1 refused by InvenTree')
    expect(within(strip).getByText('Test InvenTree')).toBeVisible()

    const tone = (text: string) => within(strip).getByText(text).closest('[data-tone]')

    expect(tone('1 stock item added')).toHaveAttribute('data-tone', 'ok')
    expect(tone('1 uncertain')).toHaveAttribute('data-tone', 'warn')
    expect(tone('1 refused by InvenTree')).toHaveAttribute('data-tone', 'bad')
  })

  it('links confirmed records into InvenTree', () => {
    setup([confirmed])
    expect(screen.getByRole('link', { name: 'Stock item 7101' })).toHaveAttribute(
      'href',
      'https://inventory.example.test/web/stock/item/7101/',
    )
    expect(screen.getByRole('link', { name: 'Part 77' })).toHaveAttribute(
      'href',
      'https://inventory.example.test/web/part/77/',
    )
  })

  it('checks an uncertain stock item by its import reference and never offers to create it again', () => {
    const { command, rerender } = setup([uncertain])
    const round = screen.getByRole('region', { name: 'Round 2' })
    expect(round).toHaveTextContent(
      'Packet B’s result isn’t known yet; it is checked by its import reference. It is never created again.',
    )
    expect(within(round).queryByRole('button', { name: /Packet B/ })).not.toBeInTheDocument()
    expect(command).not.toHaveBeenCalled()

    const resolved = run(2, {
      confirmed_stock_ids: ['7102'],
      operations: [operation(lotB, 'confirmed', '7102')],
    })
    rerender(
      <Added
        batch={batch}
        workspace={workspace([resolved])}
        busy={false}
        command={command}
        targetUrl={null}
      />,
    )
    expect(screen.getByRole('region', { name: 'Round 2' })).toHaveTextContent(
      'Stock item 7102 added',
    )
  })

  it('sends a value InvenTree did not take back to Review', () => {
    setup([uncertain])
    expect(
      screen.getByRole('link', { name: 'See in Review: Create mapped parameter' }),
    ).toHaveAttribute('href', `#${batch.id}/review/records/part/${partSubject}`)
  })

  it('links only a value InvenTree refused to Review, and says it cannot be sent yet', () => {
    setup([uncertain])
    expect(
      screen.getAllByRole('link', { name: /See in Review/ }).map((link) => link.textContent),
    ).toEqual(['See in Review: Create mapped parameter'])
    expect(screen.getByText(/InvenTree refused this value.*cannot be sent yet/)).toBeVisible()
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent(
      '1 refused by InvenTree',
    )
  })

  it('a round held only by a refusal says so, and a refused stock item is not uncertain', () => {
    const held = run(4, {
      state: 'recovery_required',
      effect_certainty: 'unknown',
      operations: [operation(lotC, 'unknown', null)],
      supported_effects: [
        {
          operation_key: lotC,
          part_subject_id: lotC,
          kind: 'create_stock',
          label: 'Create stock',
          dependencies: [],
          inputs: {},
          certainty: 'unknown',
          remote_pks: [],
          verification: null,
          recovery_action: null,
          rejected: true,
        },
      ] as ManualRunDto['supported_effects'],
    })
    setup([held])
    const round = screen.getByRole('region', { name: 'Round 4' })
    expect(round).toHaveTextContent('InvenTree refused a value in this round')
    expect(round).not.toHaveTextContent(UNKNOWN_WARNING)
    expect(round).toHaveTextContent('InvenTree refused this stock item, so it was not created.')
    expect(
      within(round).getByRole('link', { name: 'See in Review: Create stock' }),
    ).toHaveAttribute('href', `#${batch.id}/review/lots/${lotC}`)
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('0 uncertain')
    expect(strip).toHaveTextContent('1 refused by InvenTree')
    expect(screen.getByRole('list', { name: 'Activity' })).toHaveTextContent(
      'Round 4 approved: InvenTree refused a value',
    )
  })

  it('a refused new Part, location or attachment says so and links where it is set', () => {
    const effect = (n: number, kind: string, label: string) => ({
      operation_key: id(n),
      part_subject_id: kind === 'create_location' ? id(40) : partSubject,
      kind,
      label,
      dependencies: [],
      inputs: {},
      certainty: 'unknown',
      remote_pks: [],
      verification: null,
      recovery_action: null,
      rejected: true,
    })

    const held = run(5, {
      state: 'recovery_required',
      effect_certainty: 'unknown',
      part_outputs: [
        {
          operation_key: id(810),
          label: 'Carbon film resistor',
          usable: false,
          certainty: 'unknown',
          remote_pks: [],
          verification: null,
        },
      ] as unknown as ManualRunDto['part_outputs'],
      supported_effects: [
        effect(810, 'create_part', 'Create one shared Part'),
        effect(811, 'create_location', 'Create new stock location'),
        effect(812, 'part_attachment', 'Attach selected file to Part'),
      ] as ManualRunDto['supported_effects'],
    })
    setup([held])
    const round = screen.getByRole('region', { name: 'Round 5' })
    expect(round).toHaveTextContent('InvenTree refused this Part, so it was not created.')
    expect(round).not.toHaveTextContent('isn’t known yet')
    expect(
      within(round).getByRole('link', { name: 'See in Review: Create one shared Part' }),
    ).toHaveAttribute('href', `#${batch.id}/review/records/part/${partSubject}`)
    expect(
      within(round).getByRole('link', { name: 'See in Capture: Create new stock location' }),
    ).toHaveAttribute('href', `#${batch.id}/capture`)
    expect(
      within(round).getByRole('link', { name: 'See in Review: Attach selected file to Part' }),
    ).toHaveAttribute('href', `#${batch.id}/review/records/part/${partSubject}`)
  })

  it('a new Part deleted in InvenTree is not ready, and its unsent stock is not promised', () => {
    const settled = run(6, {
      state: 'settled_incomplete',
      operations: [operation(lotA, 'none', null)],
      part_outputs: [
        {
          operation_key: id(820),
          label: 'Carbon film resistor',
          usable: false,
          deleted: true,
          certainty: 'confirmed',
          remote_pks: ['8101'],
          verification: null,
        },
      ] as ManualRunDto['part_outputs'],
      supported_effects: [
        {
          operation_key: lotA,
          part_subject_id: lotA,
          kind: 'create_stock',
          label: 'Create stock',
          dependencies: [],
          inputs: {},
          certainty: 'none',
          remote_pks: [],
          verification: null,
          recovery_action: null,
          target_deleted: true,
        },
      ] as ManualRunDto['supported_effects'],
    })
    setup([settled])
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).toHaveTextContent('Part 8101 was deleted in InvenTree. It is never created again')
    expect(round).toHaveTextContent('Not added: its Part was deleted in InvenTree.')
    expect(round).not.toHaveTextContent('is ready')
    expect(round).not.toHaveTextContent('isn’t known yet')
    expect(round).not.toHaveTextContent('Not added yet')
    expect(within(round).queryByRole('button', { name: /Resume/ })).not.toBeInTheDocument()
  })

  it('puts rounds needing attention first, filters to them, and keeps batch context aside', async () => {
    const user = userEvent.setup()
    setup([confirmed, uncertain])

    const rounds = () =>
      screen.getAllByRole('heading', { name: /^Round \d/ }).map((heading) => heading.textContent)

    expect(rounds()[0]).toMatch(/^Round 2/)
    await user.click(screen.getByRole('button', { name: 'Needs attention, 1' }))
    expect(rounds()).toEqual([expect.stringMatching(/^Round 2/)])

    const aside = screen.getByRole('complementary', { name: 'Batch outcome' })
    expect(within(aside).getByRole('link', { name: /^Ready to add/ })).toHaveAttribute(
      'href',
      `#${batch.id}/changes/ready`,
    )
    const notIncluded = within(aside).getByRole('region', { name: 'Not included' })
    expect(
      within(notIncluded).getByRole('link', { name: 'Packet D' }).closest('li'),
    ).toHaveTextContent(/^Packet D\s*\S/)
  })

  it('counts a stopped round to resume and an attachment to repair as needing attention', async () => {
    const user = userEvent.setup()
    const stopped = run(3, {
      state: 'settled_incomplete',
      effect_certainty: 'confirmed',
      operations: [{ ...operation(lotA, 'none', null), recovery_allowed: true }],
    })
    const repair = run(4, {
      attachments: [
        {
          certainty: 'confirmed',
          verification: 'missing_or_changed',
          recovery_action: 'repair_attachment',
        },
      ] as never,
    })
    setup([confirmed, stopped, repair])
    await user.click(screen.getByRole('button', { name: 'Needs attention, 2' }))
    expect(
      screen.getAllByRole('heading', { name: /^Round \d/ }).map((heading) => heading.textContent),
    ).toEqual([expect.stringMatching(/^Round 3/), expect.stringMatching(/^Round 4/)])
  })

  it('lists pending changes, lots not included and the activity log', () => {
    const pending = {
      id: id(900),
      effects: [{ lot_id: lotC, lot_label: 'Packet C' }],
    } as unknown as ManualPreviewDto
    setup([confirmed, uncertain], [pending])
    expect(
      screen.getByRole('link', { name: 'Packet C, prepared and not yet approved' }),
    ).toHaveAttribute('href', `#${batch.id}/changes/ready/${id(900)}`)
    const notIncluded = screen.getByRole('region', { name: 'Not included' })
    expect(
      within(notIncluded)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Packet D'])
    expect(within(notIncluded).getByRole('link', { name: 'Packet D' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/lots/${lotD}`,
    )
    const log = screen.getByRole('list', { name: 'Activity' })
    expect(
      within(log)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringMatching(/Round 1 approved: 1 stock item added/),
      expect.stringMatching(/Round 2 approved: needs checking/),
    ])
  })

  it('gives each round in the activity log the time it was approved', () => {
    const at = (iso: string) => eventTimeText(iso, Date.now())

    setup([
      { ...confirmed, approved_at: '2026-11-08T09:42:00.000Z' },
      { ...uncertain, approved_at: '2026-11-08T10:05:00.000Z' },
    ])
    const log = screen.getByRole('list', { name: 'Activity' })
    expect(
      within(log)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('time')?.textContent),
    ).toEqual([at('2026-11-08T09:42:00.000Z'), at('2026-11-08T10:05:00.000Z')])
    expect(log.querySelector('time')).toHaveAttribute('datetime', '2026-11-08T09:42:00.000Z')
    expect(screen.queryByText(/no times are kept/)).toBeNull()
  })

  it('says when nothing has been added yet', () => {
    setup([])
    expect(
      screen.getByText('Nothing has been added to InvenTree from this batch yet.'),
    ).toBeVisible()
  })
})
