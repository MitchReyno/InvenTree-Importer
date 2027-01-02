import { imageSizes } from '@invimport/contracts/media'
import { sessionList } from '#/test/agent-sessions'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { expect, test, vi } from 'vitest'
import {
  validate,
  type CaptureEvidenceObservationDto,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
} from '@invimport/contracts'
import { captureLot, captureNote } from '@invimport/contracts/testing'
import type { ProcessingClient } from '#/processing/types'
import { IntakeRequestError } from '@invimport/contracts/client'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { Batch } from '#/components/batches/Batch'
import type { Client } from '#/capture/client'
import type { MediaClient } from '#/media/types'
import { ApiClientsProvider, RetainedPollIntervalContext } from '#/context'
import {
  a,
  batch,
  batchId,
  installOperatorReviewTest,
  lot,
  manualClient,
  operatorClient,
  operatorLot,
  operatorReview,
  savedRevision,
  workspace,
} from '#/test/operator-review'

installOperatorReviewTest()

test('Batch keeps an autosaved instruction draft after a foreign revision and recovers only explicitly', async () => {
  history.replaceState(null, '', `#${batchId}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockRejectedValue(new IntakeRequestError(412, 'revision_conflict'))

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const input = await screen.findByLabelText('Custom instructions')
  await user.type(input, 'Retain instructions')
  await waitFor(() => expect(operator.instruct).toHaveBeenCalledOnce())
  expect(vi.mocked(operator.instruct).mock.calls[0][1]).toEqual({
    expected_revision: batch.revision,
    group_id: null,
    base: '',
    text: 'Retain instructions',
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('another change was saved first')
  expect(input).toHaveValue('Retain instructions')
  await user.type(input, ' still')
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(operator.instruct).toHaveBeenCalledOnce()
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  vi.mocked(client.read).mockResolvedValue({ ...batch, revision: '13' })
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() => expect(savedRevision('Batch settings')).toBe('13'))
  expect(screen.getByLabelText('Custom instructions')).toHaveValue('')
  expect(operator.instruct).toHaveBeenCalledOnce()
})

test('a polled operator projection at a newer revision keeps the instruction draft until explicit reload', async () => {
  history.replaceState(null, '', `#${batchId}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockImplementation(() => new Promise(() => undefined))

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const input = await screen.findByLabelText('Custom instructions')
  await user.type(input, 'Retain instructions')
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  vi.mocked(client.read).mockResolvedValue({ ...batch, revision: '13' })
  await act(async () => {
    cache.setQueryData(serverQueryKey(fixtureScope, 'operator-review', batchId), {
      ...operatorReview,
      revision: '13',
    })
  })
  expect(input).toHaveValue('Retain instructions')
  const reload = await screen.findByRole('button', {
    name: 'Discard local edits and load saved values',
  })
  await user.click(reload)
  await waitFor(() => expect(screen.getByLabelText('Custom instructions')).toHaveValue(''))
})

test('a lot the lead session forms waits behind a dirty Review draft, then appears once clean', async () => {
  const e = '30000000-0000-4000-8000-000000000007'
  history.replaceState(null, '', `#${batchId}/review/lots/${a}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  const manual = manualClient()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots/${a}`}
        client={client}
        manual={manual}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  const next = {
    capture: {
      ...batch,
      revision: '13',
      lots: [
        ...batch.lots,
        {
          ...lot(e, 'LED reel', '70000000-0000-4000-8000-000000000013', null),
          origin: 'agent' as const,
          agent_session_id: '80000000-0000-4000-8000-000000000008',
        },
      ],
    },
    operator: {
      ...operatorReview,
      revision: '13',
      lots: [...operatorReview.lots, operatorLot(e, 'LED reel', {})],
    },
  }

  const publish = async () => {
    vi.mocked(client.read).mockResolvedValue(next.capture)
    vi.mocked(operator.read).mockResolvedValue(next.operator)
    // The server's manual workspace follows the batch revision, as on a real refetch.
    vi.mocked(manual.workspace).mockResolvedValue({ ...workspace, revision: '13' })
    // A live refetch: the tracked GETs read the newer revision, which verifies it.
    await act(async () => {
      await cache.refetchQueries({
        queryKey: serverQueryKey(fixtureScope, 'operator-review', batchId),
      })
      await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
    })
  }

  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')
  await publish()
  // The draft keeps its revision: no live lot, and the input is untouched.
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('123')
  expect(screen.queryByRole('checkbox', { name: 'Select LED reel' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  const row = await screen.findByRole('checkbox', { name: 'Select LED reel' })
  expect(row.closest('li, div')?.parentElement).toHaveTextContent('＋New')
  // A live update must not leave Review read-only.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit lot values' })).toBeEnabled())
})

test('saved values that can’t be read name the unsaved lot change, and Discard drops only it', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots/${a}`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots/${a}`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')

  // The saved batch can't be read now, while its review has moved on.
  vi.mocked(client.read).mockRejectedValue(new Error('server_unreachable'))
  vi.mocked(operator.read).mockResolvedValue({ ...operatorReview, revision: '13' })
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
  })
  const notice = (await screen.findByText(/Couldn’t load the latest values/)).closest(
    '[role="status"]',
  )!
  expect(notice).toHaveTextContent(
    'Couldn’t load the latest values. Your unsaved changes to Packet A · quantity are kept.',
  )
  expect(within(notice as HTMLElement).getByRole('button', { name: 'Try now' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /Discard local edits/ })).not.toBeInTheDocument()
  // The batch's operator review banner, with its Discard, waits behind the notice.
  expect(screen.queryByText(/review can’t be read right now/)).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  // A read that works now is not adopted under the draft, though the notice clears.
  const newer = { ...batch, revision: '13', title: 'Operator review fixture, newer' }
  vi.mocked(client.read).mockResolvedValue(newer)
  await user.click(within(notice as HTMLElement).getByRole('button', { name: 'Try now' }))
  await waitFor(() =>
    expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument(),
  )
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('123')
  // The header names the newest read; a save still goes to the batch the draft was made on.
  expect(screen.getByRole('heading', { name: newer.title })).toBeInTheDocument()
  expect(screen.getByText(/changed since you started editing/)).toBeVisible()

  // It fails again; Discard drops exactly the named change, then the latest read is adopted.
  vi.mocked(client.read).mockRejectedValue(new Error('server_unreachable'))
  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  vi.mocked(client.read).mockResolvedValue(newer)
  await user.click(await screen.findByRole('button', { name: 'Discard my changes' }))
  expect(await screen.findByRole('heading', { name: newer.title })).toBeInTheDocument()
  expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument()
})

test('a failed delivery of saved instructions keeps its retry after the save reloads Processing', async () => {
  history.replaceState(null, '', `#${batchId}/processing/overview`)
  const cache = createServerQueryClient()
  const user = userEvent.setup()
  let current = batch
  const client = { read: vi.fn(async () => current), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  vi.mocked(operator.instruct).mockImplementation(async () => {
    current = { ...batch, revision: '13' }
    return { ...operatorReview, revision: '13' }
  })
  const processing = {
    read: vi.fn(async () => ({
      batch_id: batchId,
      capture_revision: current.revision,
      runner_status: 'fixture_only',
      cursor: batch.cursor,
      jobs: [],
    })),
  } as unknown as ProcessingClient
  const deliverInstructions = vi
    .fn<(batchId: string) => Promise<{ sessions: number; woken: number }>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ sessions: 2, woken: 1 })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <RetainedPollIntervalContext.Provider value={false}>
        <ServerStateProvider scope={fixtureScope} client={cache}>
          {children}
        </ServerStateProvider>
      </RetainedPollIntervalContext.Provider>
    )
  }

  render(
    <ApiClientsProvider
      value={{
        operator,
        processing,
        agents: {
          sessions: vi.fn(async () => sessionList()),
          settings: vi.fn(async () => ({
            revision: '1',
            selection: null,
            session_concurrency: 1,
          })) as never,
          deliverInstructions,
        },
      }}
    >
      <Batch
        id={batchId}
        route={`${batchId}/processing/overview`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const field = await screen.findByLabelText('Instructions for the whole batch')
  await waitFor(() => expect(field).toBeEnabled())
  await user.type(field, 'Keep packets apart.')
  await user.click(screen.getByRole('button', { name: 'Save instructions' }))
  await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(/Saved, but the agents could not be told yet/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Send to the agents again' }))
  expect(deliverInstructions).toHaveBeenCalledTimes(2)
  expect(
    await screen.findByText('Sent to 2 sessions; 1 finished one is woken to apply it.'),
  ).toBeVisible()
})

/** The size of each crystal photo. */
const crystalSize = { width: 9, height: 9 }

const crystal: CaptureEvidenceObservationDto = {
  id: '90000000-0000-4000-8000-000000000001',
  evidence_version_id: '90000000-0000-4000-8000-000000000002',
  page: 1,
  region: {
    kind: 'pixels',
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    source_width: crystalSize.width,
    source_height: crystalSize.height,
  },
  readings: { markings: ['16 MHz crystal'] },
  visible_count: null,
  status: 'active',
  supersedes_observation_id: null,
  origin: 'agent',
  agent_session_id: '90000000-0000-4000-8000-000000000003',
  operator_edited: false,
  revision: '12',
  lot_id: a,
  suggested_lot_ids: [],
}

/**
 * One photo for each of these versions. A `deleted` one comes after them, listed apart, as
 * `projectMediaSnapshot` and `projectRemoved` in `intake-server/src/media/projection.ts` do.
 */
function crystalPhotos(
  versions: string[],
  { revision = '9', deleted }: { revision?: string; deleted?: string } = {},
): MediaSnapshotDto {
  const position = versions.length
  const files: MediaSnapshotDto = {
    batch_id: batchId,
    revision,
    groups: [],
    evidence: versions.map((id, n) =>
      photoEvidence(n + 1, `Label ${n + 1}`, {
        linked_subject_ids: [a],
        versions: [
          photoVersion(n + 1, n + 1, {
            id,
            pages: [
              {
                page: 1,
                ...crystalSize,
                sizes: imageSizes(crystalSize.width, crystalSize.height),
                preview_id: mediaId(n + 0x200),
              },
            ],
          }),
        ],
      }),
    ),
    ...(deleted
      ? {
          removed: [
            {
              id: mediaId(position + 1),
              label: `Label ${position + 1}`,
              preview_id: mediaId(position + 0x200),
              removed_revision: revision,
              removed_at: batch.updated_at,
              position,
              removed_versions: [{ id: deleted, kind: 'original', media_type: 'image/jpeg' }],
            },
          ],
        }
      : {}),
    attachments: [],
    derivations: [],
  }
  validate('MediaSnapshot', files)

  return files
}

interface RegionChange {
  /** How far the batch has moved on: a photo restored is an event and no edit. */
  edits?: number
  events?: number
  /** When the last edit was made. */
  at?: string
  lots?: CaptureSnapshotDto['lots']
  notes?: CaptureSnapshotDto['notes']
}

/** The batch with these regions, each on its lot. `sets` counts the regions that joined or left. */
function withRegions(
  regions: CaptureEvidenceObservationDto[],
  sets: Record<string, number>,
  change: RegionChange = {},
): CaptureSnapshotDto {
  const { edits = 0, events = edits, at = batch.updated_at } = change
  const { lots = batch.lots, notes = batch.notes } = change
  const snapshot: CaptureSnapshotDto = {
    ...batch,
    revision: String(Number(batch.revision) + edits),
    updated_at: at,
    cursor: { ...batch.cursor, sequence: String(Number(batch.cursor.sequence) + events) },
    notes,
    lots: lots.map((each) => ({
      ...each,
      evidence_observation_ids: regions.filter((r) => r.lot_id === each.id).map((r) => r.id),
      observation_set_version: each.id in sets ? String(sets[each.id]) : null,
    })),
    evidence_observations: regions,
  }
  validate('CaptureSnapshot', snapshot)

  return snapshot
}

const crystalMedia = (): MediaClient => ({
  removalImpact: vi.fn(),
  snapshot: vi.fn(async () => crystalPhotos([crystal.evidence_version_id])),
  edit: vi.fn(),
  upload: vi.fn(),
})

test('Batch sends the region move for a new lot at the revision that made the lot', async () => {
  const e = '30000000-0000-4000-8000-000000000007'
  // An agent's region is in an operator's lot only once the operator accepts it, which edits it.
  const region = { ...crystal, operator_edited: true }
  const label = '16 MHz crystal'
  const madeAt = '2026-11-02T12:05:00.000Z'
  const lots = [...batch.lots, captureLot({ id: e, label, formed_at: madeAt })]
  const note = captureNote({
    subject_id: e,
    text: `Made from region “${label}”.`,
    actor_id: batch.actor_id,
    created_at: madeAt,
  })
  const notes = [...batch.notes, note]
  const made = withRegions([region], { [a]: 1 }, { edits: 1, lots, notes, at: madeAt })
  const placed = { ...region, lot_id: e, revision: '14' }
  const filled = withRegions(
    [placed],
    { [a]: 2, [e]: 1 },
    { edits: 2, lots, notes, at: '2026-11-02T12:05:01.000Z' },
  )
  history.replaceState(null, '', `#${batchId}/review/map`)
  const user = userEvent.setup()
  const client = {
    read: vi.fn(async () => withRegions([region], { [a]: 1 })),
    edit: vi.fn(async (_id: string, request: { change: { kind: string } }) =>
      request.change.kind === 'add_lot' ? made : filled,
    ),
  } as unknown as Client
  const media = crystalMedia()
  render(
    <ApiClientsProvider value={{ media }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/map`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
  )
  await user.click(
    await screen.findByRole('button', { name: 'New lot from region: 16 MHz crystal' }),
  )
  await waitFor(() => expect(client.edit).toHaveBeenCalledTimes(2))
  const [added, moved] = vi.mocked(client.edit).mock.calls
  expect(added[1]).toEqual({
    expected_revision: '12',
    change: {
      kind: 'add_lot',
      label: '16 MHz crystal',
      note: 'Made from region “16 MHz crystal”.',
      part_subject_id: null,
    },
  })
  expect(moved[1]).toEqual({
    expected_revision: '13',
    change: {
      kind: 'observation_move',
      observation_id: region.id,
      lot_id: e,
      shown: { lot_id: region.lot_id, group: [region.id] },
    },
  })
  await waitFor(() =>
    expect(screen.getByRole('list', { name: 'Regions of Label 1' })).toHaveTextContent(
      '16 MHz crystal → supports 16 MHz crystal',
    ),
  )
})

test('a move refused because another photo was restored shows that region, and can be chosen again', async () => {
  // `markSameItem`: both regions of a mark count as edited.
  const first = { ...crystal, operator_edited: true }
  const again = {
    ...first,
    id: '90000000-0000-4000-8000-000000000006',
    evidence_version_id: '90000000-0000-4000-8000-000000000007',
    readings: { markings: ['Crystal again'] },
    same_item_as: crystal.id,
  }

  const hidden = withRegions([first], { [a]: 2 })
  // Restoring a photo raises the batch's event sequence, and not its revision.
  const restored = withRegions([first, again], { [a]: 2 }, { events: 1 })
  // The two are then in different lots, so the mark ends.
  const { same_item_as: _mark, ...unmarked } = again
  const taken = { ...first, lot_id: null, revision: '13' }
  const at = '2026-11-02T12:05:00.000Z'
  const moved = withRegions([taken, unmarked], { [a]: 3 }, { edits: 1, events: 2, at })
  history.replaceState(null, '', `#${batchId}/review/map`)
  const user = userEvent.setup()
  const client = {
    read: vi.fn(async () => restored).mockResolvedValueOnce(hidden),
    edit: vi
      .fn(async () => moved)
      .mockRejectedValueOnce(new IntakeRequestError(409, 'region_changed')),
  } as unknown as Client
  const media = crystalMedia()
  const deleted = again.evidence_version_id
  vi.mocked(media.snapshot).mockResolvedValue(
    crystalPhotos([crystal.evidence_version_id], { deleted }),
  )
  const cache = createServerQueryClient()
  render(
    <ApiClientsProvider value={{ media }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/map`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    {
      wrapper: ({ children }) => (
        <ServerStateProvider scope={fixtureScope} client={cache}>
          {children}
        </ServerStateProvider>
      ),
    },
  )

  const move = async () => {
    await pickOption(user, 'Move 16 MHz crystal to', 'No lot')
    await user.click(screen.getByRole('button', { name: 'Move 16 MHz crystal' }))
  }

  await screen.findByRole('combobox', { name: 'Move 16 MHz crystal to' })
  await move()

  expect(await screen.findByText(/A region changed after you chose/)).toBeVisible()
  expect(await screen.findByText(/^16 MHz crystal changed after you chose/)).toBeVisible()
  // The restored photo is not on the Map yet, so neither is the mark a move would end.
  expect(screen.getByRole('combobox', { name: 'Move 16 MHz crystal to' })).toBeDisabled()
  const both = [crystal.evidence_version_id, again.evidence_version_id]
  // Restoring raises the media revision.
  vi.mocked(media.snapshot).mockResolvedValue(crystalPhotos(both, { revision: '10' }))
  await act(() =>
    cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'media', batchId) }),
  )
  expect(await screen.findByRole('combobox', { name: 'Move Crystal again to' })).toBeVisible()
  await move()
  const shown = vi
    .mocked(client.edit)
    .mock.calls.map(([, { change }]) => change.kind === 'observation_move' && change.shown.group)
  expect(shown).toEqual([[crystal.id], [crystal.id, again.id]])
  await waitFor(() =>
    expect(screen.getByRole('list', { name: 'Regions of Label 1' })).toHaveTextContent(
      '16 MHz crystal → no lot',
    ),
  )
  expect(screen.queryByText(/same item as/)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('Review shows no unavailable banner while the operator review is first read, only once that read fails', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots`)
  const client = { read: vi.fn(async () => batch), edit: vi.fn() } as unknown as Client
  const operator = operatorClient()
  let failRead: ((reason: unknown) => void) | undefined
  vi.mocked(operator.read).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        failRead = reject
      }),
  )
  render(
    <ApiClientsProvider value={{ operator }}>
      <Batch
        id={batchId}
        route={`${batchId}/review/lots`}
        client={client}
        manual={manualClient()}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
  )
  const mark = await screen.findByRole('button', { name: 'Mark selected reviewed' })
  // The batch's operator review banner, with its Discard, waits behind the notice.
  expect(screen.queryByText(/review can’t be read right now/)).not.toBeInTheDocument()
  expect(mark).toHaveAttribute('aria-disabled', 'true')
  expect(mark).toHaveAccessibleDescription('Updating…')

  await act(async () => failRead!(new Error('offline')))
  expect(
    await screen.findByText(/Commands wait until the batch’s latest review is loaded/),
  ).toBeVisible()
})
