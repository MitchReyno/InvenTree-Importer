import { cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { validate } from '@invimport/contracts'
import type {
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualRunDto,
  ManualWorkspaceDto,
  StepRecordDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { render } from '#/test/render'
import type { ApprovalTarget } from '#/header/approval-target'
import { eventTimeText } from '#/components/ui'
import { Added } from './Added'
import {
  BARCODE_KEY,
  BATCH_ID,
  DRAFTS,
  KEYS,
  LOST,
  LOT,
  NOT_MADE,
  PARAMETER_KEY,
  PART_KEY,
  RULED_OUT,
  SENDING,
  catalogueBatch,
  catalogueRun,
  categoryDeleted,
  changedBefore,
  contradictedStock,
  kept,
  lostAnswers,
  madeBefore,
  refusal,
} from './fixtures/catalogue-round'
import {
  BATCH_ID as PART_BATCH,
  KEYS as PART_KEYS,
  LOT as PART_LOT,
  DIFFERS,
  MADE,
  PART,
  partBatch,
  partRun,
  type Results,
} from './fixtures/existing-part-round'

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const [lotA, lotB, lotC, lotD] = [101, 102, 103, 104].map(id)
const partSubject = id(10)
const batch = {
  id: id(1),
  archived: false,
  parts: [],
  observations: [],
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
  part_label: 'Resistor',
  location_label: 'Drawer 1',
  quantity: '10',
  certainty,
  remote_pk: pk,
})

function run(n: number, value: Partial<ManualRunDto>): ManualRunDto {
  return {
    run_id: id(500 + n),
    approval_id: id(600 + n),
    preparation_id: id(700 + n),
    batch_id: batch.id,
    revision: '3',
    round_number: String(n),
    approved_at: '2026-11-08T09:30:00.000Z',
    capability: 'owned-fake-effects/5',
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
      part_subject_id: partSubject,
      spec_sha256: 'a'.repeat(64),
      label: 'Carbon film resistor',
      usable: true,
      certainty: 'confirmed',
      remote_pks: ['77'],
      verification: null,
    },
  ] as ManualRunDto['part_outputs'],
})
const uncertain = run(2, {
  capability: 'owned-fake-effects/5',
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
      certainty: 'none',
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

const OWNED: ApprovalTarget = {
  writes: 'owned_test',
  label: null,
  writer: null,
  stockDetails: false,
  purchaseOrders: false,
}
const WORKSHOP: ApprovalTarget = {
  writes: 'designated_server',
  label: 'Workshop InvenTree',
  writer: 'intake-writer',
  stockDetails: false,
  purchaseOrders: false,
}

function setup(
  runs: ManualRunDto[],
  preparations: ManualPreviewDto[] = [],
  writesTo: ApprovalTarget = OWNED,
  shown = batch,
) {
  const command = vi.fn()
  const view = render(
    <Added
      batch={shown}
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

  const files = (reason: 'refused' | 'not_sent', extra: object) =>
    ({
      state: 'ended',
      ended: 'failed',
      total: 2,
      attached: 1,
      unattached: [{ model: 'stockitem', pk: '7101', reason }],
      can_attach: true,
      can_stop: false,
      ...extra,
    }) as ManualRunDto['record_files']

  it.each([
    ['refused', files('refused', {})],
    ['stopped', files('not_sent', { ended: 'stopped' })],
    [
      'being sent',
      files('not_sent', { state: 'sending', ended: null, can_attach: false, can_stop: true }),
    ],
    [
      'held by the runner’s check',
      files('not_sent', {
        state: 'queued',
        ended: null,
        waiting_on: 'writer_identity_changed',
        can_attach: false,
        can_stop: true,
      }),
    ],
  ])('files %s change nothing the page says of their round', (_state, record_files) => {
    // Two rounds, so the filter shows how many need somebody.
    const second = run(2, { confirmed_stock_ids: ['7102'] })

    const says = () => ({
      strip: screen.getByRole('region', { name: 'Outcome' }).textContent,
      heading: screen.getByRole('heading', { name: /^Round 1/ }).textContent,
      filter: screen.getByRole('group', { name: 'Filter rounds' }).textContent,
      activity: screen.getByRole('list', { name: 'Activity' }).textContent,
    })

    setup([confirmed, second])
    const without = says()
    expect(without.heading).toBe('Round 1 · Added')
    cleanup()

    setup([{ ...confirmed, record_files }, second])

    expect(says()).toEqual(without)
    expect(screen.getByText(/provenance files/)).toBeVisible()
  })

  it('each round tells of its own files, in an archived batch too', () => {
    const second = run(2, { record_files: files('not_sent', { ended: 'stopped' }) })
    const rounds = [{ ...confirmed, record_files: files('refused', {}) }, second, run(3, {})]
    render(
      <Added
        batch={{ ...batch, archived: true }}
        workspace={workspace(rounds)}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
      />,
    )

    const round = (n: number) => screen.getByRole('region', { name: `Round ${n}` })

    expect(round(1)).toHaveTextContent('1 of 2 provenance files attached.')
    expect(within(round(1)).getByRole('button', { name: /^Try again/ })).toBeEnabled()
    expect(round(2)).toHaveTextContent('1 of 2 provenance files attached. Sending was stopped.')
    // Its plan has none, as before `/5`.
    expect(round(3)).not.toHaveTextContent(/provenance/)
  })

  // A stock line whose create reply was lost, as the run reports it (`review/runs.service.ts`).
  const lostStock = (n: number) =>
    run(n, {
      capability: 'inventree-effects/2',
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
    setup([lostStock(6)], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to Workshop InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3. This round never creates it again.',
    )
    expect(round).toHaveTextContent(
      'Packet D’s result isn’t known yet. This round never creates it again.',
    )
    expect(round).toHaveTextContent(
      'InvenTree may have made a change this round hasn’t confirmed, or the original physical owner may still be active. This round creates nothing again.',
    )
    expect(within(round).queryByRole('button', { name: /create|retry|again/i })).toBeNull()
  })

  it.each([
    [
      'restarted read-only',
      {
        writes: 'none',
        label: null,
        writer: null,
        stockDetails: false,
        purchaseOrders: false,
      } as ApprovalTarget,
    ],
    ['before the connection is read', undefined],
  ])('a round keeps its own wording %s', (_, writesTo) => {
    render(
      <Added
        batch={batch}
        workspace={workspace([lostStock(6)])}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
        writesTo={writesTo}
      />,
    )
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3. This round never creates it again.',
    )
  })

  type Certainty = SupportedEffectResultDto['certainty']
  /** One effect's journal state: its certainty, the record attributed to it and its latest inspection. */
  interface EffectFacts {
    certainty: Certainty
    pk?: string
    verification?: SupportedEffectResultDto['verification']
    /** InvenTree refused it (400), so it made nothing; a link still names its item. */
    rejected?: true
    /** InvenTree said the Part is deleted. */
    deleted?: true
  }
  interface RoundFacts {
    /** A new Part's create; absent when the plan reuses Part 77. */
    part?: EffectFacts
    stock: EffectFacts
    link: EffectFacts
    dispatch: 'not_requested' | 'queued' | 'running' | 'finished'
    cancelled?: boolean
    waiting?: ManualRunDto['dispatch_waiting']
  }
  interface Step extends EffectFacts {
    kind: 'create_part' | 'create_stock' | 'link_stock_barcode'
    key: string
    /** What the journal must confirm before sending it; not the DTO's `dependencies`. */
    after: string | null
  }
  const partKey = id(810)
  const linkKey = id(811)
  /**
   * Each effect as the run projects it (`review/runs.service.ts` `supportedEffects`). The Part and
   * the link come from the plan's effects, labelled by `review/effects-preview.ts`, with the
   * inputs and dependencies `partEffects` (`effects-plan.ts`) and `stockSteps`
   * (`stock-steps.ts`) give them. The stock create is a plan operation, not a plan
   * effect, so it takes its lot's label and has no dependencies or inputs.
   */
  const PROJECTED: Record<
    Step['kind'],
    Pick<SupportedEffectResultDto, 'part_subject_id' | 'label' | 'dependencies' | 'inputs'>
  > = {
    create_part: {
      part_subject_id: partSubject,
      label: 'Create one shared Part',
      dependencies: [],
      inputs: { name: 'RES-0144 10k resistor', category: '12', tags: '[]' },
    },
    create_stock: { part_subject_id: lotD, label: 'Packet D', dependencies: [], inputs: {} },
    link_stock_barcode: {
      part_subject_id: lotD,
      label: 'Link the stock item to its intake barcode',
      dependencies: [lotD],
      inputs: { barcode: `bi1:${id(900)}:${id(901)}` },
    },
  }
  const NONE: EffectFacts = { certainty: 'none' }

  /**
   * A round on a designated server, derived from its effects' journal states as the server
   * derives it, so no test can set a field the server would not:
   * - the journal holds one unknown effect at most and sends nothing after it
   *   (`execution/effects/link-recovery.ts`); a stock create is sent only on a confirmed Part
   *   (`effects-body.service.ts` `stockCreateBody`) and a link only on a confirmed line
   *   (`state-rules.ts` `dependencyMet`);
   * - the journal's state, stock operation and stock ids come from the effects
   *   (`execution/authority.service.ts` `snapshot`), and the reported state from the journal and
   *   the dispatch (`review/run-state.ts` `reportedRunState`, `dispatchWaiting`);
   * - the Part output, each effect's PKs and verification, a link's item and `effect_certainty`
   *   come from the same journal (`review/runs.service.ts`, `recordUsable` in `state-rules.ts`);
   * - no effect offers a recovery while the dispatch is active, and an unknown link with no
   *   read-back is verified, one whose read-back found no owner resent
   *   (`review/supported-effect-result.ts`, `linkRecovery`);
   * - a stock create never sent on a Part proven deleted is marked `target_deleted` and offers
   *   nothing (`state-rules.ts` `withDeletedTargets`), and one whose Part InvenTree refused is
   *   marked `not_sent_because` (`withDependants`);
   * - an unknown create with no record takes the operator's answers once the dispatch is over
   *   (`effects/create-answers.ts` `recordLost`);
   * - the result passes the `ManualRun` contract, as `runs.service.ts` validates it.
   */
  function designatedRound(n: number, facts: RoundFacts): ManualRunDto {
    const effects: Step[] = [
      ...(facts.part
        ? [{ kind: 'create_part' as const, key: partKey, after: null, ...facts.part }]
        : []),
      { kind: 'create_stock', key: lotD, after: facts.part ? partKey : null, ...facts.stock },
      { kind: 'link_stock_barcode', key: linkKey, after: lotD, ...facts.link },
    ]
    const byKey = new Map<string, EffectFacts>(effects.map((value) => [value.key, value]))
    const unknown = effects.findIndex((value) => value.certainty === 'unknown')
    for (const [index, value] of effects.entries()) {
      const dependency = value.after ? byKey.get(value.after)! : null
      if (unknown >= 0 && index > unknown && value.certainty !== 'none') {
        throw new Error('the journal holds one unknown effect and sends nothing after it')
      }
      if (value.certainty !== 'none' && dependency && dependency.certainty !== 'confirmed') {
        throw new Error(`${value.kind} was sent before what it depends on was confirmed`)
      }
      if (value.deleted && value.kind !== 'create_part') {
        throw new Error('only a Part is proven deleted here')
      }
      const isLink = value.kind === 'link_stock_barcode'
      if (value.rejected && (value.certainty !== 'none' || isLink !== Boolean(value.pk))) {
        throw new Error('a refused create names no record, and a refused link its item')
      }
      if ((value.verification || value.deleted) && !value.pk) {
        throw new Error('an inspection or a deletion needs the record attributed to the effect')
      }
    }
    const cancelled = facts.cancelled ?? false
    const sent = effects.some((value) => value.certainty !== 'none' || value.rejected)
    const journal =
      unknown >= 0
        ? 'recovery_required'
        : effects.every((value) => value.certainty === 'confirmed')
          ? 'settled_complete'
          : sent || cancelled
            ? 'settled_incomplete'
            : 'queued'
    const revoked = cancelled && facts.dispatch === 'queued'
    const state: ManualRunDto['state'] =
      journal === 'settled_complete'
        ? journal
        : revoked
          ? 'stopping'
          : facts.dispatch === 'running'
            ? cancelled
              ? 'stopping'
              : 'running'
            : journal === 'recovery_required'
              ? journal
              : facts.dispatch === 'queued'
                ? 'queued'
                : journal
    const active = facts.dispatch === 'queued' || facts.dispatch === 'running'

    // A stock create never sent whose Part is proven deleted (`withDeletedTargets`); a link is left out.
    const targetDeleted = (value: Step) =>
      value.kind === 'create_stock' && value.certainty === 'none' && Boolean(facts.part?.deleted)

    // What a refused create was needed for never is sent (`withDependants`).
    const neverMade = (value: Step): boolean => {
      const needed = effects.find((effect) => effect.key === value.after)
      return needed !== undefined && (needed.rejected === true || neverMade(needed))
    }

    const stockPk = facts.stock.pk ?? null
    const stockConfirmed = facts.stock.certainty === 'confirmed' && stockPk !== null

    const recovery = (value: Step): SupportedEffectResultDto['recovery_action'] => {
      if (active || targetDeleted(value) || value.rejected || neverMade(value)) {
        return null
      }
      if (value.kind === 'link_stock_barcode' && value.certainty === 'unknown' && value.pk) {
        return value.verification === 'missing_or_changed' ? 'resend_link' : 'verify_effect'
      }
      if (value.certainty !== 'none' && value.pk) {
        return 'verify_effect'
      }
      // Only a link waits on its line to be offered a resume (`withUnconfirmedDependencies`); a
      // stock create, a plan operation, has no such gate (`resumable`).
      const dependencyMet = value.kind !== 'link_stock_barcode' || stockConfirmed
      return value.certainty === 'none' && dependencyMet && journal !== 'recovery_required'
        ? 'resume_effect'
        : null
    }

    const part = facts.part
    const round = run(n, {
      capability: 'inventree-effects/2',
      approved_at: '2026-12-21T09:00:00.000Z',
      part_attachments: [],
      state,
      effect_certainty: facts.stock.certainty,
      confirmed_stock_ids: stockConfirmed ? [stockPk] : [],
      attributed_stock_ids: stockPk ? [stockPk] : [],
      cancellation_requested: cancelled,
      dispatch_state: facts.dispatch,
      ...(facts.waiting && !revoked && facts.dispatch === 'queued'
        ? { dispatch_waiting: facts.waiting }
        : {}),
      operations: [
        {
          ...operation(lotD, facts.stock.certainty, stockPk),
          part_label: 'RES-0144 10k resistor',
          location_label: 'Drawer 3',
        },
      ],
      part_outputs: [
        {
          label: 'RES-0144 10k resistor',
          operation_key: partKey,
          part_subject_id: partSubject,
          spec_sha256: 'a'.repeat(64),
          certainty: part ? part.certainty : 'confirmed',
          remote_pks: part ? (part.pk ? [part.pk] : []) : ['77'],
          usable: part
            ? part.certainty === 'confirmed' &&
              part.pk !== undefined &&
              part.verification !== 'missing_or_changed' &&
              part.verification !== 'unavailable' &&
              !part.deleted
            : true,
          ...(part?.deleted ? { deleted: true as const } : {}),
          verification: part?.verification ?? null,
        },
      ],
      supported_effects: effects.map((value): SupportedEffectResultDto => ({
        operation_key: value.key,
        kind: value.kind,
        ...PROJECTED[value.kind],
        certainty: value.certainty,
        remote_pks: value.pk ? [value.pk] : [],
        verification: value.verification ?? null,
        recovery_action: recovery(value),
        ...(value.rejected ? { rejected: true as const } : {}),
        ...(value.kind === 'link_stock_barcode' && stockConfirmed ? { stock_item: stockPk } : {}),
        ...(targetDeleted(value) ? { target_deleted: true as const } : {}),
        ...(neverMade(value) ? { not_sent_because: 'not_made' as const } : {}),
        ...(value.rejected || targetDeleted(value) || neverMade(value)
          ? { wanted_by: [lotD] }
          : {}),
        // InvenTree deletes an item with its Part (`goesOn`, `step-record.service.ts`).
        ...(value.kind === 'link_stock_barcode' && value.rejected && stockConfirmed
          ? {
              goes_on: {
                model: 'stockitem',
                pk: stockPk,
                ...(part?.deleted ? { deleted: true as const } : {}),
              },
            }
          : {}),
        ...(!active && value.certainty === 'unknown' && !value.pk
          ? { effect_answers: lostAnswers() }
          : {}),
      })),
    })
    validate('ManualRun', round)
    return round
  }

  /** A stock create whose reply was lost after InvenTree named the item; its link is not sent. */
  const CHECK = { stock: { certainty: 'unknown', pk: '7104' }, link: NONE } as const
  /** A confirmed stock create whose barcode link is unknown. */
  const RESEND = {
    stock: { certainty: 'confirmed', pk: '7104' },
    link: { certainty: 'unknown', pk: '7104' },
  } as const
  /** A new Part's create, sent with its reply outstanding; nothing after it is sent. */
  const PART_CREATE = { part: { certainty: 'unknown' }, stock: NONE, link: NONE } as const
  const UNSENT = { stock: NONE, link: NONE } as const

  it('a waiting round says why the runner has not started it, and that nothing is sent', () => {
    setup(
      [
        designatedRound(7, { ...UNSENT, dispatch: 'queued', waiting: 'writer_identity_changed' }),
        designatedRound(8, {
          ...UNSENT,
          dispatch: 'queued',
          waiting: 'writer_identity_unreadable',
        }),
      ],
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
    expect(strip).not.toHaveTextContent('Working in InvenTree')
  })

  it('a round held by the server’s version names that check, in the round and in the strip', () => {
    setup(
      [
        designatedRound(7, {
          ...UNSENT,
          dispatch: 'queued',
          waiting: 'server_version_unsupported',
        }),
      ],
      [],
      WORKSHOP,
    )
    expect(screen.getByRole('region', { name: 'Round 7' })).toHaveTextContent(
      'Round 7 · Queued, waiting for the server version check',
    )
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent(
      'Waiting for the server version check',
    )
  })

  it('a waiting round cancelled before the runner settles it shows it stopping, not waiting', () => {
    setup(
      [
        designatedRound(7, {
          ...UNSENT,
          dispatch: 'queued',
          waiting: 'writer_identity_changed',
          cancelled: true,
        }),
      ],
      [],
      WORKSHOP,
    )
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Cancelling; nothing more is sent')
    expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
    expect(round).not.toHaveTextContent('waiting to be queued')
    expect(round).not.toHaveTextContent('nothing is sent')
    expect(round).toHaveTextContent('Cancellation was requested.')
    expect(screen.getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('Stopping')
    expect(strip).not.toHaveTextContent('Working in InvenTree')
  })

  it('control: a queued round the runner has not refused gives no reason', () => {
    setup([designatedRound(9, { ...UNSENT, dispatch: 'queued' })], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 9' })
    expect(round).toHaveTextContent('Round 9 · Queued for the supervised runner')
    expect(round).toHaveTextContent('Waiting for the supervised runner.')
    expect(round).not.toHaveTextContent('nothing is sent')
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('Queued')
  })

  // One row per refusal in `designatedRound`, so each rule is shown to hold.
  it.each([
    [
      'a second unknown effect',
      { ...RESEND, stock: { certainty: 'unknown', pk: '7104' }, dispatch: 'finished' },
      'one unknown',
    ],
    [
      'an effect sent before what it depends on is confirmed',
      {
        part: NONE,
        stock: { certainty: 'confirmed', pk: '7104' },
        link: NONE,
        dispatch: 'finished',
      },
      'depends on',
    ],
    [
      'a deletion of anything but the Part',
      {
        stock: { certainty: 'confirmed', pk: '7104', deleted: true },
        link: NONE,
        dispatch: 'finished',
      },
      'only a Part',
    ],
    [
      'a refused create that is confirmed',
      {
        part: { certainty: 'confirmed', pk: '77', rejected: true },
        ...UNSENT,
        dispatch: 'finished',
      },
      'refused create',
    ],
    [
      'a refused create with a record',
      { part: { certainty: 'unknown', pk: '77', rejected: true }, ...UNSENT, dispatch: 'finished' },
      'refused create',
    ],
    [
      'an inspection with no record',
      { part: { certainty: 'unknown', verification: 'matches' }, ...UNSENT, dispatch: 'finished' },
      'record attributed',
    ],
    [
      'a deletion with no record',
      { part: { certainty: 'confirmed', deleted: true }, ...UNSENT, dispatch: 'finished' },
      'record attributed',
    ],
  ] satisfies [string, RoundFacts, string][])(
    'the round builder refuses %s',
    (_, facts, reason) => {
      expect(() => designatedRound(7, facts)).toThrow(reason)
    },
  )

  const UNKNOWN_WARNING = 'InvenTree may have made a change this round hasn’t confirmed'
  /** Wording that would claim the request only reads. */
  const CHECK_WORDING = /Check queued|Checking/

  it.each([
    ['a queued check', designatedRound(7, { ...CHECK, dispatch: 'queued' })],
    [
      'a check waiting for the writer',
      designatedRound(7, { ...CHECK, dispatch: 'queued', waiting: 'writer_identity_changed' }),
    ],
    ['a queued resend', designatedRound(7, { ...RESEND, dispatch: 'queued' })],
    ['a running check', designatedRound(7, { ...CHECK, dispatch: 'running' })],
    [
      'an apply with a reply outstanding',
      designatedRound(7, { ...PART_CREATE, dispatch: 'running' }),
    ],
    ['a cancelled request', designatedRound(7, { ...CHECK, dispatch: 'queued', cancelled: true })],
  ])('the whole page never says more than is known about %s', (_, snapshot) => {
    const { container } = setup([snapshot], [], WORKSHOP)
    expect(screen.getByRole('region', { name: 'Outcome' })).toBeVisible()
    // Saying a result needs checking or may be being checked, or naming the writer check, is true;
    // a check under way isn't.
    const text = (container.textContent ?? '').replace(
      /needs checking|writer check|now, or it is being checked/gi,
      '',
    )
    expect(text).not.toMatch(/being checked|Checking|Check queued/i)
    // A Part create or a barcode link is unknown as often as a stock create.
    expect(text).not.toMatch('Stock may have been created')
    // No line below explains how each result is checked, so the warning doesn't promise one.
    expect(text).not.toMatch('says how its result is checked')
  })

  it('a request waiting for the writer says so, keeps its warning and can be cancelled', async () => {
    const waiting = designatedRound(7, {
      ...CHECK,
      dispatch: 'queued',
      waiting: 'writer_identity_changed',
    })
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
    ['a check', CHECK],
    ['a barcode resend', RESEND],
  ] as const)('%s queued for the runner is a queued request and can be cancelled', (_, request) => {
    setup([designatedRound(7, { ...request, dispatch: 'queued' })], [], WORKSHOP)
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
    ['a running check', CHECK],
    ['an apply with a create reply outstanding', PART_CREATE],
  ] as const)(
    '%s is work in InvenTree, which needs nobody yet and offers no cancellation',
    (_, request) => {
      setup([designatedRound(7, { ...request, dispatch: 'running' })], [], WORKSHOP)
      const round = screen.getByRole('region', { name: 'Round 7' })
      expect(round).toHaveTextContent('Round 7 · Working in InvenTree')
      expect(round).not.toHaveTextContent(UNKNOWN_WARNING)
      expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
      expect(round).not.toHaveTextContent(CHECK_WORDING)
      // While a result is outstanding, a cancellation is not known to stop what runs.
      expect(within(round).queryByRole('button', { name: 'Request cancellation' })).toBeNull()
      const strip = screen.getByRole('region', { name: 'Outcome' })
      expect(strip).toHaveTextContent('0 uncertain')
      expect(strip).toHaveTextContent('Working in InvenTree')
    },
  )

  it('an apply with a Part create outstanding says the Part’s result isn’t known yet', () => {
    setup([designatedRound(7, { ...PART_CREATE, dispatch: 'running' })], [], WORKSHOP)
    expect(screen.getByRole('region', { name: 'Round 7' })).toHaveTextContent(
      'Its result isn’t known yet; this round never creates it again.',
    )
  })

  it('a Part the runner has not sent yet says it is not created yet', () => {
    // An apply under way before its Part create is sent: nothing is unknown.
    setup([designatedRound(7, { part: NONE, ...UNSENT, dispatch: 'running' })], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Working in InvenTree')
    expect(round).toHaveTextContent('Not created yet')
    expect(round).not.toHaveTextContent('isn’t known yet')
    expect(round).not.toHaveTextContent(UNKNOWN_WARNING)
  })

  // Every Part output a round can report, each with its own line.
  const LOST = 'Its result isn’t known yet; this round never creates it again.'
  it.each([
    [
      'unsent, before the round is queued',
      { part: NONE, ...UNSENT, dispatch: 'not_requested' },
      'Will be created once this round is queued',
    ],
    [
      'unsent, once the round has started',
      { part: NONE, ...UNSENT, dispatch: 'running' },
      'Not created yet',
    ],
    ['unknown, never inspected', { ...PART_CREATE, dispatch: 'finished' }, LOST],
    [
      'unknown, inspected missing or changed',
      {
        part: { certainty: 'unknown', pk: '77', verification: 'missing_or_changed' },
        ...UNSENT,
        dispatch: 'finished',
      },
      LOST,
    ],
    [
      'unknown, inspection unreadable',
      {
        part: { certainty: 'unknown', pk: '77', verification: 'unavailable' },
        ...UNSENT,
        dispatch: 'finished',
      },
      LOST,
    ],
    [
      'confirmed, never inspected',
      { part: { certainty: 'confirmed', pk: '77' }, ...UNSENT, dispatch: 'finished' },
      'Part 77 is ready',
    ],
    [
      'confirmed, inspected and matching',
      {
        part: { certainty: 'confirmed', pk: '77', verification: 'matches' },
        ...UNSENT,
        dispatch: 'finished',
      },
      'Part 77 is ready',
    ],
    [
      'confirmed, inspected missing or changed',
      {
        part: { certainty: 'confirmed', pk: '77', verification: 'missing_or_changed' },
        ...UNSENT,
        dispatch: 'finished',
      },
      'Part 77 was created, but its latest inspection found it missing or changed. It isn’t created again.',
    ],
    [
      'confirmed, inspection unreadable',
      {
        part: { certainty: 'confirmed', pk: '77', verification: 'unavailable' },
        ...UNSENT,
        dispatch: 'finished',
      },
      'Part 77 was created, but its latest inspection couldn’t read it. It isn’t created again.',
    ],
    [
      'deleted in InvenTree',
      {
        part: { certainty: 'confirmed', pk: '77', deleted: true },
        ...UNSENT,
        dispatch: 'finished',
      },
      'Part 77 was deleted in InvenTree. It isn’t created again.',
    ],
    [
      'refused by InvenTree',
      { part: { certainty: 'none', rejected: true }, ...UNSENT, dispatch: 'finished' },
      'InvenTree refused this Part, so it was not created.',
    ],
  ] satisfies [string, RoundFacts, string][])(
    'a Part output %s says exactly what is known',
    (_, facts, line) => {
      setup([designatedRound(7, facts)], [], WORKSHOP)
      const paragraphs = within(screen.getByRole('region', { name: 'Round 7' })).getAllByText(
        (_, element) => element?.tagName === 'P' && element.textContent === line,
      )
      expect(paragraphs).toHaveLength(1)
    },
  )

  it('a Part deleted before its stock is created offers no resume for that stock', () => {
    setup(
      [
        designatedRound(7, {
          part: { certainty: 'confirmed', pk: '77', deleted: true },
          ...UNSENT,
          dispatch: 'finished',
        }),
      ],
      [],
      WORKSHOP,
    )
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent(
      'Not added: its Part, or a location it needs, was deleted in InvenTree.',
    )
    expect(within(round).queryByRole('button', { name: /resume/i })).toBeNull()
  })

  it('a cancelled request shows it stopping and keeps its warning', () => {
    // A queued request a newer cancellation revoked, which the server reports as stopping.
    setup([designatedRound(7, { ...CHECK, dispatch: 'queued', cancelled: true })], [], WORKSHOP)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent('Round 7 · Cancelling; nothing more is sent')
    expect(round).toHaveTextContent(UNKNOWN_WARNING)
    expect(round).not.toHaveTextContent('Waiting for the supervised runner.')
    expect(within(round).getByRole('button', { name: 'Request cancellation' })).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('Stopping')
  })

  it('control: a check settled after its cancellation is offered again, and nothing is cancellable', () => {
    setup([designatedRound(7, { ...CHECK, dispatch: 'finished', cancelled: true })], [], WORKSHOP)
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

  it('control: a running round is told ahead of a queued request', () => {
    setup(
      [
        designatedRound(6, { ...UNSENT, dispatch: 'running' }),
        designatedRound(7, { ...CHECK, dispatch: 'queued' }),
      ],
      [],
      WORKSHOP,
    )
    expect(screen.getByRole('region', { name: 'Round 6' })).toHaveTextContent(
      'Round 6 · Working in InvenTree',
    )
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('Working in InvenTree')
    expect(strip).not.toHaveTextContent('Queued')
  })

  it('a round on the owned test inventory says where to look', () => {
    setup([{ ...lostStock(7), capability: 'owned-fake-effects/5' }], [], OWNED)
    const round = screen.getByRole('region', { name: 'Round 7' })
    expect(round).toHaveTextContent(
      'It isn’t known whether Packet C was added to InvenTree. Look there for a stock item of RES-0144 10k resistor in Drawer 3.',
    )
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

  it('says an uncertain stock item isn’t known and never offers to create it again', () => {
    const { command, rerender } = setup([uncertain])
    const round = screen.getByRole('region', { name: 'Round 2' })
    expect(round).toHaveTextContent(
      'Packet B’s result isn’t known yet. This round never creates it again.',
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

  it('sends a value InvenTree did not take back to its record', () => {
    setup([uncertain])
    expect(
      screen.getByRole('link', { name: 'See in Records: Create mapped parameter' }),
    ).toHaveAttribute('href', `#${batch.id}/review/records/part/${partSubject}`)
  })

  it('links only a value InvenTree refused, and promises nothing while unsettled', () => {
    setup([uncertain])
    expect(screen.getAllByRole('link', { name: /See in/ }).map((link) => link.textContent)).toEqual(
      ['See in Records: Create mapped parameter'],
    )
    expect(
      screen.getByText(
        'InvenTree refused this value, so nothing was created. This round doesn’t send it again.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent(
      '1 refused by InvenTree',
    )
  })

  it('a round whose only failure is a refusal has stopped, and counts nothing as uncertain', () => {
    const refusedLine = { certainty: 'none', rejected: true } as const
    setup([designatedRound(4, { stock: refusedLine, link: NONE, dispatch: 'finished' })])
    const round = screen.getByRole('region', { name: 'Round 4' })
    expect(round).toHaveTextContent('Round 4 · Some changes weren’t made')
    expect(round).not.toHaveTextContent(/isn’t known|hasn’t confirmed|stays open/)
    expect(round).toHaveTextContent(
      'InvenTree refused this stock item without naming a field, so it was not created.',
    )
    expect(round).toHaveTextContent(
      'Not sent, and never will be: a record it needs was never made.',
    )
    expect(within(round).getByRole('link', { name: 'See in Records: Packet D' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/records/stock_item/${lotD}`,
    )
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('0 uncertain')
    expect(strip).toHaveTextContent('1 refused by InvenTree')
    expect(screen.getByRole('list', { name: 'Activity' })).toHaveTextContent(
      'Round 4 approved: some changes weren’t made, 0 stock items added',
    )
  })

  it('a refused stock line gives one way on, in its step and in its line, and links its later round', () => {
    const refused = designatedRound(4, {
      stock: { certainty: 'none', rejected: true },
      link: NONE,
      dispatch: 'finished',
    })

    // The facts `preparedAgain` gives each step of a line never made (`round-outcomes.service.ts`).
    const after = (later: Partial<SupportedEffectResultDto>): ManualRunDto => ({
      ...refused,
      supported_effects: refused.supported_effects!.map((effect) => ({
        ...effect,
        ...(effect.rejected ? { refused_fields: ['purchase_price_currency'] } : {}),
        ...later,
      })),
    })

    const line = () => screen.getByText(/refused this stock item’s currency, so it was not created/)

    setup([after({ may_prepare_again: true })])
    expect(line()).toHaveTextContent(/created\. Correct it in Records, then prepare again\.$/)
    const round = screen.getByRole('region', { name: 'Round 4' })
    expect(within(round).getByRole('link', { name: 'See in Records: Packet D' })).toBeVisible()
    expect(round).toHaveTextContent(
      'Not sent by this round: a record it needs was never made. Preparing again sends this too',
    )
    expect(round).not.toHaveTextContent(/sent again|never will be/)
    cleanup()

    const later = { round_number: '5', run_id: id(505) }
    setup([after({ may_prepare_again: true, prepared_again: later })])
    expect(line()).toHaveTextContent(/created\. Prepared again in round 5\.$/)
    expect(within(line()).getByRole('link', { name: 'round 5' })).toHaveAttribute(
      'href',
      `#${batch.id}/changes/added/${id(505)}`,
    )
    const same = screen.getByRole('region', { name: 'Round 4' })
    expect(same).not.toHaveTextContent(/sent again|never will be|Correct it|prepare again/)
    expect(within(same).queryByRole('link', { name: /See in/ })).toBeNull()
  })

  it('a round whose unmade steps a later one took is counted nowhere, and still says what it did', () => {
    const refused = designatedRound(4, {
      stock: { certainty: 'none', rejected: true },
      link: NONE,
      dispatch: 'finished',
    })
    const next = designatedRound(5, {
      stock: { certainty: 'confirmed', pk: '7104' },
      link: { certainty: 'confirmed', pk: '7104' },
      dispatch: 'finished',
    })
    const later = { round_number: '5', run_id: next.run_id }
    const taken = {
      ...refused,
      supported_effects: refused.supported_effects!.map((effect) => ({
        ...effect,
        prepared_again: later,
      })),
    }

    const pills = () => screen.getByRole('region', { name: 'Outcome' }).textContent

    setup([taken, next])
    expect(pills()).toContain('0 not made')
    expect(pills()).toContain('0 refused by InvenTree')
    expect(screen.getByRole('button', { name: 'Needs attention, 0' })).toBeVisible()
    const round = screen.getByRole('region', { name: 'Round 4' })
    expect(within(round).getByRole('heading', { name: /weren’t made/ })).toBeVisible()
    expect(within(round).getAllByText(/Prepared again in/).length).toBeGreaterThan(0)
    cleanup()

    const [stock, link] = taken.supported_effects
    const { prepared_again: _, ...left } = link!
    setup([{ ...taken, supported_effects: [stock!, left] }, next])
    expect(pills()).toContain('1 not made')
    expect(pills()).toContain('0 refused by InvenTree')
    expect(screen.getByRole('button', { name: 'Needs attention, 1' })).toBeVisible()
  })

  /** A round whose one lot InvenTree refused, with what the server marks its two steps with. */
  function refusedRound(n: number, marks: Partial<SupportedEffectResultDto>) {
    const refused = designatedRound(n, {
      stock: { certainty: 'none', rejected: true },
      link: NONE,
      dispatch: 'finished',
    })
    const steps = refused.supported_effects!.map((effect) => ({ ...effect, ...marks }))
    return { ...refused, supported_effects: steps }
  }

  it('a refused lot left out since is still counted as refused, though its round needs nobody', () => {
    const settled = refusedRound(2, { may_prepare_again: true, needs_nobody: true })
    const excluded = { reason: 'Damaged', at: '2026-12-27T00:00:00Z' }
    const lots = batch.lots.map((lot) => (lot.id === lotD ? { ...lot, excluded } : lot))
    const read = workspace([confirmed, settled])
    const issue = {
      code: 'lot_excluded',
      message: 'Excluded: Damaged. Include it again to add it.',
      lot_id: lotD,
      run_id: null,
    }
    render(
      <Added
        batch={{ ...batch, lots }}
        workspace={{
          ...read,
          lots: [...read.lots, { lot_id: lotD, reviewed: false, issues: [issue] }],
        }}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
      />,
    )

    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('1 refused by InvenTree')
    expect(strip).toHaveTextContent('2 not made')
    expect(screen.getByRole('button', { name: 'Needs attention, 0' })).toBeVisible()
    const round = screen.getByRole('region', { name: 'Round 2' })
    expect(within(round).getByRole('heading', { name: /weren’t made/ })).toBeVisible()
  })

  it.each([
    ['a round', confirmed.run_id],
    ['a round that is unavailable', id(599)],
  ])('a page open on %s links to every round instead of filtering it', async (_case, opened) => {
    const user = userEvent.setup()

    const read = workspace([confirmed, refusedRound(2, { may_prepare_again: true })])
    const free = { lot_id: lotD, reviewed: true, issues: [] }

    const page = (focusedRunId?: string) => (
      <Added
        batch={{ ...batch, lots: batch.lots.filter(({ id: lot }) => [lotA, lotD].includes(lot)) }}
        workspace={{ ...read, lots: [read.lots[0]!, free] }}
        focusedRunId={focusedRunId}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
      />
    )

    const { rerender } = render(page())
    await user.click(screen.getByRole('button', { name: 'Needs attention, 1' }))
    expect(screen.queryByRole('region', { name: 'Round 1' })).toBeNull()

    rerender(page(opened))

    const own = opened === confirmed.run_id ? 1 : 0
    expect(screen.queryAllByRole('region', { name: 'Round 1' })).toHaveLength(own)
    expect(screen.queryAllByText(/· 1 needs attention/)).toHaveLength(own)
    expect(screen.queryByRole('group', { name: 'Filter rounds' })).toBeNull()
    const every = screen.getByRole('link', { name: 'Show every round' })
    expect(every).toHaveAttribute('href', `#${batch.id}/changes/added`)

    await user.click(every)
    rerender(page())
    expect(screen.getByRole('region', { name: 'Round 1' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'Round 2' })).toBeVisible()
  })

  it('a refused barcode link leads to its item in InvenTree, which is still added', () => {
    const stock = { certainty: 'confirmed', pk: '7104' } as const
    const link = { certainty: 'none', rejected: true, pk: '7104' } as const
    setup([designatedRound(4, { stock, link, dispatch: 'finished' })])
    const round = screen.getByRole('region', { name: 'Round 4' })
    expect(round).toHaveTextContent('Stock item 7104 added')
    expect(round).toHaveTextContent(
      'InvenTree refused this change, so the stock item’s barcode wasn’t changed.',
    )
    expect(round).toHaveTextContent('Set it on the stock item in InvenTree instead.')
    const links = within(round).getAllByRole('link', { name: /^See in/ })
    expect(links.map(({ textContent }) => textContent)).toEqual([
      'See in InvenTree: stock item #7104',
    ])
  })

  it('nobody is told to put a barcode on an item that went with its Part, archived or not', () => {
    const made = { certainty: 'confirmed', deleted: true, pk: '77' } as const
    const stock = { certainty: 'confirmed', pk: '7104' } as const
    const link = { certainty: 'none', rejected: true, pk: '7104' } as const
    for (const archived of [false, true]) {
      setup(
        [designatedRound(4, { part: made, stock, link, dispatch: 'finished' })],
        [],
        undefined,
        {
          ...batch,
          archived,
        },
      )
      const round = screen.getByRole('region', { name: 'Round 4' })
      expect(round).toHaveTextContent(
        'Stock item #7104 was deleted in InvenTree, so it can’t be done there either.',
      )
      expect(round).not.toHaveTextContent('Set it on the stock item')
      expect(within(round).queryByRole('link', { name: /^See in/ })).toBeNull()
      cleanup()
    }
  })

  it('a refused Part image or value fill leads to where each is chosen', () => {
    const effects = (['part_image', 'parameter_fill'] as const).map((kind, at) => ({
      operation_key: id(811 + at),
      part_subject_id: partSubject,
      kind,
      label: kind,
      dependencies: [],
      inputs: { part: '144' },
      certainty: 'none' as const,
      remote_pks: ['144'],
      verification: null,
      recovery_action: null,
      rejected: true as const,
      may_prepare_again: true as const,
      wanted_by: [lotA],
    }))
    setup([
      run(5, {
        state: 'settled_incomplete',
        operations: [operation(lotA, 'none', null)],
        supported_effects: effects,
      }),
    ])
    expect(
      screen.getByRole('link', { name: 'See in Processing › Images: part_image' }),
    ).toHaveAttribute('href', `#${batch.id}/processing/images?lot=${lotA}`)
    expect(screen.getByRole('link', { name: 'See in Records: parameter_fill' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/records/part/${partSubject}`,
    )
  })

  it('a refused new Part links where it is set, and promises none of its stock', () => {
    setup([
      designatedRound(5, {
        part: { certainty: 'none', rejected: true },
        ...UNSENT,
        dispatch: 'finished',
      }),
    ])
    const round = screen.getByRole('region', { name: 'Round 5' })
    expect(
      within(round).getByRole('link', { name: /^See in Records: Create one shared Part/ }),
    ).toHaveAttribute('href', `#${batch.id}/review/records/part/${partSubject}`)
    expect(round).toHaveTextContent(
      'Not created, and this round never will: a record it needs was never made.',
    )
    expect(round).not.toHaveTextContent(/isn’t known yet|Not added yet|No effect confirmed/)
  })

  it('a refused new location links to Capture', () => {
    const effects: ManualRunDto['supported_effects'] = [
      {
        operation_key: id(811),
        part_subject_id: id(40),
        kind: 'create_location',
        label: 'Create new stock location',
        dependencies: [],
        inputs: { name: 'Shelf', description: '', parent: '' },
        certainty: 'none',
        remote_pks: [],
        verification: null,
        recovery_action: null,
        rejected: true,
      },
    ]
    setup([run(5, { state: 'settled_incomplete', supported_effects: effects })])
    expect(
      screen.getByRole('link', { name: 'See in Capture: Create new stock location' }),
    ).toHaveAttribute('href', `#${batch.id}/capture`)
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
    expect(round).toHaveTextContent('Part 8101 was deleted in InvenTree. It isn’t created again')
    expect(round).toHaveTextContent(
      'Not added: its Part, or a location it needs, was deleted in InvenTree.',
    )
    expect(round).not.toHaveTextContent('is ready')
    expect(round).not.toHaveTextContent('isn’t known yet')
    expect(round).not.toHaveTextContent('Not added yet')
    expect(within(round).queryByRole('button', { name: /Resume/ })).not.toBeInTheDocument()
  })

  it('a stock item deleted before it was confirmed is said to be gone, and not promised', () => {
    const settled = run(6, {
      state: 'settled_incomplete',
      operations: [operation(lotA, 'none', '7101')],
      supported_effects: [
        {
          operation_key: lotA,
          part_subject_id: lotA,
          kind: 'create_stock',
          label: 'Create stock',
          dependencies: [],
          inputs: {},
          certainty: 'none',
          remote_pks: ['7101'],
          verification: 'missing_or_changed',
          recovery_action: null,
          conflict: 'own_record_missing',
        },
      ] as ManualRunDto['supported_effects'],
    })
    setup([settled])
    const round = screen.getByRole('region', { name: 'Round 6' })
    expect(round).toHaveTextContent('Stock item 7101 was deleted in InvenTree.')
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

  const unsentStep = (extra: Partial<SupportedEffectResultDto>): SupportedEffectResultDto => ({
    ...uncertain.supported_effects![1]!,
    ...extra,
  })

  it('counts a round to resume and one whose record changed as needing attention', async () => {
    const user = userEvent.setup()
    const stopped = run(3, {
      state: 'settled_incomplete',
      effect_certainty: 'none',
      supported_effects: [unsentStep({ certainty: 'none', recovery_action: 'resume_effect' })],
    })
    const repair = run(4, {
      supported_effects: [
        unsentStep({
          certainty: 'confirmed',
          remote_pks: ['311'],
          verification: 'missing_or_changed',
          recovery_action: 'verify_effect',
        }),
      ],
    })
    setup([confirmed, stopped, repair])
    await user.click(screen.getByRole('button', { name: 'Needs attention, 2' }))
    expect(
      screen.getAllByRole('heading', { name: /^Round \d/ }).map((heading) => heading.textContent),
    ).toEqual([expect.stringMatching(/^Round 3/), expect.stringMatching(/^Round 4/)])
  })

  it('lists as not included a lot its round never added, once no round has it', () => {
    const over = run(6, {
      state: 'settled_incomplete',
      operations: [operation(lotA, 'confirmed', '7101'), operation(lotC, 'none', null)],
    })
    setup([over])
    const notIncluded = screen.getByRole('region', { name: 'Not included' })
    const names = within(notIncluded).getAllByRole('link')
    expect(names.map((link) => link.textContent)).toEqual(['Packet C', 'Packet D'])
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

  it.each([
    [false, 'Ready, not prepared yet'],
    [true, 'Ready, not in a preparation listed here'],
  ])(
    'a ready lot outside the listed preparations, with the list shortened: %s',
    (shortened, said) => {
      const read = workspace([])
      render(
        <Added
          batch={batch}
          workspace={{
            ...read,
            lots: [{ lot_id: lotC, reviewed: true, issues: [] }],
            preparations_truncated: shortened,
          }}
          busy={false}
          command={vi.fn()}
          targetUrl="https://inventory.example.test/"
          writesTo={OWNED}
        />,
      )
      const notIncluded = screen.getByRole('region', { name: 'Not included' })
      expect(
        within(notIncluded).getByRole('link', { name: 'Packet C' }).closest('li'),
      ).toHaveTextContent(said)
    },
  )

  it('says when nothing has been added yet', () => {
    setup([])
    expect(
      screen.getByText('Nothing has been added to InvenTree from this batch yet.'),
    ).toBeVisible()
  })
})

describe('Added for a round that creates catalogue records', () => {
  function show(
    results: Parameters<typeof catalogueRun>[0],
    shown = catalogueBatch,
    changes: Partial<ManualRunDto> = {},
  ) {
    render(
      <Added
        batch={shown}
        workspace={workspace([{ ...catalogueRun(results), ...changes }])}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
        writesTo={OWNED}
      />,
    )
    return within(screen.getByRole('region', { name: 'Round 1' }))
  }

  /** The row of the effect with this heading. */
  const row = (round: ReturnType<typeof show>, title: string) =>
    round.getByText(title, { selector: 'strong' }).parentElement!

  it('names each record created, with its InvenTree number', () => {
    const round = show(madeBefore(PART_KEY))
    for (const [title, status] of [
      ['Create new category: Memory', 'Created new category #601'],
      ['Create new parameter template: Grade', 'Created new parameter template #605'],
      ['Add the parameter to the category: Grade in EPROM', 'Created new template link #606'],
      ['Create new manufacturer company: SEEQ', 'Created new manufacturer #610'],
    ]) {
      expect(row(round, title)).toHaveTextContent(status)
    }
  })

  it('says a lost create may have landed, where to look, and what it holds back', () => {
    const round = show({ ...madeBefore(KEYS.maker), [KEYS.maker]: LOST })
    const maker = row(round, 'Create new manufacturer company: SEEQ')
    expect(maker).toHaveTextContent(
      'It isn’t known whether InvenTree kept this. Look there for the company “SEEQ”. This round never sends it again.',
    )
    expect(maker).toHaveTextContent(
      'Not sent, because they need it: Part “27C256 EPROM” with its records and stock.',
    )
    expect(within(maker).queryByRole('link')).not.toBeInTheDocument()
  })

  it('doesn’t send the operator looking for a create the runner may still be sending', () => {
    const round = show({ ...madeBefore(KEYS.maker), [KEYS.maker]: SENDING }, catalogueBatch, {
      dispatch_state: 'running',
    })
    const maker = row(round, 'Create new manufacturer company: SEEQ')
    expect(maker).toHaveTextContent(
      'InvenTree may be adding this now, or it is being checked. Its result isn’t known yet.',
    )
    expect(maker).not.toHaveTextContent(/Look|because they need it/)
  })

  it('what needs a refused create never will be sent, and says it was never made', () => {
    const round = show({ ...madeBefore(KEYS.maker), [KEYS.maker]: refusal('name') })
    expect(row(round, 'Create new manufacturer company: SEEQ')).not.toHaveTextContent(
      'because they need it',
    )
    const why = 'a record it needs was never made.'
    expect(row(round, '27C256 EPROM')).toHaveTextContent(
      `Not created, and this round never will: ${why}`,
    )
    expect(row(round, 'Create one shared Part: 27C256 EPROM')).toHaveTextContent(
      `Not sent, and never will be: ${why}`,
    )
    expect(row(round, '27C256 EPROMs (tube) · 12')).toHaveTextContent(why)
    expect(round.queryByText(/it waits for|Not created yet|Not added yet|No effect/)).toBeNull()
    expect(round.queryByRole('button', { name: /^Resume/ })).not.toBeInTheDocument()
  })

  it('a round that only uses existing records can blame one of them, unlike an earlier plan', () => {
    const { supported_effects: effects = [] } = catalogueRun({
      [PART_KEY]: RULED_OUT,
      [PARAMETER_KEY]: RULED_OUT,
    })

    const only = (key: string) => effects.filter((effect) => effect.operation_key === key)

    for (const [capability, key, needed] of [
      ['owned-fake-effects/5', PART_KEY, 'its category, or another record it needs,'],
      ['owned-fake-effects/5', PARAMETER_KEY, 'the Part, or the parameter template it names,'],
      ['inventree-effects/2', PARAMETER_KEY, 'the Part, or the parameter template it names,'],
    ] as const) {
      const round = show({}, catalogueBatch, { capability, supported_effects: only(key) })
      expect(round.getByText(/^Not sent, and never/), capability).toHaveTextContent(
        `never will be: ${needed} was deleted in InvenTree.`,
      )
      cleanup()
    }
  })

  it('says which field InvenTree refused, and links to the draft in Records', () => {
    const round = show({
      ...madeBefore(KEYS.accessTime),
      [KEYS.accessTime]: refusal('units'),
    })
    const template = row(round, 'Create new parameter template: Access time')
    expect(template).toHaveTextContent('InvenTree refused this parameter template’s units')
    expect(
      within(template).getByRole('link', {
        name: 'See in Records: Create new parameter template: Access time',
      }),
    ).toHaveAttribute(
      'href',
      `#${BATCH_ID}/review/records/parameter_template/${encodeURIComponent(`draft:${DRAFTS.accessTime}`)}`,
    )
    expect(screen.getByRole('region', { name: 'Outcome' })).toHaveTextContent('0 uncertain')
  })

  it('offers no link to a draft retired since', () => {
    const round = show(
      { ...madeBefore(KEYS.maker), [KEYS.maker]: refusal() },
      { ...catalogueBatch, catalogue_drafts: [] },
    )
    expect(row(round, 'Create new manufacturer company: SEEQ')).toHaveTextContent(
      'InvenTree refused this manufacturer without naming a field',
    )
    expect(round.queryByRole('link', { name: /See in/ })).not.toBeInTheDocument()
  })

  it('what waits for a changed record says so and offers no resume, down to the supplier part', () => {
    const round = show(changedBefore(PARAMETER_KEY, 'accessTime', 'maker'))
    const template = 'the new parameter template “Access time”'
    for (const [title, record] of [
      ['Create mapped parameter: Access time: 150 ns', template],
      ['Create manufacturer relationship: DQ27C256-15 · SEEQ', 'the new manufacturer “SEEQ”'],
      ['Create supplier relationship: DS-27C256 · DigiKey', 'the new manufacturer “SEEQ”'],
    ]) {
      expect(row(round, title)).toHaveTextContent(`Not sent: it waits for ${record}. The latest`)
      expect(within(row(round, title)).queryByRole('button')).not.toBeInTheDocument()
    }
    expect(
      round.getByRole('button', {
        name: 'Resume selected original effect: Create mapped parameter: Grade: Commercial',
      }),
    ).toBeVisible()
    expect(
      within(row(round, 'Create new parameter template: Access time')).getByRole('button', {
        name: /^Inspect/,
      }),
    ).toBeVisible()
  })

  it('a value names the template another round made', () => {
    const first = catalogueRun(madeBefore(PART_KEY))
    const template = first.supported_effects!.find((item) => item.inputs.name === 'Access time')!
    const value = first.supported_effects!.find((item) => item.operation_key === PARAMETER_KEY)!
    const second = {
      ...first,
      run_id: id(62),
      round_number: '2',
      supported_effects: [
        { ...value, inputs: { template: template.remote_pks[0], data: '150 ns' } },
      ],
    }
    render(
      <Added
        batch={catalogueBatch}
        workspace={workspace([first, second])}
        busy={false}
        command={vi.fn()}
        targetUrl={null}
        writesTo={OWNED}
      />,
    )
    const later = within(screen.getByRole('region', { name: 'Round 2' }))
    expect(row(later, 'Create mapped parameter: Access time: 150 ns')).toBeVisible()
  })

  it('a held Part and its stock say what they wait for, on their steps and in their lists', () => {
    const round = show(changedBefore(PART_KEY, 'eprom'))
    const reason = 'it waits for the new category “EPROM”. The latest inspection found it changed'
    expect(row(round, '27C256 EPROM')).toHaveTextContent(`Not created: ${reason}`)
    expect(row(round, 'Create one shared Part: 27C256 EPROM')).toHaveTextContent(
      `Not sent: ${reason}`,
    )
    expect(row(round, '27C256 EPROMs (tube)')).toHaveTextContent(`Not sent: ${reason}`)
    expect(row(round, '27C256 EPROMs (tube) · 12')).toHaveTextContent(`Not added: ${reason}`)
    expect(round.queryByRole('button', { name: /^Resume/ })).not.toBeInTheDocument()
  })

  it('a deleted category rules out its Part and what goes on it, and promises neither', () => {
    const round = show(categoryDeleted())
    expect(row(round, '27C256 EPROM')).toHaveTextContent(
      'Not created, and this round never will: its category, or another record it needs, was deleted in InvenTree.',
    )
    expect(
      round.getByText(
        'Not added: its Part, a location it needs, or a record its Part needs, was deleted in InvenTree.',
      ),
    ).toBeVisible()
    // Its four parameters, its manufacturer part and its supplier part.
    expect(
      round.getAllByText(
        'Not sent, and never will be: a record its Part needs was deleted in InvenTree.',
      ),
    ).toHaveLength(6)
    expect(row(round, 'Link the stock item to its intake barcode')).toHaveTextContent(
      'Not sent, and never will be: its stock item can’t be added.',
    )
    expect(round.queryByText(/it waits for|Not created yet|No effect/)).not.toBeInTheDocument()
  })

  it('sends the operator’s answer for a lost create as a recovery of that one step', async () => {
    const user = userEvent.setup()
    const command = vi.fn()
    const lost = catalogueRun({ ...madeBefore(KEYS.memory), [KEYS.memory]: LOST })
    render(
      <Added
        batch={catalogueBatch}
        workspace={workspace([lost])}
        busy={false}
        command={command}
        targetUrl={null}
        writesTo={OWNED}
      />,
    )
    const answers = within(
      screen.getByRole('group', { name: 'What became of Create new category: Memory' }),
    )
    await user.click(answers.getByRole('button', { name: 'Nothing was made' }))
    expect(command).toHaveBeenCalledExactlyOnceWith(lost, 'recover', {
      kind: 'answer',
      key: KEYS.memory,
      answer: { kind: 'settle_not_made', not_these: [] },
    })
  })

  it('names the location of stock that may be a lost line’s item', () => {
    const round = show({ ...madeBefore(BARCODE_KEY), [LOT]: contradictedStock })
    expect(round.getByRole('list', { name: 'Stock that may be this item' })).toHaveTextContent(
      'Stock item #714212 in Drawer 43 (#43) · no batch · created 2026-12-20 22:03 (InvenTree’s own time)',
    )
  })

  it('says what the operator answered, and why what needed it never will be sent', () => {
    const answered = show({ ...madeBefore(KEYS.maker), [KEYS.maker]: NOT_MADE })
    expect(row(answered, 'Create new manufacturer company: SEEQ')).toHaveTextContent(
      /^Create new manufacturer company: SEEQYou said nothing was made\. It isn’t sent again\..*won’t know of it\.Answered /,
    )
    expect(row(answered, '27C256 EPROM')).toHaveTextContent('a record it needs was never made.')
    cleanup()

    const keeping = show({ ...madeBefore(PART_KEY), [PART_KEY]: kept('640') })
    expect(row(keeping, '27C256 EPROM')).toHaveTextContent(
      'You kept #640 as it is, though it isn’t what this round sent. It isn’t created again.',
    )
    expect(row(keeping, '27C256 EPROMs (tube) · 12')).toHaveTextContent(
      'Not created, and this round never will: a record it needs was kept as it is, not as this round planned it.',
    )
  })
})

describe('Added for a round that changes an existing Part', () => {
  /** The round's lot is added, so it is claimed. */
  const added = (runs: ManualRunDto[]): ManualWorkspaceDto => {
    const [lot] = workspace([]).lots
    return { ...workspace(runs), lots: [{ ...lot!, lot_id: PART_LOT }] }
  }

  function show(
    results: Results,
    extras: Parameters<typeof partRun>[1] = {},
    workspaceOf: (runs: ManualRunDto[]) => ManualWorkspaceDto = added,
  ) {
    render(
      <Added
        batch={partBatch}
        workspace={workspaceOf([partRun(results, extras)])}
        busy={false}
        command={vi.fn()}
        targetUrl="https://inventree.example.test/"
        writesTo={OWNED}
      />,
    )
    const round = within(screen.getByRole('region', { name: 'Round 1' }))

    return (title: string) => within(round.getByText(title, { selector: 'strong' }).parentElement!)
  }

  const VALUE = 'Change a parameter’s value: Tolerance: 5% → 1%'
  const MAKER = 'Add a manufacturer part to the Part: RC0603 · Yageo'
  const SUPPLIER = 'Add a supplier part to the Part: 603-RC0603 · Mouser'
  const records = `#${PART_BATCH}/review/records/part/${PART}`

  it('links each change to the Part in InvenTree', () => {
    const row = show(MADE)
    for (const title of [VALUE, MAKER, SUPPLIER]) {
      expect(row(title).getByRole('link', { name: 'RES-0144' })).toHaveAttribute(
        'href',
        'https://inventree.example.test/web/part/144/',
      )
    }
  })

  const reason = (row: ReturnType<ReturnType<typeof show>>) =>
    row.getAllByText(/./, { selector: 'p' })[0].textContent

  const lost = 'This round never sends it again.'
  const check = { found: 'differs' as const, keepable: true }

  it('a value kept as it is leads to Records, once its lot can be prepared again', () => {
    const tolerance = { ...kept('3001'), wanted_by: [PART_LOT] }
    const row = show({ tolerance }, {}, workspace)
    expect(reason(row(VALUE))).toBe(
      'You kept #3001 as it is. This round writes nothing more to it. Preparing checks InvenTree again.',
    )
    expect(row(VALUE).getByRole('link', { name: /^See in Records/ })).toHaveAttribute(
      'href',
      records,
    )
  })

  it.each<[string, Results, string, string]>([
    ['a value made', MADE, VALUE, 'Changed from “5%” to “1%”'],
    [
      'a value refused by its 400',
      { tolerance: { ...refusal('data'), remote_pks: ['3001'] } },
      VALUE,
      'InvenTree refused the new value, so the value wasn’t changed. It isn’t sent again. Change it on the Part in InvenTree instead.',
    ],
    [
      'a value stopped before it was sent',
      { tolerance: { conflict: 'part_locked' } },
      VALUE,
      'Not written: the Part was locked in InvenTree, which refuses changes to its parameters. Nothing was changed. It isn’t sent again. Change it on the Part in InvenTree instead.',
    ],
    [
      'a value whose reply was lost',
      { tolerance: { certainty: 'unknown', remote_pks: ['3001'] } },
      VALUE,
      `It isn’t known whether the value changed from “5%” to “1%”. An inspection reads what the parameter holds now, so entering “1%” yourself in InvenTree settles this too. ${lost}`,
    ],
    [
      'a value kept as it is',
      { tolerance: kept('3001') },
      VALUE,
      'You kept #3001 as it is. This round writes nothing more to it.',
    ],
    ['a manufacturer part made', MADE, MAKER, 'Added to the Part as manufacturer part #8101'],
    [
      'a manufacturer part refused by its 400',
      { manufacturerPart: refusal() },
      MAKER,
      'InvenTree refused this manufacturer part, so nothing was created. It isn’t sent again. Add it to the Part in InvenTree instead.',
    ],
    [
      'a manufacturer part whose reply was lost',
      { manufacturerPart: LOST },
      MAKER,
      `It isn’t known whether InvenTree kept this. Look there for the manufacturer part “RC0603” of Part #144. ${lost}`,
    ],
    [
      'a manufacturer part found to differ',
      {
        manufacturerPart: {
          certainty: 'unknown',
          remote_pks: ['8101'],
          effect_answers: { lost: null, check: { ...check, remote_pk: '8101', fields: ['MPN'] } },
        },
      },
      MAKER,
      `This manufacturer part may have been added to the Part. ${lost}`,
    ],
    [
      'a manufacturer part said never to have been made',
      { manufacturerPart: NOT_MADE },
      MAKER,
      'You said nothing was made. It isn’t sent again. If InvenTree still finishes it later, this round won’t know of it. Add it to the Part in InvenTree instead.',
    ],
    ['a supplier part made', MADE, SUPPLIER, 'Added to the Part as supplier part #8201'],
    [
      'a supplier part refused by its 400',
      { ...MADE, supplierPart: refusal() },
      SUPPLIER,
      'InvenTree refused this supplier part, so nothing was created. It isn’t sent again. Add it to the Part in InvenTree instead.',
    ],
    [
      'a supplier part whose reply was lost',
      { ...MADE, supplierPart: LOST },
      SUPPLIER,
      `It isn’t known whether InvenTree kept this. Look there for the supplier part “603-RC0603” of Part #144. ${lost}`,
    ],
    [
      'a supplier part whose manufacturer part is lost',
      { manufacturerPart: LOST },
      SUPPLIER,
      'Not sent: it waits until it is known whether the manufacturer part “RC0603 · Yageo” was added.',
    ],
    ...[
      ['refused', refusal()] as const,
      ['stopped', { conflict: 'part_not_purchaseable' as const }] as const,
      ['never made', NOT_MADE] as const,
    ].map(([how, manufacturerPart]): [string, Results, string, string] => [
      `a supplier part whose manufacturer part was ${how}`,
      { manufacturerPart },
      SUPPLIER,
      'Not sent, and never will be: the manufacturer part “RC0603 · Yageo” it is of was never added. Add it to the Part in InvenTree instead.',
    ]),
    [
      'a supplier part whose manufacturer part was kept as it is',
      { manufacturerPart: kept('8101') },
      SUPPLIER,
      'Not sent, and never will be: the manufacturer part “RC0603 · Yageo” it is of was kept as it is, not as this round planned it.',
    ],
  ])('%s says so', (_case, results, title, words) => {
    expect(reason(show(results)(title))).toBe(words)
  })

  describe('a step no round can send', () => {
    const PAGES_TITLE = 'Attach “Datasheet” to the manufacturer part'
    const at = 'https://inventree.example.test/web/'
    const refused = { tolerance: refusal('data'), manufacturerPart: MADE.manufacturerPart }
    const part: StepRecordDto = { model: 'part', pk: '144', deleted: true }
    const maker: StepRecordDto = { model: 'manufacturerpart', pk: '8101', deleted: true }

    it.each<[string, Results, string, string, string]>([
      ['a value', refused, VALUE, 'Part #144', 'part/144/'],
      [
        'a datasheet',
        { ...MADE, pages: refusal() },
        PAGES_TITLE,
        'manufacturer part #8101',
        'purchasing/manufacturer-part/8101/',
      ],
    ])(
      'links %s to its record in InvenTree, and nowhere else',
      (_what, results, title, name, to) => {
        const links = show(results, { files: true })(title).getAllByRole('link')
        expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
          [`See in InvenTree: ${name}`, `${at}${to}`],
        ])
      },
    )

    it.each<[string, Results, string, RegExp]>([
      ['a value', { tolerance: { ...refused.tolerance, goes_on: part } }, VALUE, /Part #144/],
      [
        'a datasheet',
        { ...MADE, pages: { ...refusal(), goes_on: maker } },
        PAGES_TITLE,
        /Manufacturer part #8101/,
      ],
    ])('says %s’s record was deleted, and links to nothing', (_what, results, title, name) => {
      const row = show(results, { files: true })(title)
      expect(reason(row)).toMatch(name)
      expect(reason(row)).toMatch(/was deleted in InvenTree, so it can’t be done there either\.$/)
      expect(row.queryByRole('link')).toBeNull()
    })
  })

  it('both company parts say their drafted manufacturer was never added, or is awaited', () => {
    const [maker, supplier] = [`${MAKER.split(' · ')[0]} · SEEQ`, SUPPLIER]
    const refused = show({ maker: refusal('name') }, { drafted: true })
    expect(reason(refused(maker))).toMatch(
      /never will be: its manufacturer was never added\. Add it to the Part/,
    )
    expect(reason(refused(supplier))).toMatch(
      /“RC0603 · SEEQ” it is of was never added\. Add it to the Part/,
    )
    cleanup()

    const keeping = show({ maker: kept('7101') }, { drafted: true })
    expect(reason(keeping(maker))).toMatch(/its manufacturer was kept as it is, not as/)
    // Its manufacturer part was never sent, so that is what to blame.
    expect(reason(keeping(supplier))).toMatch(/“RC0603 · SEEQ” it is of was never added\.$/)
    cleanup()

    const waiting = show({ maker: LOST }, { drafted: true })
    for (const title of [maker, supplier]) {
      expect(reason(waiting(title))).toMatch(/known whether the manufacturer “SEEQ” was added\.$/)
    }
  })

  const PAGES = 'Attach “Datasheet” to the manufacturer part'
  const BOOK = 'Attach “Datasheet (full document)” to the manufacturer part'
  const ON = 'the manufacturer part “RC0603 · Yageo” it goes on'
  const NEVER = 'Not sent, and never will be:'
  const BY_HAND = 'Add it to the manufacturer part in InvenTree instead.'

  it.each<[string, Results, string, string]>([
    [
      'was refused, or said never to have been made',
      { manufacturerPart: refusal() },
      `${NEVER} ${ON} was never added.`,
      `${NEVER} ${ON} was never added.`,
    ],
    [
      'was kept as it is',
      { manufacturerPart: kept('8101') },
      `${NEVER} ${ON} was kept as it is, not as this round planned it.`,
      `${NEVER} ${ON} was kept as it is, not as this round planned it.`,
    ],
    [
      'is lost',
      { manufacturerPart: LOST },
      'Not sent: it waits until it is known whether the manufacturer part “RC0603 · Yageo” was added.',
      'Not sent: it waits until it is known whether the manufacturer part “RC0603 · Yageo” was added.',
    ],
    [
      'was made, but another datasheet was there first',
      { ...MADE, pages: { conflict: 'datasheet_present' }, book: {} },
      'Not written: the manufacturer part had a datasheet in InvenTree before this run could add one. Nothing was changed. It isn’t sent again.',
      `${NEVER} the datasheet it goes beside was never added. ${BY_HAND}`,
    ],
    [
      'was made, and its pages said never to have been',
      { ...MADE, pages: NOT_MADE, book: {} },
      `You said nothing was made. It isn’t sent again. If InvenTree still finishes it later, this round won’t know of it. ${BY_HAND}`,
      `${NEVER} the datasheet it goes beside was never added. ${BY_HAND}`,
    ],
    [
      'was made, and its pages kept as they are',
      { ...MADE, pages: kept('8301'), book: {} },
      'You kept #8301 as it is. This round writes nothing more to it.',
      `${NEVER} the datasheet it goes beside was kept as it is, not as this round planned it.`,
    ],
    [
      'was made, and its pages lost',
      { ...MADE, pages: LOST, book: {} },
      `It isn’t known whether InvenTree kept this. Look there for a file whose name starts with “bench-${PART_KEYS.pages}” on the manufacturer part “RC0603 · Yageo” #8101. ${lost}`,
      'Not sent: it waits until it is known whether the file “Datasheet” was added.',
    ],
    [
      'was made, and its pages found changed',
      { ...MADE, pages: { ...MADE.pages, verification: 'missing_or_changed' }, book: {} },
      'Historical effect confirmed',
      'Not sent: it waits for the new file “Datasheet”. The latest inspection found it changed in InvenTree, or couldn’t read it. Nothing that needs it is sent until an inspection finds it as it was created.',
    ],
  ])(
    'files say what became of them when their manufacturer part %s',
    (_case, results, ...words) => {
      const row = show(results, { files: true })
      expect([PAGES, BOOK].map((title) => reason(row(title)))).toEqual(words)
    },
  )

  it('a lost file names what it holds back, and links InvenTree’s list of that record’s files', () => {
    const files = { files: true }
    const row = show({ ...MADE, pages: LOST, book: {} }, files)(PAGES)
    expect(
      row.getByText('Not sent, because they need it: file “Datasheet (full document)”.'),
    ).toBeVisible()
    expect(row.getByRole('link', { name: /its ID in InvenTree/ })).toHaveAttribute(
      'href',
      'https://inventree.example.test/api/attachment/?model_type=manufacturerpart&model_id=8101',
    )
    cleanup()

    expect(
      show(
        { manufacturerPart: LOST },
        files,
      )(MAKER).getByText(
        'Not sent, because they need it: supplier part “603-RC0603 · Mouser”, file “Datasheet”, file “Datasheet (full document)”.',
      ),
    ).toBeVisible()
  })

  it('a change InvenTree had already leads to what was confirmed, and one that waits nowhere', () => {
    const stopped = { conflict: 'manufacturer_part_present' as const }
    const row = show({
      tolerance: { ...refusal('data'), remote_pks: ['3001'] },
      manufacturerPart: { ...stopped, existing_record: { pk: '8001', value: 'RC-OTHER' } },
    })
    expect(row(MAKER).getByText(/already had the manufacturer part “RC-OTHER”/)).toBeVisible()
    expect(row(MAKER).getByRole('link', { name: `See in Records: ${MAKER}` })).toHaveAttribute(
      'href',
      records,
    )
    for (const title of [VALUE, SUPPLIER]) {
      expect(row(title).getByRole('link')).toHaveTextContent('See in InvenTree: Part #144')
    }
    cleanup()
    const waiting = show({ manufacturerPart: LOST })
    expect(waiting(SUPPLIER).queryByRole('link', { name: /^See in/ })).toBeNull()
  })

  it('a value found to differ names the parameter, and can be kept', () => {
    const row = show({ grade: DIFFERS })(
      'Change a parameter’s value: Parameter 212: Commercial → Military',
    )
    expect(
      row.getByText('The parameter #3002 differs from what was sent in its value.'),
    ).toBeVisible()
    expect(row.getByRole('button', { name: 'Keep #3002 as it is' })).toBeEnabled()
  })

  it('a lost manufacturer part takes the operator’s answers, and says what it holds back', () => {
    const row = show({ manufacturerPart: LOST })(MAKER)
    expect(row.getByRole('button', { name: 'Nothing was made' })).toBeEnabled()
    expect(
      row.getByText('Not sent, because they need it: supplier part “603-RC0603 · Mouser”.'),
    ).toBeVisible()
  })

  it('a change InvenTree had moved past is counted, though InvenTree refused nothing', () => {
    show({ ...MADE, tolerance: { conflict: 'existing_value_changed' } })
    const strip = screen.getByRole('region', { name: 'Outcome' })
    expect(strip).toHaveTextContent('1 not made')
    expect(strip).toHaveTextContent('0 refused by InvenTree')
    expect(screen.getByRole('region', { name: 'Round 1' })).toHaveTextContent(
      'Round 1 · Some changes weren’t made',
    )
  })

  it('a record kept as it is isn’t counted as not made, but what it rules out is', () => {
    const strip = () => screen.getByRole('region', { name: 'Outcome' })

    const heading = () => screen.getByRole('heading', { name: /^Round 1/ })

    show({ ...MADE, tolerance: kept('3001') })
    expect(strip()).toHaveTextContent('0 not made')
    expect(heading()).toHaveTextContent('Round 1 · Finished; you kept what InvenTree had')
    cleanup()

    show({ ...MADE, manufacturerPart: kept('8101'), supplierPart: {} })
    expect(strip()).toHaveTextContent('1 not made')
    expect(heading()).toHaveTextContent('Round 1 · Some changes weren’t made')
  })
})
