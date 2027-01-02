import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { focusManager, onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { render } from '#/test/render'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntakeRequestError } from '@invimport/contracts/client'
import { lostAnswers } from '#/components/changes/fixtures/catalogue-round'
import { deferred } from '#/test/deferred'
import { listedOptions, pickOption, picker } from '#/test/picker'
import { afterEach, expect, test, vi } from 'vitest'
import {
  validate,
  type CaptureSnapshotDto,
  type ConnectionStatusDto,
  type ManualWorkspaceDto,
  type PreparationIssuePageDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import type { ManualClient } from '#/manual/types'
import { previewNodes } from '#/changes/model'
import { PreparationIssues } from './PreparationIssues'
import { catalogueBatch, catalogueIssues } from '#/components/changes/fixtures/catalogue-round'
import { ManualWorkspace } from './ManualWorkspace'
import { Added } from '#/components/changes/Added'
import { clientFixture, snapshot as processingSnapshot } from '#/test/processing-workspace'
import { batchCommands } from '#/test/batch-commands'
import { ApiClientsProvider, BatchCommandsProvider, RetainedPollIntervalContext } from '#/context'
import type { MediaClient } from '#/media/types'
import { photoEvidence } from '#/test/media-evidence'

const batchId = '10000000-0000-4000-8000-000000000001'
const partId = '20000000-0000-4000-8000-000000000002'
const a = '30000000-0000-4000-8000-000000000003'
const b = '30000000-0000-4000-8000-000000000004'
const source = '40000000-0000-4000-8000-000000000004'
const actor = '50000000-0000-4000-8000-000000000005'
const context = '60000000-0000-4000-8000-000000000006'
const stream = '90000000-0000-4000-8000-000000000009'
const prep = 'a0000000-0000-4000-8000-000000000001'
const runId = 'b0000000-0000-4000-8000-000000000002'
const approvalId = 'c0000000-0000-4000-8000-000000000003'
const observedPart = 'd0000000-0000-4000-8000-000000000004'
const observedLocation = 'e0000000-0000-4000-8000-000000000005'
const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: source,
  title: 'Distinct physical packets',
  revision: '9007199254740993',
  archived: false,
  updated_at: '2026-11-01T12:00:00Z',
  actor_id: actor,
  target_context_id: context,
  defaults: { location: { mode: 'clear' } },
  parts: [
    {
      id: partId,
      label: 'Shared resistor',
      revision: '2',
      choice: {
        mode: 'set',
        value: {
          observation_id: observedPart,
          target_context_id: context,
          model: 'part',
          pk: '29',
        },
      },
    },
  ],
  lots: [
    {
      ...OPERATOR_LOT,
      id: a,
      label: 'Packet A',
      revision: '3',
      contribution_key: '70000000-0000-4000-8000-000000000007',
      part_subject_id: partId,
      quantity: { mode: 'set', value: '0.000001' },
      location: {
        mode: 'set',
        value: {
          observation_id: observedLocation,
          target_context_id: context,
          model: 'location',
          pk: '43',
        },
      },
    },
    {
      ...OPERATOR_LOT,
      id: b,
      label: 'Packet B',
      revision: '4',
      contribution_key: '80000000-0000-4000-8000-000000000008',
      part_subject_id: partId,
      quantity: { mode: 'set', value: '23' },
      location: { mode: 'clear' },
    },
  ],
  notes: [
    {
      id: 'f0000000-0000-4000-8000-000000000006',
      subject_id: a,
      text: 'Human count; do not merge packets.',
      actor_id: actor,
      created_at: '2026-11-01T12:00:00Z',
      producer: 'human',
    },
  ],
  observations: [
    {
      id: observedPart,
      model: 'part',
      pk: '29',
      target_context_id: context,
      label: '100 Ω resistor',
      observed_at: '2026-11-01T12:00:00Z',
    },
    {
      id: observedLocation,
      model: 'location',
      pk: '43',
      target_context_id: context,
      label: 'Drawer 4',
      observed_at: '2026-11-01T12:00:00Z',
    },
  ],
  cursor: { stream_id: stream, sequence: '7' },
}
const preview: ManualPreviewDto = {
  id: prep,
  batch_id: batchId,
  selected_lot_ids: [a],
  remaining_lot_ids: [b],
  plan_sha256: 'a'.repeat(64),
  review_fingerprint: 'b'.repeat(64),
  target_revision: '3',
  capability: 'owned-fake-effects/5',
  effects: [
    {
      lot_id: a,
      lot_label: 'Packet A',
      part_id: '29',
      part_label: '100 Ω resistor',
      quantity: '0.000001',
      location_id: '43',
      location_label: 'Drawer 4',
      contribution_key: batch.lots[0].contribution_key,
      barcode: `bi1:${source}:${batch.lots[0].contribution_key}`,
    },
  ],
}
const run: ManualRunDto = {
  run_id: runId,
  approval_id: approvalId,
  preparation_id: prep,
  batch_id: batchId,
  round_number: '1',
  revision: '5',
  state: 'queued',
  approved_at: '2026-11-08T09:30:00.000Z',
  capability: 'owned-fake-effects/5',
  effect_certainty: 'none',
  confirmed_stock_ids: [],
  attributed_stock_ids: [],
  cancellation_requested: false,
  dispatch_state: 'not_requested',
  operations: [
    {
      operation_key: a,
      lot_id: a,
      lot_label: 'Packet A',
      part_label: 'Resistor',
      location_label: 'Drawer 1',
      quantity: '0.000001',
      certainty: 'none',
      remote_pk: null,
    },
  ],
  cursor: { stream_id: stream, sequence: '10' },
}

/** Added for these runs alone, as the Changes tab shows them. */
function Results({
  runs,
  ...props
}: Omit<Parameters<typeof Added>[0], 'batch' | 'workspace' | 'targetUrl'> & {
  runs: ManualRunDto[]
}) {
  return (
    <Added
      batch={batch}
      workspace={{ lots: [], runs, preparations: [] } as unknown as ManualWorkspaceDto}
      targetUrl={null}
      {...props}
    />
  )
}

test('unstarted effects offer initial dispatch instead of recovery, preserving later uncertainty', async () => {
  const user = userEvent.setup()
  const command = vi.fn()
  const waiting: ManualRunDto = {
    ...run,
    part_outputs: [
      {
        label: 'Shared Part output',
        operation_key: partId,
        part_subject_id: partId,
        spec_sha256: 'a'.repeat(64),
        certainty: 'none',
        remote_pks: [],
        usable: false,
        verification: null,
      },
    ],
    supported_effects: [
      {
        operation_key: partId,
        part_subject_id: partId,
        kind: 'create_part',
        label: 'Create shared Part',
        dependencies: [],
        inputs: { name: 'Shared resistor' },
        certainty: 'none',
        remote_pks: [],
        verification: null,
        recovery_action: 'resume_effect',
      },
    ],
  }
  const { rerender } = render(<Results runs={[waiting]} busy={false} command={command} />)
  expect(screen.getByText('Will be created once this round is queued')).toBeVisible()
  expect(screen.getByText('Planned effect · not queued')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Resume selected original effect/ }),
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Queue supervised apply' }))
  expect(command).toHaveBeenCalledWith(waiting, 'start')

  const incomplete: ManualRunDto = {
    ...waiting,
    state: 'settled_incomplete',
    dispatch_state: 'finished',
  }
  rerender(<Results runs={[incomplete]} busy={false} command={command} />)
  await user.click(
    screen.getByRole('button', {
      name: 'Resume selected original effect: Create shared Part: Shared resistor',
    }),
  )
  expect(command).toHaveBeenLastCalledWith(incomplete, 'recover', {
    kind: 'effect',
    keys: [partId],
  })

  const uncertain: ManualRunDto = {
    ...waiting,
    state: 'recovery_required',
    dispatch_state: 'finished',
    part_outputs: [{ ...waiting.part_outputs![0], certainty: 'unknown', remote_pks: ['8101'] }],
    supported_effects: [
      {
        ...waiting.supported_effects![0],
        certainty: 'unknown',
        remote_pks: ['8101'],
        recovery_action: 'verify_effect',
      },
    ],
  }
  rerender(<Results runs={[uncertain]} busy={false} command={command} />)
  expect(
    screen.getByText('Its result isn’t known yet; this round never creates it again.'),
  ).toBeVisible()
  expect(
    screen.getByText(
      'It isn’t known whether InvenTree kept this. This round never sends it again.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Resume selected original effect/ }),
  ).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('button', {
      name: 'Inspect known original effect: Create shared Part: Shared resistor',
    }),
  )
  expect(command).toHaveBeenLastCalledWith(uncertain, 'recover', {
    kind: 'assessment',
    keys: [partId],
  })
})

function checked<T>(schema: Parameters<typeof validate>[0], value: unknown): T {
  validate(schema, value)
  return value as T
}

/**
 * What the header reads for the owned test inventory the fake workspace is on: every field a
 * finished probe reports (intake-server/src/header/connection.ts, `probeNow`), with the version
 * the owned fake's root answers (intake-server/tests/fixtures/inventory-fake.ts).
 */
const connectionTarget: Required<ConnectionStatusDto['target']> = {
  state: 'reachable',
  freshness: 'fresh',
  observed_at: '2026-11-01T12:00:00.000Z',
  root_responded: true,
  failure_code: null,
  navigation_url: 'http://127.0.0.1:4320/',
  label: '127.0.0.1:4320',
  version: '0.17.10',
  kind: 'owned_test',
  writes: 'owned_test',
  write_label: null,
  writer_username: null,
  stock_details: false,
  purchase_orders: false,
  credential_source: 'environment',
  credential_saved_at: null,
}
const connection = checked<ConnectionStatusDto>('ConnectionStatus', {
  actor_id: fixtureScope.actorId,
  target_id: fixtureScope.targetId,
  target_context_id: fixtureScope.targetContextId,
  target: connectionTarget,
})
const connectionKey = serverQueryKey(fixtureScope, 'header-connection')

/** A cache holding the header's connection read, which approval waits for. */
function connectedCache() {
  const cache = createServerQueryClient()
  cache.setQueryData(connectionKey, connection)
  return cache
}

/** The tree of a preparation the fake knows: its stock, Parts and locations, all of its writes. */
function treeOf(previews: readonly ManualPreviewDto[], preparationId: string) {
  const known = previews.find((value) => value.id === preparationId)
  if (!known) {
    throw new Error('preparation_not_found')
  }
  return {
    preparation_id: preparationId,
    plan_version: 'bench-effects-plan/5',
    nodes: previewNodes(known),
    complete: true,
  }
}

// TODO(#1279): the cursor stays the same after a review or preparation; the server advances it.
function fakeClient(revision = batch.revision, previews: readonly ManualPreviewDto[] = [preview]) {
  let workspace: ManualWorkspaceDto = {
    batch_id: batchId,
    revision,
    supported: true,
    capability: 'owned-fake-effects/5',
    lots: [
      { lot_id: a, reviewed: false, issues: [] },
      { lot_id: b, reviewed: false, issues: [] },
    ],
    runs: [],
    preparations: [],
    preparations_truncated: false,
    cursor: batch.cursor,
  }
  const accepted = { run_id: runId, approval_id: approvalId, preparation_id: prep }
  const client: ManualClient = {
    workspace: vi.fn(async () =>
      checked<Awaited<ReturnType<ManualClient['workspace']>>>('ManualWorkspace', workspace),
    ),
    activity: vi.fn(async () => ({
      runs: [{ batch_id: batchId, run_id: runId, state: 'recovery_required' as const }],
      truncated: false,
    })),
    review: vi.fn(async (_id, input) => {
      workspace = {
        ...workspace,
        lots: workspace.lots.map((value) => ({
          ...value,
          reviewed: input.selected_lot_ids.includes(value.lot_id),
        })),
      }
      return { reviewed_subject_ids: [a, partId], cursor: batch.cursor }
    }),
    prepare: vi.fn(async () => {
      workspace = { ...workspace, preparations: [preview] }
      return checked<Awaited<ReturnType<ManualClient['prepare']>>>('ManualPreparationResult', {
        status: 'prepared',
        preparation: preview,
      })
    }),
    approve: vi.fn(async () => {
      workspace = {
        ...workspace,
        preparations: [],
        runs: [run],
        lots: workspace.lots.map((value) =>
          value.lot_id === a
            ? {
                ...value,
                issues: [
                  {
                    code: 'original_contribution_already_approved',
                    message: 'Original approval retained',
                    lot_id: a,
                    run_id: runId,
                  },
                ],
              }
            : value,
        ),
      }
      return accepted
    }),
    run: vi.fn(async () => run),
    tree: vi.fn(async (id: string) => treeOf(previews, id)),
    start: vi.fn(async () => accepted),
    cancel: vi.fn(async () => accepted),
    recover: vi.fn(async () => accepted),
    attachRecordFiles: vi.fn(async () => accepted),
    stopRecordFiles: vi.fn(async () => accepted),
    recordByHand: vi.fn(async () => accepted),
  }
  return client
}

/** Reviews and prepares Packet A, since the server lists a preparation only for reviewed lots. */
async function prepareA(client: ManualClient) {
  const input = { expected_batch_revision: batch.revision, selected_lot_ids: [a] }
  await client.review(batchId, input, crypto.randomUUID())
  await client.prepare(batchId, input, crypto.randomUUID())
}

afterEach(() => {
  location.hash = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
  focusManager.setFocused(true)
})

test('a review confirmation survives the remount its new revision causes', async () => {
  const client = fakeClient()
  const user = userEvent.setup()
  const props = {
    batch,
    client,
    navigate: vi.fn(),
  }
  const view = render(<ManualWorkspace {...props} stage="review" />, {
    commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
  })
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  expect(await screen.findByText('Marked 1 lot reviewed')).toBeVisible()
  // Batch keys the workspace by revision, so the confirmed review's reload remounts it.
  view.rerender(<ManualWorkspace key="next-revision" {...props} stage="review" />)
  expect(screen.getByText('Marked 1 lot reviewed')).toBeVisible()
})

test('manual review and approval keep exact A-only scope, scalar text and server digest while leaving B outside', async () => {
  const client = fakeClient()
  const navigate = vi.fn()
  const user = userEvent.setup()
  const props = {
    batch,
    client,
    navigate,
  }
  const view = render(<ManualWorkspace {...props} stage="review" />, {
    cache: connectedCache(),
    commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
  })
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Show Packet A' }))
  expect(screen.getByText('Human count; do not merge packets.')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  expect(client.review).toHaveBeenCalledWith(
    batchId,
    { expected_batch_revision: '9007199254740993', selected_lot_ids: [a] },
    expect.any(String),
  )
  expect(await screen.findByText('Marked 1 lot reviewed')).toBeVisible()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Prepare exact selected effects' })).toBeEnabled(),
  )
  await user.click(screen.getByRole('button', { name: 'Prepare exact selected effects' }))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('approve', prep))
  view.rerender(<ManualWorkspace {...props} stage="approve" preparationId={prep} />)
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }),
    ).toBeEnabled(),
  )
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toBeChecked()
  expect(screen.getByText('Left out')).toBeVisible()
  const leftOut = screen.getByRole('link', { name: 'Review it' })
  expect(leftOut.closest('li')).toHaveTextContent('Packet B')
  expect(leftOut).toHaveAttribute('href', `#${batchId}/review/lots/${b}?filter=needs_review`)
  expect(screen.getByText('Packet A · 0.000001')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }))
  expect(client.approve).toHaveBeenCalledWith(
    {
      preparation_id: prep,
      expected_plan_sha256: 'a'.repeat(64),
      expected_review_fingerprint: 'b'.repeat(64),
      selected_lot_ids: [a],
      expected_target_revision: '3',
    },
    expect.any(String),
  )
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('results', runId))
})

test('changed capture never silently reviews unseen values; explicit reload is required', async () => {
  const client = fakeClient('9007199254740994')
  const reload = vi.fn(async () => undefined)
  const user = userEvent.setup()
  render(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn(async () => undefined), reload })}>
      <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />
    </BatchCommandsProvider>,
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeDisabled()
  expect(screen.getByText(/Your review display has not silently changed/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Load current saved choices' }))
  expect(reload).toHaveBeenCalledOnce()
  expect(client.review).not.toHaveBeenCalled()
})

test('unknown results retain uncertainty without create retry', async () => {
  const unknown: ManualRunDto = {
    ...run,
    state: 'recovery_required',
    effect_certainty: 'unknown',
    dispatch_state: 'finished',
    operations: [{ ...run.operations[0], certainty: 'unknown', remote_pk: '7101' }],
    attributed_stock_ids: ['7101'],
  }
  const command = vi.fn()
  render(
    <>
      <Results runs={[unknown]} busy={false} command={command} />
    </>,
  )
  expect(
    screen.getByText(
      /InvenTree may have made a change this round hasn’t confirmed, or the original physical owner/,
    ),
  ).toBeVisible()
  expect(screen.getByText(/Matched stock item 7101/)).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /resume|retry|queue supervised/i }),
  ).not.toBeInTheDocument()
  expect(command).not.toHaveBeenCalled()
})

/** A round whose location create lost its reply, with nothing working on it. */
const lostRound = (lost: Parameters<typeof lostAnswers>[0] = {}) =>
  ({
    ...run,
    capability: 'inventree-effects/2',
    state: 'recovery_required',
    dispatch_state: 'finished',
    part_outputs: [],
    supported_effects: [
      {
        operation_key: partId,
        part_subject_id: partId,
        kind: 'create_location',
        label: 'Create new stock location',
        dependencies: [],
        inputs: { name: 'Shelf 4', description: '', parent: '' },
        certainty: 'unknown',
        remote_pks: [],
        verification: null,
        recovery_action: null,
        effect_answers: lostAnswers(lost),
      },
    ],
  }) satisfies ManualRunDto

const showResults = (client: ManualClient) =>
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <ManualWorkspace batch={batch} client={client} navigate={vi.fn()} stage="results" />
    </RetainedPollIntervalContext.Provider>,
    {
      cache: connectedCache(),
      commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
    },
  )

test('an answer for a lost create goes to its run, and a refused one says what to do', async () => {
  const lost = lostRound()
  const client = fakeClient()
  const workspace = await client.workspace(batchId)
  vi.mocked(client.workspace).mockResolvedValue(
    checked<ManualWorkspaceDto>('ManualWorkspace', { ...workspace, runs: [lost] }),
  )
  vi.mocked(client.recover).mockRejectedValue(
    new IntakeRequestError(409, 'record_already_attributed'),
  )
  const user = userEvent.setup()
  showResults(client)
  expect(await screen.findByText(/Look there for the location “Shelf 4”/)).toBeVisible()
  await user.type(
    screen.getByRole('textbox', { name: 'ID or link of the location in InvenTree' }),
    '43',
  )
  await user.click(screen.getByRole('button', { name: 'Check it' }))
  expect(client.recover).toHaveBeenCalledWith(
    runId,
    {
      expected_run_revision: run.revision,
      effect_key: partId,
      answer: { kind: 'name_record', remote_pk: '43' },
    },
    expect.any(String),
  )
  expect(await screen.findByText(/That record is already the result of another step/)).toBeVisible()
})

test.each([
  ['right', 0, 3_000, false],
  ['right, after a failed read', 0, 13_000, true],
  ['an hour behind the server’s', -3_600_000, 61_000, false],
  ['an hour ahead of the server’s', 3_600_000, 11_000, false],
])(
  '“Nothing was made” opens on its own at its time, with a browser clock %s',
  async (_case, ahead, within, fails) => {
    const browserNow = Date.parse('2026-12-20T11:03:15.000Z')
    vi.useFakeTimers({ now: browserNow })

    const serverNow = () => Date.now() - ahead

    const from = browserNow - ahead + 105_000
    const client = fakeClient()
    const workspace = await client.workspace(batchId)
    vi.mocked(client.workspace).mockClear()
    let failing = fails
    vi.mocked(client.workspace).mockImplementation(async () => {
      if (failing && serverNow() >= from) {
        failing = false
        throw new Error('unavailable')
      }
      const lost = lostRound({
        not_made_from: new Date(from).toISOString(),
        not_made_ready: serverNow() >= from,
      })
      return checked<ManualWorkspaceDto>('ManualWorkspace', { ...workspace, runs: [lost] })
    })

    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

    const nothingMade = () => screen.getByRole('button', { name: 'Nothing was made' })

    showResults(client)
    await pass(104_000)
    expect(nothingMade()).toBeDisabled()
    await pass(1_000 + within)

    expect(nothingMade()).toBeEnabled()
    expect(failing).toBe(false)
    const reads = vi.mocked(client.workspace).mock.calls.length
    expect(reads).toBeLessThanOrEqual(13)
    await pass(600_000)
    expect(client.workspace).toHaveBeenCalledTimes(reads)
  },
)

/** Passes the two seconds between polls, on fake timers; with 0, only what is already due. */
const nextPoll = (ms = 2_000) => act(() => vi.advanceTimersByTimeAsync(ms))

test('Approve pins the requested preparation through poll ordering/removal and requires explicit replacement choice', async () => {
  const laterId = 'a0000000-0000-4000-8000-000000000002'
  const later: ManualPreviewDto = {
    ...preview,
    id: laterId,
    selected_lot_ids: [b],
    remaining_lot_ids: [a],
    effects: [
      {
        ...preview.effects[0],
        lot_id: b,
        lot_label: 'Packet B',
        quantity: '23',
        location_id: null,
        location_label: 'No location',
        contribution_key: batch.lots[1].contribution_key,
        barcode: `bi1:${source}:${batch.lots[1].contribution_key}`,
      },
    ],
  }
  const client = fakeClient(batch.revision, [preview, later])
  let preparations = [preview]
  vi.mocked(client.workspace).mockImplementation(async () =>
    checked<Awaited<ReturnType<ManualClient['workspace']>>>('ManualWorkspace', {
      batch_id: batchId,
      revision: batch.revision,
      supported: true,
      capability: 'owned-fake-effects/5',
      lots: [
        { lot_id: a, reviewed: true, issues: [] },
        { lot_id: b, reviewed: true, issues: [] },
      ],
      runs: [],
      preparations,
      preparations_truncated: false,
      cursor: batch.cursor,
    }),
  )
  const navigate = vi.fn()
  const props = {
    batch,
    client,
    navigate,
  }
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<ManualWorkspace {...props} stage="approve" preparationId={prep} />, {
    cache: connectedCache(),
    commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
  })
  await nextPoll(0)
  expect(screen.getByText('Packet A · 0.000001')).toBeVisible()
  preparations = [later, preview]
  // The picker appears once the poll lists a second preparation.
  await nextPoll()
  await user.click(picker('Prepared selection'))
  expect(listedOptions()).toEqual(['Packet B', 'Packet A'])
  await user.keyboard('{Escape}')
  expect(screen.getByText('Packet A · 0.000001')).toBeVisible()
  expect(screen.queryByText('Packet B · 23')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })).toBeEnabled()
  expect(navigate).not.toHaveBeenCalled()
  preparations = [later]
  await nextPoll()
  expect(screen.getByText(/This preparation can’t be approved here/)).toBeVisible()
  expect(screen.getByText('Packet A · 0.000001')).toBeVisible()
  expect(screen.queryByText('Packet B · 23')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })).toBeDisabled()
  await pickOption(user, 'Prepared selection', 'Packet B')
  expect(navigate).toHaveBeenCalledWith('approve', laterId)
  view.rerender(<ManualWorkspace {...props} stage="approve" preparationId={laterId} />)
  await nextPoll(0)
  expect(screen.getByText('Packet B · 23')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }))
  expect(client.approve).toHaveBeenCalledWith(
    expect.objectContaining({ preparation_id: laterId, selected_lot_ids: [b] }),
    expect.any(String),
  )
  view.unmount()
  render(<ManualWorkspace {...props} stage="approve" preparationId={prep} />)
  await nextPoll(0)
  expect(screen.getByText(/This preparation can’t be approved here/)).toBeVisible()
  expect(screen.queryByText('Packet B · 23')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Approve 0 lots and add to InvenTree' })).toBeDisabled()
})

test('a shortened list of preparations says so and how to approve an older one', async () => {
  const client = fakeClient()
  const read = await client.workspace(batchId)
  vi.mocked(client.workspace).mockResolvedValue({ ...read, preparations_truncated: true })

  render(<ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />)

  expect(
    await screen.findByText(/Changes lists only the most recent unapproved preparations/),
  ).toHaveTextContent('To approve an older one, prepare its lots again.')
})

test('poll failure retains the selected review and disables commands until a later verified read', async () => {
  const client = fakeClient()
  const retained = await client.workspace(batchId)
  let available = true
  vi.mocked(client.workspace).mockImplementation(async () => {
    if (!available) {
      throw new Error('owned_read_unavailable')
    }
    return retained
  })
  vi.mocked(client.workspace).mockClear()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />
    </BatchCommandsProvider>,
  )
  await nextPoll(0)
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeEnabled()
  available = false
  await nextPoll()
  expect(screen.getByText(/Showing the last retained snapshot/)).toBeVisible()
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeChecked()
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeDisabled()
  expect(client.workspace).toHaveBeenCalledTimes(2)

  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
  })
  expect(client.workspace).toHaveBeenCalledTimes(2)
  expect(client.review).not.toHaveBeenCalled()
  available = true
  await nextPoll()
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeEnabled()
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeChecked()
  expect(client.review).not.toHaveBeenCalled()
})

test.each([
  ['the remembered preparation when it is still current', [prep, 'newer'], prep],
  ['the newest preparation when the remembered one is gone', ['newer'], 'newer'],
])('bare Ready to add opens %s, replacing the history entry', async (_, ids, expected) => {
  const newerId = 'a0000000-0000-4000-8000-000000000002'

  const id = (value: string) => (value === 'newer' ? newerId : value)

  const client = fakeClient()
  vi.mocked(client.workspace).mockImplementation(async () =>
    checked<Awaited<ReturnType<ManualClient['workspace']>>>('ManualWorkspace', {
      batch_id: batchId,
      revision: batch.revision,
      supported: true,
      capability: 'owned-fake-effects/5',
      lots: [{ lot_id: a, reviewed: true, issues: [] }],
      runs: [],
      preparations: [...ids].reverse().map((value) => ({ ...preview, id: id(value) })),
      preparations_truncated: false,
      cursor: batch.cursor,
    }),
  )
  const navigate = vi.fn()
  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace
        batch={batch}
        client={client}
        navigate={navigate}
        stage="approve"
        rememberedPreparationId={prep}
      />
    </BatchCommandsProvider>,
  )

  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith('approve', id(expected), { replace: true }),
  )
  expect(navigate.mock.calls.every(([, value]) => value === id(expected))).toBe(true)
})

test('bare Ready to add waits for a fresh read before trusting a cached preparation', async () => {
  const newerId = 'a0000000-0000-4000-8000-000000000002'

  const workspace = (ids: string[]) =>
    checked<Awaited<ReturnType<ManualClient['workspace']>>>('ManualWorkspace', {
      batch_id: batchId,
      revision: batch.revision,
      supported: true,
      capability: 'owned-fake-effects/5',
      lots: [{ lot_id: a, reviewed: true, issues: [] }],
      runs: [],
      preparations: ids.map((id) => ({ ...preview, id })),
      preparations_truncated: false,
      cursor: batch.cursor,
    })

  const client = fakeClient()
  vi.mocked(client.workspace).mockImplementation(async () => workspace([newerId]))
  const cache = createServerQueryClient()
  // Cached from an earlier visit, before another client approved the remembered preparation.
  cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batch.id), workspace([newerId, prep]))
  const navigate = vi.fn()
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <BatchCommandsProvider
        value={batchCommands({
          edit: vi.fn(async () => undefined),
          reload: vi.fn(async () => undefined),
        })}
      >
        <ManualWorkspace
          batch={batch}
          client={client}
          navigate={navigate}
          stage="approve"
          rememberedPreparationId={prep}
        />
      </BatchCommandsProvider>
    </ServerStateProvider>,
  )

  await waitFor(() => expect(navigate).toHaveBeenCalledWith('approve', newerId, { replace: true }))
  expect(navigate).not.toHaveBeenCalledWith('approve', prep, { replace: true })
})

test('a failed first read does not let a cached preparation be chosen', async () => {
  const newerId = 'a0000000-0000-4000-8000-000000000002'

  const workspace = (ids: string[]) =>
    checked<Awaited<ReturnType<ManualClient['workspace']>>>('ManualWorkspace', {
      batch_id: batchId,
      revision: batch.revision,
      supported: true,
      capability: 'owned-fake-effects/5',
      lots: [{ lot_id: a, reviewed: true, issues: [] }],
      runs: [],
      preparations: ids.map((id) => ({ ...preview, id })),
      preparations_truncated: false,
      cursor: batch.cursor,
    })

  const client = fakeClient()
  let reads = 0
  vi.mocked(client.workspace).mockImplementation(async () => {
    reads += 1
    if (reads === 1) {
      throw new Error('read failed')
    }
    return workspace([newerId])
  })
  const cache = createServerQueryClient()
  // Cached from an earlier visit, before another client approved the remembered preparation.
  cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batch.id), workspace([newerId, prep]))
  const navigate = vi.fn()
  render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <BatchCommandsProvider
        value={batchCommands({
          edit: vi.fn(async () => undefined),
          reload: vi.fn(async () => undefined),
        })}
      >
        <ManualWorkspace
          batch={batch}
          client={client}
          navigate={navigate}
          stage="approve"
          rememberedPreparationId={prep}
        />
      </BatchCommandsProvider>
    </ServerStateProvider>,
  )

  await waitFor(() => expect(client.workspace).toHaveBeenCalledTimes(1))
  // Let the failure settle, so the cached list is all the workspace has.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batch.id) })
  })
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('approve', newerId, { replace: true }))
  expect(navigate).not.toHaveBeenCalledWith('approve', prep, { replace: true })
})

test('a paused offline read retains cached review but cannot authorize a command', async () => {
  const client = fakeClient()
  const cache = createServerQueryClient()
  cache.setDefaultOptions({
    queries: { ...cache.getDefaultOptions().queries, networkMode: 'online' },
  })
  const user = userEvent.setup()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />
    </BatchCommandsProvider>,
    { wrapper: Wrapper },
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await act(async () => {
    onlineManager.setOnline(false)
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batchId) })
  })
  await screen.findByText(/Showing the last retained snapshot/)
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeChecked()
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeDisabled()
  expect(client.workspace).toHaveBeenCalledTimes(1)
  expect(client.review).not.toHaveBeenCalled()
  await act(async () => {
    onlineManager.setOnline(true)
  })
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeEnabled(),
  )
  expect(client.workspace).toHaveBeenCalledTimes(2)
  expect(client.review).not.toHaveBeenCalled()
})

test('a failed status refresh does not relabel a confirmed review command as uncertain', async () => {
  const client = fakeClient()
  const snapshot = await client.workspace(batchId)
  let statusAvailable = true
  vi.mocked(client.workspace).mockImplementation(async () => {
    if (!statusAvailable) {
      throw new Error('owned_status_read_unavailable')
    }
    return snapshot
  })
  vi.mocked(client.review).mockImplementation(async () => {
    statusAvailable = false
    return { reviewed_subject_ids: [a, partId], cursor: batch.cursor }
  })
  const user = userEvent.setup()
  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />
    </BatchCommandsProvider>,
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await screen.findByText(/Showing the last retained snapshot/)
  expect(client.review).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Mark selected reviewed' })).toBeDisabled()
  expect(screen.queryByText(/command outcome is not confirmed/i)).not.toBeInTheDocument()
})

test.each([
  ['has not answered', () => new Promise<never>(() => undefined)],
  ['failed', () => Promise.reject(new Error('connection_unavailable'))],
])('approval waits while the connection read %s, and opens once it answers', async (_, read) => {
  const client = fakeClient()
  await prepareA(client)
  const cache = createServerQueryClient()
  void cache.prefetchQuery({ queryKey: connectionKey, queryFn: read })
  render(
    <ManualWorkspace
      batch={batch}
      client={client}
      stage="approve"
      preparationId={prep}
      navigate={vi.fn()}
    />,
    { cache },
  )
  // The tree lists every write, so only the unknown destination holds approval.
  await screen.findByRole('button', { name: 'Tree' })
  expect(screen.getByText(/Approval waits until the connection check says/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })).toBeDisabled()

  await cache.cancelQueries({ queryKey: connectionKey })
  act(() => {
    cache.setQueryData(connectionKey, connection)
  })
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }),
    ).toBeEnabled(),
  )
  expect(screen.queryByText(/Approval waits until/)).not.toBeInTheDocument()
})

test('a cached preparation remains visible but cannot be approved before the mounted read is verified', async () => {
  const client = fakeClient()
  const cache = connectedCache()
  await prepareA(client)
  const snapshot = await client.workspace(batchId)
  cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batchId), snapshot)
  let finish: ((value: ManualWorkspaceDto) => void) | undefined
  const mountedRead = new Promise<ManualWorkspaceDto>((resolve) => {
    finish = resolve
  })
  vi.mocked(client.workspace).mockReturnValue(mountedRead)

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace
        batch={batch}
        client={client}
        stage="approve"
        preparationId={prep}
        navigate={vi.fn()}
      />
    </BatchCommandsProvider>,
    { wrapper: Wrapper },
  )
  await screen.findByText('Packet A · 0.000001')
  // The wait is quiet: no banner appears in the page while the mounted read lands.
  expect(screen.queryByText(/Verifying/)).not.toBeInTheDocument()
  const approve = screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })
  expect(approve).toHaveAttribute('aria-disabled', 'true')
  expect(approve).toHaveAccessibleDescription('Updating…')
  await userEvent.click(approve)
  expect(client.approve).not.toHaveBeenCalled()
  const complete = finish
  if (!complete) {
    throw new Error('mounted_read_fixture_not_started')
  }
  await act(async () => {
    complete(snapshot)
  })
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()
  expect(client.approve).not.toHaveBeenCalled()
})

test('Added names a sent file from the batch’s files, which Ready to add doesn’t read', async () => {
  const file = photoEvidence(2, 'timers.pdf')
  const media = {
    snapshot: vi.fn(async () => ({
      batch_id: batchId,
      revision: '1',
      evidence: [file],
      groups: [],
      derivations: [],
    })),
  } as unknown as MediaClient

  const client = fakeClient()
  const workspace = await client.workspace(batchId)
  client.workspace = async () => ({
    ...workspace,
    runs: [
      {
        ...run,
        supported_effects: [
          {
            operation_key: partId,
            part_subject_id: partId,
            kind: 'part_attachment',
            label: 'Attach “Datasheet” to the Part',
            dependencies: [],
            inputs: { version_id: file.versions[0].id, destination_key: 'existing:29' },
            certainty: 'none',
            remote_pks: [],
            verification: null,
            recovery_action: null,
          },
        ],
      },
    ],
  })

  const at = (stage: 'approve' | 'results') => (
    <ApiClientsProvider value={{ media }}>
      <ManualWorkspace batch={batch} client={client} stage={stage} navigate={vi.fn()} />
    </ApiClientsProvider>
  )

  const { rerender } = render(at('approve'))
  await screen.findByRole('heading', { name: 'Ready to add' })
  expect(media.snapshot).not.toHaveBeenCalled()

  rerender(at('results'))
  expect(await screen.findByText('Attach “Datasheet” to the Part: timers.pdf')).toBeInTheDocument()
  expect(screen.getByText('Part 100 Ω resistor', { exact: false })).toBeInTheDocument()
})

test('an unavailable pinned approval round never substitutes another retained round', () => {
  const command = vi.fn()
  render(<Results runs={[run]} focusedRunId="unavailable" busy={false} command={command} />)
  expect(screen.getByRole('status')).toHaveTextContent('no other has been put in its place')
  expect(screen.queryByRole('button', { name: 'Queue supervised apply' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Show every round' })).toHaveAttribute(
    'href',
    `#${batchId}/changes/added`,
  )
  expect(command).not.toHaveBeenCalled()
})

const UNUSABLE_FROM_AN_EARLIER_ROUND = [
  {
    code: 'prior_part_unconfirmed',
    message:
      'A new Part from an earlier round can’t be used for these lots as it stands. Changes › Added shows what happened to it; to go on, choose another Part for its lots in Review › Lots.',
  },
  {
    code: 'prior_part_spec_changed',
    message:
      'An earlier round used a new Part these lots need, and that Part has been edited since. Changes › Added shows what was sent for it; to go on, change it back in Review › Records, or choose another Part for its lots in Review › Lots.',
  },
  {
    code: 'prior_record_unconfirmed',
    message:
      'A new record from an earlier round can’t be used for these lots as it stands. Changes › Added shows what happened to it. If it is a location or supplier, choose or draft another in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
  },
  {
    code: 'prior_record_spec_changed',
    message:
      'An earlier round used the draft of a new record these lots need, and that draft has been edited since. Changes › Added shows what it was sent as. If it is a location or supplier, change the draft back or choose another in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
  },
  {
    code: 'claim_name_changed',
    message:
      'You said an earlier round made nothing for a new Part or record these lots need, and it has been renamed or moved since. If that answer was wrong, InvenTree would have both. Change it back, or choose another for these lots: a Part in Review › Records, a location or supplier in Capture › Batch settings. If it is any other record, prepare the lots again to see which draft to change.',
  },
]
for (const { code, message } of UNUSABLE_FROM_AN_EARLIER_ROUND) {
  test(`a preparation refused with ${code} says where to look and what to change`, async () => {
    const client = fakeClient()
    vi.mocked(client.prepare).mockRejectedValue(new IntakeRequestError(409, code))
    const navigate = vi.fn()
    const user = userEvent.setup()
    render(<ManualWorkspace batch={batch} client={client} navigate={navigate} stage="review" />, {
      commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
    })
    await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
    await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Prepare exact selected effects' })).toBeEnabled(),
    )
    await user.click(screen.getByRole('button', { name: 'Prepare exact selected effects' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(navigate).not.toHaveBeenCalled()
  })
}

test.each([
  [500, 'internal_error', 'The command outcome is not confirmed.'],
  // An agent's flag raised after this page's read.
  [409, 'warning_unresolved', 'The command was not accepted.'],
  [409, 'stored_data_damaged', 'so this attempt saved nothing'],
])('a command answered %i %s says “%s”', async (status, code, message) => {
  const client = fakeClient()
  const user = userEvent.setup()
  render(<ManualWorkspace batch={batch} client={client} navigate={vi.fn()} stage="review" />)
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  vi.mocked(client.review).mockRejectedValue(new IntakeRequestError(status, code))
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
})

test('a refused answer reads Processing again, and discarding it takes the current context', async () => {
  const user = userEvent.setup()

  const reading = (revision: string) =>
    checked<ProcessingSnapshotDto>('ProcessingSnapshot', {
      ...processingSnapshot,
      batch_id: batchId,
      capture_revision: revision,
      jobs: processingSnapshot.jobs.map((job) => ({
        ...job,
        subject_id: a,
        questions: job.questions.map((question) => ({ ...question, subject_id: a })),
      })),
    })

  const moved = String(BigInt(batch.revision) + 1n)
  const processing = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(reading(batch.revision)),
  }
  processing.answer.mockImplementationOnce(() => {
    processing.read.mockResolvedValue(reading(moved))
    return Promise.reject(new IntakeRequestError(412, 'revision_conflict'))
  })
  render(
    <ManualWorkspace batch={batch} client={fakeClient()} navigate={vi.fn()} stage="review" />,
    {
      clients: { processing },
    },
  )
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  await user.click(await screen.findByRole('button', { name: 'Answer here' }))

  const form = () => screen.getByRole('form', { name: 'Pinned application question' })

  await user.type(within(form()).getByLabelText('Quantity'), '9')
  await user.click(within(form()).getByRole('button', { name: 'Send answer' }))
  expect(await within(form()).findByText(/Its saved context changed/)).toBeVisible()
  expect(within(form()).getByLabelText('Quantity')).toHaveValue('9')

  await user.click(within(form()).getByRole('button', { name: 'Discard unsaved answer' }))
  // The form follows the moved revision, so a new draft isn't behind it.
  await user.type(within(form()).getByLabelText('Quantity'), '12')
  expect(within(form()).queryByText(/Its saved context changed/)).toBeNull()
})

test('a command refused for access says so and doesn’t wait for a read', async () => {
  const client = fakeClient()
  const user = userEvent.setup()
  render(<ManualWorkspace batch={batch} client={client} navigate={vi.fn()} stage="review" />)
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  vi.mocked(client.review).mockRejectedValue(new IntakeRequestError(401, 'sign_in_required'))
  vi.mocked(client.workspace).mockReturnValue(new Promise(() => undefined))
  const review = screen.getByRole('button', { name: 'Mark selected reviewed' })
  await user.click(review)
  expect(await screen.findByRole('alert')).toHaveTextContent('Your session has ended')
  await waitFor(() => expect(review).toBeEnabled())
})

test('a paged issue about a draft opens that draft', async () => {
  const read = vi.fn(async (): Promise<PreparationIssuePageDto> => ({
    kind: 'details',
    issues: catalogueIssues,
    next: null,
  }))
  render(<PreparationIssues pageId="page" batch={catalogueBatch} read={read} />)
  const [memory, link] = await screen.findAllByRole('listitem')
  expect(within(memory).getByRole('link', { name: 'Open draft' })).toHaveAttribute(
    'href',
    expect.stringContaining(`/review/records/category/draft`),
  )
  expect(link).toHaveTextContent('The link is Supply voltage in EPROM. Open draft')
})

test('a selected lot that becomes approved is neither counted nor sent', async () => {
  const client = fakeClient()
  const user = userEvent.setup()
  render(<ManualWorkspace batch={batch} client={client} navigate={vi.fn()} stage="review" />, {
    commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
  })
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet B' }))
  const read = vi.mocked(client.workspace).getMockImplementation()!
  vi.mocked(client.workspace).mockImplementation(async (...args) => {
    const current = await read(...args)
    return {
      ...current,
      lots: current.lots.map((value) =>
        value.lot_id === a
          ? {
              ...value,
              issues: [
                {
                  code: 'original_contribution_already_approved',
                  message: 'Original approval retained',
                  lot_id: a,
                  run_id: runId,
                },
              ],
            }
          : value,
      ),
    } as never
  })
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Prepare exact selected effects' })).toBeEnabled(),
  )
  expect(screen.getByText('1 selected')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Prepare exact selected effects' }))
  await waitFor(() => expect(client.prepare).toHaveBeenCalled())
  expect(vi.mocked(client.prepare).mock.calls[0][1].selected_lot_ids).toEqual([b])
})

test('a selected lot that becomes approved no longer blocks the tenth selection', async () => {
  const ids = Array.from(
    { length: 11 },
    (_, index) => `31000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  )
  const many = {
    ...batch,
    lots: ids.map((id, index) => ({
      ...batch.lots[1],
      id,
      label: `Bag ${index + 1}`,
      contribution_key: `71000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    })),
    notes: [],
  } as CaptureSnapshotDto
  const client = fakeClient()
  const read = vi.mocked(client.workspace).getMockImplementation()!
  let approved = false
  vi.mocked(client.workspace).mockImplementation(async (...args) => {
    const current = await read(...args)
    return {
      ...current,
      lots: ids.map((id) => ({
        lot_id: id,
        reviewed: false,
        issues:
          approved && id === ids[0]
            ? [
                {
                  code: 'original_contribution_already_approved',
                  message: 'Original approval retained',
                  lot_id: id,
                  run_id: runId,
                },
              ]
            : [],
      })),
    } as never
  })
  const user = userEvent.setup()
  render(<ManualWorkspace batch={many} client={client} navigate={vi.fn()} stage="review" />, {
    commands: { edit: vi.fn(async () => undefined), reload: vi.fn(async () => undefined) },
  })
  for (let index = 0; index < 10; index += 1) {
    await user.click(await screen.findByRole('checkbox', { name: `Select Bag ${index + 1}` }))
  }
  expect(screen.getByText('10 selected')).toBeVisible()
  await user.click(screen.getByRole('checkbox', { name: 'Select Bag 11' }))
  expect(screen.getByRole('checkbox', { name: 'Select Bag 11' })).not.toBeChecked()
  approved = true
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await waitFor(() => expect(screen.getByText('9 selected')).toBeVisible())
  await user.click(screen.getByRole('checkbox', { name: 'Select Bag 11' }))
  expect(screen.getByRole('checkbox', { name: 'Select Bag 11' })).toBeChecked()
  expect(screen.getByText('10 selected')).toBeVisible()
})

test('Review reopened from cache says “Updating…” quietly, then its commands become available', async () => {
  const client = fakeClient()
  const cache = createServerQueryClient()
  const cached = await client.workspace(batchId)
  cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batchId), cached)
  let finish: ((value: ManualWorkspaceDto) => void) | undefined
  vi.mocked(client.workspace).mockReturnValueOnce(
    new Promise<ManualWorkspaceDto>((resolve) => {
      finish = resolve
    }),
  )
  const user = userEvent.setup()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <BatchCommandsProvider
      value={batchCommands({
        edit: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
      })}
    >
      <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />
    </BatchCommandsProvider>,
    { wrapper: Wrapper },
  )
  // The cached page shows at once, with no banner in its flow.
  expect(screen.queryByText(/Verifying/)).not.toBeInTheDocument()
  const mark = screen.getByRole('button', { name: 'Mark selected reviewed' })
  expect(mark).toHaveAttribute('aria-disabled', 'true')
  expect(mark).toHaveAccessibleDescription('Updating…')
  act(() => mark.focus())
  expect(mark).toHaveFocus()
  await user.click(mark)
  expect(client.review).not.toHaveBeenCalled()

  await act(async () => {
    finish!(cached)
  })
  await waitFor(() => expect(mark).not.toHaveAttribute('aria-disabled'))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  expect(mark).toBeEnabled()

  // A later background refresh keeps the command available.
  vi.mocked(client.workspace).mockReturnValueOnce(new Promise(() => undefined))
  act(() => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batchId) })
  })
  await waitFor(() => expect(client.workspace).toHaveBeenCalledTimes(3))
  expect(mark).toBeEnabled()
  expect(mark).not.toHaveAttribute('aria-disabled')
})

test('blocked preparation loads each lot’s reason and additional issues on demand', async () => {
  const pages: Record<string, PreparationIssuePageDto> = {
    summary: {
      kind: 'groups',
      groups: [{ lot_id: a, code: 'stale_fill', count: 2, details: 'first' }],
      next: null,
    },
    first: {
      kind: 'details',
      issues: [{ lot_id: a, run_id: null, code: 'stale_fill', message: 'First fill changed' }],
      next: 'second',
    },
    second: {
      kind: 'details',
      issues: [{ lot_id: a, run_id: null, code: 'stale_fill', message: 'Second fill changed' }],
      next: null,
    },
  }
  const read = vi.fn(async (id: string) => pages[id])
  const user = userEvent.setup()
  render(<PreparationIssues pageId="summary" batch={batch} read={read} />)
  const reason = await screen.findByRole('button', { name: 'Packet A · stale fill (2)' })
  expect(read.mock.calls.flat()).toEqual(['summary'])
  await user.click(reason)
  expect(await screen.findByText('First fill changed')).toBeVisible()
  expect(read.mock.calls.flat()).toEqual(['summary', 'first'])
  await user.click(screen.getByRole('button', { name: 'Show more issues' }))
  expect(await screen.findByText('Second fill changed')).toBeVisible()
  await user.click(reason)
  expect(screen.queryByText('Second fill changed')).toBeNull()
})

/** Holds the next read of the workspace; the returned function answers it as the fake then would. */
function holdNextRead(client: ManualClient) {
  const answer = vi.mocked(client.workspace).getMockImplementation()!
  const held = deferred<ManualWorkspaceDto>()
  vi.mocked(client.workspace).mockReturnValueOnce(held.promise)

  return async (change: Partial<ManualWorkspaceDto> = {}) => {
    const read = await answer(batchId)
    await act(async () => held.resolve({ ...read, ...change }))
  }
}

test('Changes reopened from cache says each command is updating until its own read lands', async () => {
  const client = fakeClient()
  await prepareA(client)
  const cache = connectedCache()
  const key = serverQueryKey(fixtureScope, 'manual', batchId)
  cache.setQueryData(key, await client.workspace(batchId))
  const landPreparations = holdNextRead(client)
  const user = userEvent.setup()
  const props = { batch, client, navigate: vi.fn() }

  const view = render(<ManualWorkspace {...props} stage="approve" preparationId={prep} />, {
    cache,
  })
  const approve = await screen.findByRole('button', { name: 'Approve 1 lot and add to InvenTree' })
  await waitFor(() => expect(approve).toHaveAccessibleDescription('Updating…'))
  expect(approve).toHaveAttribute('aria-disabled', 'true')
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.click(approve)
  expect(client.approve).not.toHaveBeenCalled()
  await landPreparations()
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()
  view.unmount()

  await client.approve(
    {
      preparation_id: prep,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: [a],
      expected_target_revision: preview.target_revision,
    },
    crypto.randomUUID(),
  )
  cache.setQueryData(key, await client.workspace(batchId))
  const landRounds = holdNextRead(client)
  render(<ManualWorkspace {...props} stage="results" runId={runId} />, { cache })
  const queue = await screen.findByRole('button', { name: 'Queue supervised apply' })
  expect(queue).toHaveAccessibleDescription('Updating…')
  act(() => queue.focus())
  await user.keyboard('{Enter}')
  expect(client.start).not.toHaveBeenCalled()
  await landRounds()
  await waitFor(() => expect(queue).not.toHaveAttribute('aria-disabled'))
  expect(queue).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(client.start).toHaveBeenCalledTimes(1)
})

test('a new preparation and its round are not called unavailable before the list is read again', async () => {
  const client = fakeClient()
  await client.review(
    batchId,
    { expected_batch_revision: batch.revision, selected_lot_ids: [a] },
    crypto.randomUUID(),
  )
  const user = userEvent.setup()
  const navigate = vi.fn()
  const props = { batch, client, navigate }
  const view = render(<ManualWorkspace {...props} stage="approve" />, { cache: connectedCache() })
  const show = await screen.findByRole('button', { name: 'Show what will change' })
  await waitFor(() => expect(show).not.toHaveAttribute('aria-disabled'))

  const landPreparation = holdNextRead(client)
  await user.click(show)
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('approve', prep))
  view.rerender(<ManualWorkspace {...props} stage="approve" preparationId={prep} />)
  expect(screen.getByText('Packet A · 0.000001')).toBeVisible()
  expect(screen.queryByText(/This preparation can’t be approved here/)).not.toBeInTheDocument()
  await landPreparation()
  const approve = screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()

  const landRound = holdNextRead(client)
  await user.click(approve)
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('results', runId))
  view.rerender(<ManualWorkspace {...props} stage="results" runId={runId} />)
  expect(screen.getByText('Loading')).toBeInTheDocument()
  expect(screen.queryByText(/Nothing has been added to InvenTree/)).not.toBeInTheDocument()
  expect(screen.queryByText('Pending changes')).not.toBeInTheDocument()
  expect(screen.queryByText(/That approval round is unavailable/)).not.toBeInTheDocument()
  await landRound()
  expect(await screen.findByRole('button', { name: 'Queue supervised apply' })).toBeEnabled()
  expect(screen.queryByText('Loading')).not.toBeInTheDocument()
})

test('a round or preparation the list still lacks once read is called unavailable', async () => {
  const client = fakeClient()
  const cache = connectedCache()
  cache.setQueryData(
    serverQueryKey(fixtureScope, 'manual', batchId),
    await client.workspace(batchId),
  )
  const land = holdNextRead(client)
  const props = { batch, client, navigate: vi.fn() }
  const view = render(<ManualWorkspace {...props} stage="results" runId={runId} />, { cache })
  expect(screen.queryByText(/That approval round is unavailable/)).not.toBeInTheDocument()
  await land()
  expect(await screen.findByText(/That approval round is unavailable/)).toBeVisible()

  view.rerender(<ManualWorkspace {...props} stage="approve" preparationId={prep} />)
  expect(screen.getByText(/This preparation can’t be approved here/)).toBeVisible()
})

test('Review opened over an older cached read waits for its own before naming another client', async () => {
  const client = fakeClient()
  const cache = connectedCache()
  const older = { ...(await client.workspace(batchId)), revision: '9007199254740992' }
  cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batchId), older)
  const land = holdNextRead(client)
  const view = render(
    <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />,
    { cache },
  )
  expect(screen.queryByText(/Saved capture changed in another client/)).not.toBeInTheDocument()
  await land()
  const mark = screen.getByRole('button', { name: 'Mark selected reviewed' })
  await waitFor(() => expect(mark).not.toHaveAttribute('aria-disabled'))
  expect(screen.queryByText(/Saved capture changed in another client/)).not.toBeInTheDocument()
  view.unmount()

  // A read that lands at another revision is a change made elsewhere.
  const landNewer = holdNextRead(client)
  render(<ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} />)
  await landNewer({ revision: '9007199254740994' })
  expect(await screen.findByText(/Saved capture changed in another client/)).toBeVisible()
})

test('a warning the list has earned stays when a later read fails', async () => {
  const client = fakeClient('9007199254740994')
  const cache = connectedCache()
  render(
    <ManualWorkspace
      batch={batch}
      client={client}
      stage="results"
      runId={runId}
      navigate={vi.fn()}
    />,
    { cache },
  )
  expect(await screen.findByText(/That approval round is unavailable/)).toBeVisible()
  expect(screen.getByText(/Saved capture changed in another client/)).toBeVisible()

  vi.mocked(client.workspace).mockRejectedValueOnce(new Error('offline'))
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batchId) })
  })
  expect(await screen.findByText(/Status unavailable/)).toBeVisible()
  expect(screen.getByText(/That approval round is unavailable/)).toBeVisible()
  expect(screen.getByText(/Saved capture changed in another client/)).toBeVisible()
  expect(screen.queryByText('Loading')).not.toBeInTheDocument()
})

test('an approved round is neither loading nor called unavailable when the read after it fails', async () => {
  const client = fakeClient()
  await prepareA(client)
  const user = userEvent.setup()
  const props = { batch, client, navigate: vi.fn() }
  const view = render(<ManualWorkspace {...props} stage="approve" preparationId={prep} />, {
    cache: connectedCache(),
  })
  const approve = await screen.findByRole('button', { name: 'Approve 1 lot and add to InvenTree' })
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()
  vi.mocked(client.workspace).mockRejectedValueOnce(new Error('offline'))
  await user.click(approve)
  view.rerender(<ManualWorkspace {...props} stage="results" runId={runId} />)
  expect(await screen.findByText(/Status unavailable/)).toBeVisible()
  expect(screen.queryByText('Loading')).not.toBeInTheDocument()
  expect(screen.queryByText(/That approval round is unavailable/)).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Refresh retained state' }))
  expect(await screen.findByRole('button', { name: 'Queue supervised apply' })).toBeEnabled()
})

test('Approve says it is updating even when the cached list is from before its preparation', async () => {
  const client = fakeClient()
  const cache = connectedCache()
  const older = await client.workspace(batchId)
  await prepareA(client)
  const props = { batch, client, navigate: vi.fn() }
  render(<ManualWorkspace {...props} stage="approve" preparationId={prep} />, {
    cache,
  })
  const name = 'Approve 1 lot and add to InvenTree'
  const approve = await screen.findByRole('button', { name })
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()

  // A cache write is not a read, so the page waits for its own again.
  const land = holdNextRead(client)
  act(() => {
    cache.setQueryData(serverQueryKey(fixtureScope, 'manual', batchId), {
      ...older,
      lots: older.lots.map((lot) => ({ ...lot, reviewed: lot.lot_id === a })),
    })
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batchId) })
  })
  await waitFor(() => expect(approve).toHaveAccessibleDescription('Updating…'))
  await land()
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'))
  expect(approve).toBeEnabled()
})

test('a batch drawn from the cache names no other client while its own read is to land', async () => {
  const client = fakeClient('9007199254740994')
  render(
    <ManualWorkspace batch={batch} client={client} stage="review" navigate={vi.fn()} displayOnly />,
  )
  expect(await screen.findByRole('checkbox', { name: 'Select Packet A' })).toBeInTheDocument()
  expect(screen.queryByText(/Saved capture changed in another client/)).not.toBeInTheDocument()
})
