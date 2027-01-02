import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { imageSizes } from '@invimport/contracts/media'
import { listedOptions, pickOption, picker, pickerText, searchAndPick } from '#/test/picker'
import { validate, type CaptureSnapshotDto, type MediaSnapshotDto } from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import { fixtureScope, render } from '#/test/render'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import type { MediaClient } from '#/media/types'
import type { ProcessingClient } from '#/processing/types'
import { ReviewMapStage } from './ReviewMapStage'
import { ApiClientsProvider, BatchCommandsProvider, RetainedPollIntervalContext } from '#/context'
import { batchCommands } from '#/test/batch-commands'

const lot = (id: string, label: string) => ({ id, label, part_subject_id: null })

const batch = {
  ...EMPTY_CAPTURE,
  id: 'b0000000-0000-4000-8000-000000000001',
  revision: '4',
  archived: false,
  lots: [lot('a', 'Packet A')],
  parts: [],
} as unknown as CaptureSnapshotDto

const snapshot = {
  batch_id: batch.id,
  revision: '9',
  groups: [],
  evidence: [
    { id: 'f1', label: 'Front label', linked_subject_ids: ['a'] },
    { id: 'f2', label: 'Stray photo', linked_subject_ids: [] },
  ],
  attachments: [],
  derivations: [],
} as unknown as MediaSnapshotDto

function media(): MediaClient {
  return {
    removalImpact: vi.fn(),
    snapshot: vi.fn(async () => snapshot),
    edit: vi.fn(async () => snapshot),
    upload: vi.fn(),
  }
}

describe('ReviewMapStage', () => {
  it('keeps a pending Tell Examine send through the map finishing loading', async () => {
    const user = userEvent.setup()

    let loaded: (value: MediaSnapshotDto) => void = () => {}

    let sent: (value: unknown) => void = () => {}

    const client = {
      ...media(),
      snapshot: vi.fn(() => new Promise<MediaSnapshotDto>((resolve) => (loaded = resolve))),
    }
    const chat = vi.fn(() => new Promise((resolve) => (sent = resolve)))
    const processing = {
      read: vi.fn(async () => ({
        jobs: [
          {
            id: 'lead',
            attempt_id: 'lead-attempt',
            stage: 'examine',
            subject_id: null,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat,
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ media: client, processing }}>
        <BatchCommandsProvider
          value={batchCommands({
            edit: vi.fn(async () => true),
            reload: vi.fn(async () => undefined),
          })}
        >
          <ReviewMapStage
            standing="current"
            batch={batch}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    const field = await screen.findByLabelText('Instruction for Examine')
    await user.type(field, 'The two reels are one lot')
    await user.click(screen.getByRole('button', { name: 'Tell Examine' }))
    loaded(snapshot)
    await screen.findByRole('heading', { name: 'How photos became lots' })
    expect(screen.getByRole('button', { name: 'Tell Examine' })).toBeDisabled()
    sent({ id: 'inbox-1' })
    await waitFor(() => expect(screen.getByLabelText('Instruction for Examine')).toHaveValue(''))
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('numbers the evidence and puts Tell Examine inside the Lots column', async () => {
    const processing = {
      read: vi.fn(async () => ({
        jobs: [
          {
            id: 'lead',
            attempt_id: 'lead-attempt',
            stage: 'examine',
            subject_id: null,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(),
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ media: media(), processing }}>
        <BatchCommandsProvider
          value={batchCommands({
            edit: vi.fn(async () => true),
            reload: vi.fn(async () => undefined),
          })}
        >
          <ReviewMapStage
            standing="current"
            batch={batch}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    const lots = await screen.findByRole('region', { name: 'Lots' })
    expect(await within(lots).findByLabelText('Instruction for Examine')).toBeVisible()
    const files = within(screen.getByRole('region', { name: 'Evidence' })).getAllByRole('listitem')
    expect(files[0]).toHaveTextContent(/^1/)
    expect(files[1]).toHaveTextContent(/^2/)
  })

  it('links a file to a lot at the media revision it read', async () => {
    const user = userEvent.setup()
    const client = media()
    render(
      <ApiClientsProvider value={{ media: client }}>
        <BatchCommandsProvider
          value={batchCommands({
            edit: vi.fn(async () => true),
            reload: vi.fn(async () => undefined),
          })}
        >
          <ReviewMapStage
            standing="current"
            batch={batch}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    const stray = await screen.findByRole('listitem', { name: /Stray photo/ })
    await pickOption(user, 'Link Stray photo to a lot', 'Packet A', stray)
    await user.click(within(stray).getByRole('button', { name: 'Link' }))

    await waitFor(() =>
      expect(client.edit).toHaveBeenCalledWith(
        batch.id,
        {
          expected_revision: '9',
          change: { kind: 'link', evidence_id: 'f2', subject_id: 'a', linked: true },
        },
        expect.any(String),
      ),
    )
  })

  it('makes a lot from an unused file, then links the file once the lot exists', async () => {
    const user = userEvent.setup()
    const client = media()
    const withLot = {
      ...batch,
      revision: '5',
      lots: [...batch.lots, lot('n', 'Stray photo')],
    } as unknown as CaptureSnapshotDto
    // Batch resolves the accepted snapshot, which holds the new lot's id.
    const edit = vi.fn(async () => withLot)
    const props = {
      retiredLotIds: new Set<string>(),
      onDirtyChange: vi.fn(),
    }
    render(<ReviewMapStage standing="current" batch={batch} {...props} />, {
      commands: { edit, reload: vi.fn(async () => undefined) },
      clients: { media: client },
    })
    await user.click(await screen.findByRole('button', { name: 'New lot from this: Stray photo' }))

    expect(edit).toHaveBeenCalledWith({
      kind: 'add_lot',
      label: 'Stray photo',
      note: 'Made from evidence “Stray photo”.',
      part_subject_id: null,
    })
    await waitFor(() =>
      expect(client.edit).toHaveBeenCalledWith(
        batch.id,
        {
          expected_revision: '9',
          change: { kind: 'link', evidence_id: 'f2', subject_id: 'n', linked: true },
        },
        expect.any(String),
      ),
    )
    expect(client.edit).toHaveBeenCalledOnce()
  })

  it('links a new lot’s file even when an equal media read lands while the lot is saved', async () => {
    const client = media()
    const withLot = {
      ...batch,
      revision: '5',
      lots: [...batch.lots, lot('n', 'Stray photo')],
    } as unknown as CaptureSnapshotDto
    const saving = deferred<CaptureSnapshotDto>()
    const edit = vi.fn(() => saving.promise)
    const cache = createServerQueryClient()
    render(
      <ReviewMapStage
        standing="current"
        batch={batch}
        retiredLotIds={new Set()}
        onDirtyChange={vi.fn()}
      />,
      {
        cache,
        commands: { edit, reload: vi.fn(async () => undefined) },
        clients: { media: client },
      },
    )
    const make = await screen.findByRole('button', { name: 'New lot from this: Stray photo' })
    await waitFor(() => expect(make).toBeEnabled())
    fireEvent.click(make)
    await waitFor(() => expect(edit).toHaveBeenCalledOnce())

    // Another read of the same media lands while the lot is being saved.
    await act(async () => {
      await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'media', batch.id) })
    })
    await act(async () => {
      saving.resolve(withLot)
      await saving.promise
    })
    await waitFor(() =>
      expect(client.edit).toHaveBeenCalledWith(
        batch.id,
        {
          expected_revision: '9',
          change: { kind: 'link', evidence_id: 'f2', subject_id: 'n', linked: true },
        },
        expect.any(String),
      ),
    )
    expect(screen.queryByText(/its file is not linked/)).not.toBeInTheDocument()
  })

  it('leaves a new lot’s file unlinked, and says so, when only a receipt is cached by then', async () => {
    const client = media()
    const withLot = {
      ...batch,
      revision: '5',
      lots: [...batch.lots, lot('n', 'Stray photo')],
    } as unknown as CaptureSnapshotDto
    const saving = deferred<CaptureSnapshotDto>()
    const cache = createServerQueryClient()
    render(
      <ReviewMapStage
        standing="current"
        batch={batch}
        retiredLotIds={new Set()}
        onDirtyChange={vi.fn()}
      />,
      {
        cache,
        commands: { edit: vi.fn(() => saving.promise), reload: vi.fn(async () => undefined) },
        clients: { media: client },
      },
    )
    const make = await screen.findByRole('button', { name: 'New lot from this: Stray photo' })
    await waitFor(() => expect(make).toBeEnabled())
    fireEvent.click(make)

    // A cache write replaces the read while the lot is saved: it is not a read of the media.
    act(() => {
      cache.setQueryData(serverQueryKey(fixtureScope, 'media', batch.id), snapshot)
    })
    vi.mocked(client.snapshot).mockReturnValue(new Promise(() => undefined))
    await act(async () => {
      saving.resolve(withLot)
      await saving.promise
    })
    expect(await screen.findByText(/its file is not linked/)).toBeVisible()
    expect(client.edit).not.toHaveBeenCalled()
  })

  it('sends no link when the new lot was not saved', async () => {
    const user = userEvent.setup()
    const client = media()
    const edit = vi.fn(async () => false as const)
    render(
      <ReviewMapStage
        standing="current"
        batch={batch}
        retiredLotIds={new Set()}
        onDirtyChange={vi.fn()}
      />,
      {
        commands: { edit, reload: vi.fn(async () => undefined) },
        clients: { media: client },
      },
    )
    await user.click(await screen.findByRole('button', { name: 'New lot from this: Stray photo' }))
    await waitFor(() => expect(edit).toHaveBeenCalledOnce())
    expect(client.edit).not.toHaveBeenCalled()
  })

  it('says the file still needs linking when the save does not return the new lot', async () => {
    const user = userEvent.setup()
    const client = media()
    const edit = vi.fn(async () => true)
    render(
      <ReviewMapStage
        standing="current"
        batch={batch}
        retiredLotIds={new Set()}
        onDirtyChange={vi.fn()}
      />,
      {
        commands: { edit, reload: vi.fn(async () => undefined) },
        clients: { media: client },
      },
    )
    await user.click(await screen.findByRole('button', { name: 'New lot from this: Stray photo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The lot was made, but its file was not linked. Link it from the Map.',
    )
    expect(client.edit).not.toHaveBeenCalled()
  })

  const regioned = {
    ...batch,
    lots: [lot('a', 'Packet A'), lot('b', 'Packet B')],
    evidence_observations: [
      {
        id: 'o1',
        evidence_version_id: 'v1',
        page: 1,
        region: {
          kind: 'pixels',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          source_width: 9,
          source_height: 9,
        },
        readings: { markings: ['1N4148'] },
        visible_count: null,
        status: 'active',
        supersedes_observation_id: null,
        origin: 'agent',
        agent_session_id: 's1',
        operator_edited: false,
        revision: '1',
        lot_id: 'a',
        suggested_lot_ids: [],
      },
    ],
  } as unknown as CaptureSnapshotDto

  const versioned = () => ({
    ...media(),
    snapshot: vi.fn(
      async () =>
        ({
          ...snapshot,
          evidence: snapshot.evidence.map((item) =>
            item.id === 'f1'
              ? {
                  ...item,
                  versions: [
                    {
                      id: 'v1',
                      evidence_id: 'f1',
                      kind: 'original',
                      state: 'ready',
                      pages: [
                        {
                          page: 1,
                          width: 900,
                          height: 600,
                          sizes: imageSizes(900, 600),
                          preview_id: 'd0000000-0000-4000-8000-000000000001',
                        },
                      ],
                    },
                  ],
                }
              : item,
          ),
        }) as unknown as MediaSnapshotDto,
    ),
  })

  it('moves a region to another lot', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const view = render(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({ edit, reload: vi.fn(async () => undefined) })}
        >
          <ReviewMapStage
            standing="current"
            batch={regioned}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await screen.findByRole('combobox', { name: 'Move 1N4148 to' })
    await searchAndPick(user, 'Move 1N4148 to', 'packet b', 'Packet B')
    await user.click(screen.getByRole('button', { name: 'Move 1N4148' }))
    expect(edit).toHaveBeenCalledWith(
      {
        kind: 'observation_move',
        observation_id: 'o1',
        lot_id: 'b',
        shown: { lot_id: 'a', group: ['o1'] },
      },
      undefined,
    )
    // Once refreshed into Packet B, B is no longer a destination, so Move cannot send it again.
    const moved = {
      ...regioned,
      revision: '5',
      evidence_observations: regioned.evidence_observations.map((item) =>
        item.id === 'o1' ? { ...item, lot_id: 'b' } : item,
      ),
    } as CaptureSnapshotDto
    view.rerender(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({ edit, reload: vi.fn(async () => undefined) })}
        >
          <ReviewMapStage
            standing="current"
            batch={moved}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    expect(pickerText('Move 1N4148 to')).toBe('Move to a lot…')
    expect(screen.getByRole('button', { name: 'Move 1N4148' })).toBeDisabled()
  })

  it('marks a region as the same item as another of its lot, counts it once and clears the mark', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const first = regioned.evidence_observations[0]
    const twoViews = {
      ...regioned,
      evidence_observations: [
        { ...first, visible_count: 200 },
        {
          ...first,
          id: 'o2',
          readings: { markings: ['Bag again'] },
          visible_count: 200,
        },
        { ...first, id: 'o3', readings: { markings: ['Other'] }, lot_id: 'b' },
      ],
    } as unknown as CaptureSnapshotDto
    const props = {
      retiredLotIds: new Set<string>(),
      onDirtyChange: vi.fn(),
    }
    const view = render(<ReviewMapStage standing="current" batch={twoViews} {...props} />, {
      commands: { edit, reload: vi.fn(async () => undefined) },
      clients: { media: versioned() },
    })
    const packetA = await screen.findByRole('listitem', { name: 'Packet A' })
    expect(packetA).toHaveTextContent('400 counted')

    await user.click(picker('Bag again is the same item as'))
    // Only regions of the same lot are offered.
    expect(listedOptions().some((name) => name?.includes('Other'))).toBe(false)
    expect(listedOptions()).toHaveLength(2)
    await user.click(within(screen.getByRole('listbox')).getAllByRole('option')[1])
    await user.click(screen.getByRole('button', { name: 'Mark Bag again as the same item' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'observation_same_item',
      observation_id: 'o2',
      same_as: 'o1',
      shown: { lot_id: 'a', group: ['o2'] },
      same_as_shown: { lot_id: 'a', group: ['o1'] },
    })

    const marked = {
      ...twoViews,
      revision: '5',
      evidence_observations: twoViews.evidence_observations.map((item) =>
        // `markSameItem` marks both as edited.
        item.lot_id === 'a'
          ? { ...item, operator_edited: true, ...(item.id === 'o2' ? { same_item_as: 'o1' } : {}) }
          : item,
      ),
    } as CaptureSnapshotDto
    view.rerender(<ReviewMapStage standing="current" batch={marked} {...props} />)
    expect(screen.getByRole('listitem', { name: 'Packet A' })).toHaveTextContent(
      '200 counted · 1 seen twice',
    )
    expect(screen.getByRole('list', { name: /Regions of/ })).toHaveTextContent(
      'Bag again · same item as 1N4148',
    )
    await user.click(screen.getByRole('button', { name: 'Bag again is not the same item' }))
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'observation_same_item',
      observation_id: 'o2',
      same_as: null,
      shown: { lot_id: 'a', group: ['o1', 'o2'] },
      same_as_shown: null,
    })
  })

  /**
   * `regioned` with these regions in place of its own, as a later read of the batch. `changedAt` is
   * the batch revision that last moved a region, marked it, or marked another the same as it.
   * `markSameItem` in evidence-observations.service.ts marks both regions of a pair as edited.
   */
  const read = (
    revision: string,
    regions: { id: string; name: string; lot: string; sameAs?: string; changedAt?: string }[],
  ) => {
    const [first] = regioned.evidence_observations
    return {
      ...regioned,
      revision,
      lots: [lot('a', 'Packet A'), lot('b', 'Packet B'), lot('c', 'Packet C')],
      evidence_observations: regions.map(({ id, name, lot: lotId, sameAs, changedAt = '1' }) => ({
        ...first,
        id,
        revision: changedAt,
        readings: { markings: [name] },
        lot_id: lotId,
        operator_edited:
          changedAt !== '1' || Boolean(sameAs) || regions.some((other) => other.sameAs === id),
        ...(sameAs ? { same_item_as: sameAs } : {}),
      })),
    } as unknown as CaptureSnapshotDto
  }

  function showMap(shown: CaptureSnapshotDto, edit: (...args: never[]) => Promise<unknown>) {
    const props = { retiredLotIds: new Set<string>(), onDirtyChange: vi.fn() }
    const view = render(<ReviewMapStage standing="current" batch={shown} {...props} />, {
      commands: { edit: edit as never, reload: vi.fn(async () => undefined) },
      clients: { media: versioned() },
    })
    return (next: CaptureSnapshotDto, retired: string[] = []) =>
      view.rerender(
        <ReviewMapStage
          standing="current"
          batch={next}
          {...props}
          retiredLotIds={new Set(retired)}
        />,
      )
  }

  it('drops a chosen lot once another client moves the region, and says so', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const show = showMap(read('8', [{ id: 'o1', name: 'Bag', lot: 'a' }]), edit)
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
    show(read('9', [{ id: 'o1', name: 'Bag', lot: 'c', changedAt: '9' }]))

    await user.click(screen.getByRole('button', { name: 'Move Bag' }))
    expect(edit).not.toHaveBeenCalled()
    expect(screen.getByText('Bag changed after you chose. Choose again.')).toBeVisible()
  })

  it('drops a chosen lot once another client marks the region the same item', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const regions = [
      { id: 'o1', name: 'Bag', lot: 'a' },
      { id: 'o2', name: 'Again', lot: 'a' },
    ]
    const show = showMap(read('8', regions), edit)
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
    show(
      read('9', [
        { ...regions[0], changedAt: '9' },
        { ...regions[1], sameAs: 'o1', changedAt: '9' },
      ]),
    )

    await user.click(screen.getByRole('button', { name: 'Move Bag' }))
    expect(edit).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the region',
      [
        { id: 'o3', sameAs: 'o1', changedAt: '9' },
        { id: 'o1', changedAt: '9' },
      ],
    ],
    [
      'the chosen region',
      [
        { id: 'o3', sameAs: 'o2', changedAt: '9' },
        { id: 'o2', changedAt: '9' },
      ],
    ],
  ])('drops a chosen same item once another client groups %s', async (_which, marks) => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const regions = [
      { id: 'o1', name: 'Bag', lot: 'a' },
      { id: 'o2', name: 'Again', lot: 'a' },
      { id: 'o3', name: 'Third', lot: 'a' },
    ]
    const show = showMap(read('8', regions), edit)
    await screen.findByRole('combobox', { name: 'Bag is the same item as' })
    await searchAndPick(user, 'Bag is the same item as', 'again', /Again/)
    show(
      read(
        '9',
        regions.map((item) => ({ ...item, ...marks.find((mark) => mark.id === item.id) })),
      ),
    )

    await user.click(screen.getByRole('button', { name: 'Mark Bag as the same item' }))
    expect(edit).not.toHaveBeenCalled()
  })

  it('says nothing changed once a move whose answer was lost shows as saved', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => false)
    const show = showMap(read('8', [{ id: 'o1', name: 'Bag', lot: 'a' }]), edit)
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
    await user.click(screen.getByRole('button', { name: 'Move Bag' }))
    show(read('9', [{ id: 'o1', name: 'Bag', lot: 'b', changedAt: '9' }]))

    expect(screen.queryByText(/changed after you chose/)).toBeNull()
    // A later move by someone else is not about the choice that was saved.
    show(read('10', [{ id: 'o1', name: 'Bag', lot: 'c', changedAt: '10' }]))
    expect(screen.queryByText(/changed after you chose/)).toBeNull()
  })

  const [bag, again] = [
    { id: 'o1', name: 'Bag', lot: 'a' },
    { id: 'o2', name: 'Again', lot: 'a' },
  ]
  const grouped = [bag, { ...again, sameAs: 'o1' }]

  it.each([
    {
      does: 'move',
      before: [bag],
      press: async (user: ReturnType<typeof userEvent.setup>) => {
        await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
        await user.click(screen.getByRole('button', { name: 'Move Bag' }))
      },
      after: [{ ...bag, lot: 'b' }],
      says: 'could not be moved',
    },
    {
      does: 'same-item mark',
      before: [bag, again],
      press: async (user: ReturnType<typeof userEvent.setup>) => {
        await searchAndPick(user, 'Again is the same item as', 'bag', /Bag/)
        await user.click(screen.getByRole('button', { name: 'Mark Again as the same item' }))
      },
      after: grouped,
      says: 'could not be marked',
    },
    {
      does: 'removed mark',
      before: grouped,
      press: (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: 'Again is not the same item' })),
      after: [bag, again],
      says: 'could not be marked',
    },
  ])(
    'stops saying a $does failed once the batch shows it',
    async ({ before, press, after, says }) => {
      const user = userEvent.setup()
      const show = showMap(
        read('8', before),
        vi.fn(async () => false),
      )
      await screen.findByRole('combobox', { name: 'Move Bag to' })
      await press(user)
      expect(await screen.findByRole('alert')).toHaveTextContent(says)

      // A read that doesn't show it leaves the alert.
      show(read('9', before))
      expect(screen.getByRole('alert')).toHaveTextContent(says)
      show(read('10', after))
      expect(screen.queryByRole('alert')).toBeNull()
      // Undone by someone later, which is no failure of the operator's command.
      show(read('11', before))
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it('says nothing of a move that fails after the batch showed it, wherever the region is by then', async () => {
    const user = userEvent.setup()
    const reply = deferred<boolean>()
    const show = showMap(
      read('8', [bag]),
      vi.fn(() => reply.promise),
    )
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
    await user.click(screen.getByRole('button', { name: 'Move Bag' }))
    show(read('9', [{ ...bag, lot: 'b', changedAt: '9' }]))
    show(read('10', [{ ...bag, lot: 'c', changedAt: '10' }]))

    await act(async () => reply.resolve(false))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps saying a mark was not removed when only the photo it names is deleted', async () => {
    const user = userEvent.setup()
    const third = { id: 'o3', name: 'Third', lot: 'a' }
    const show = showMap(
      read('8', [...grouped, { ...third, sameAs: 'o1' }]),
      vi.fn(async () => false),
    )
    await user.click(await screen.findByRole('button', { name: 'Again is not the same item' }))
    await screen.findByRole('alert')

    // The group is now shown under this region, and then it alone is left to show.
    show(read('8', [again, { ...third, sameAs: 'o2' }]))
    expect(screen.getByRole('alert')).toHaveTextContent('could not be marked')
    show(read('8', [again]))
    expect(screen.getByRole('alert')).toHaveTextContent('could not be marked')
    show(read('9', [again, third]))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says on both regions of a pair, and to each control that moves or parts one, what it is the same item as', async () => {
    showMap(
      read('8', [...grouped, { id: 'o3', name: 'Third', lot: 'a' }]),
      vi.fn(async () => true),
    )
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    for (const [name, other] of [
      ['Bag', 'Again'],
      ['Again', 'Bag'],
    ]) {
      for (const control of [
        picker(`Move ${name} to`),
        screen.getByRole('button', { name: `New lot from region: ${name}` }),
      ]) {
        expect(control).toHaveAccessibleDescription(
          expect.stringContaining(`same item as ${other}`),
        )
      }
    }
    expect(
      screen.getByRole('button', { name: 'Again is not the same item' }),
    ).toHaveAccessibleDescription(expect.stringContaining('same item as Bag'))
    expect(picker('Move Third to')).not.toHaveAccessibleDescription(
      expect.stringContaining('same item as'),
    )
  })

  it('tells apart two pairs that read the same', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    showMap(
      read('8', [
        { id: 'o1', name: 'Bag', lot: 'a' },
        { id: 'o2', name: 'Bag', lot: 'a', sameAs: 'o1' },
        { id: 'o3', name: 'Bag', lot: 'a' },
        { id: 'o4', name: 'Bag', lot: 'a', sameAs: 'o3' },
      ]),
      edit,
    )
    await screen.findByRole('combobox', { name: 'Move Bag (1) to' })
    for (const [name, other] of [
      ['Bag (1)', 'Bag (2)'],
      ['Bag (4)', 'Bag (3)'],
    ]) {
      expect(picker(`Move ${name} to`)).toHaveAccessibleDescription(
        expect.stringContaining(`same item as ${other}`),
      )
    }
    await searchAndPick(user, 'Move Bag (4) to', 'packet b', 'Packet B')
    await user.click(screen.getByRole('button', { name: 'Move Bag (4)' }))
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({
        observation_id: 'o4',
        shown: { lot_id: 'a', group: ['o3', 'o4'] },
      }),
      undefined,
    )
    // The number only tells regions apart, so a lot made from one doesn't take it.
    await user.click(screen.getByRole('button', { name: 'New lot from region: Bag (1)' }))
    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add_lot', label: 'Bag' }))
  })

  it('says which mark finishing a new lot’s move ends, and waits until all of it is drawn', async () => {
    const user = userEvent.setup()
    const pair = [
      { id: 'o1', name: 'Bag', lot: 'a' },
      { id: 'o2', name: 'Again', lot: 'a', sameAs: 'o1' },
    ]
    const before = read('8', pair)

    const withLot = (next: CaptureSnapshotDto) => ({
      ...next,
      lots: [...next.lots, lot('n', 'Bag')],
    })

    const edit = vi.fn(async (change: { kind: string }) =>
      change.kind === 'observation_move' ? false : withLot(before),
    )
    const show = showMap(before, edit)
    await user.click(await screen.findByRole('button', { name: 'New lot from region: Bag' }))
    const finish = await screen.findByRole('button', { name: 'Move Bag into lot Bag' })
    expect(finish).toHaveAccessibleDescription('Same item as Again. Moving it ends that.')
    expect(finish).toBeEnabled()

    // The other one is on a photo the media read doesn't have yet.
    const apart = withLot(before)
    show({
      ...apart,
      evidence_observations: apart.evidence_observations.map((item) =>
        item.id === 'o2' ? { ...item, evidence_version_id: 'v-restored' } : item,
      ),
    } as CaptureSnapshotDto)
    expect(screen.getByRole('button', { name: 'Move Bag into lot Bag' })).toBeDisabled()
  })

  it('offers no change to a region while one it is the same item as is not drawn', async () => {
    const edit = vi.fn(async () => true)
    const show = showMap(read('8', [bag, again]), edit)
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    // Another client restored a photo, and the media read that gives it has not landed.
    const restored = read('8', [bag, again, { id: 'o3', name: 'Third', lot: 'a', sameAs: 'o1' }])
    show({
      ...restored,
      evidence_observations: restored.evidence_observations.map((item) =>
        item.id === 'o3' ? { ...item, evidence_version_id: 'restored' } : item,
      ),
    })

    expect(picker('Move Bag to')).toBeDisabled()
    expect(picker('Bag is the same item as')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'New lot from region: Bag' })).toBeDisabled()
    expect(picker('Move Again to')).toBeEnabled()
    // Bag was the only region it could be marked with.
    expect(screen.queryByRole('combobox', { name: 'Again is the same item as' })).toBeNull()
  })

  it('lets a new lot’s unfinished move be dismissed once that lot is retired', async () => {
    const user = userEvent.setup()
    const start = read('8', [{ id: 'o1', name: 'Bag', lot: 'a' }])
    const lots = [...start.lots, lot('n', 'Bag') as never]
    const edit = vi.fn(async (change: { kind: string }) =>
      change.kind === 'observation_move' ? false : { ...start, revision: '9', lots },
    )
    const show = showMap(start, edit as never)
    await user.click(await screen.findByRole('button', { name: 'New lot from region: Bag' }))
    await screen.findByText(/Lot Bag was made/)
    show({ ...start, revision: '10', lots }, ['n'])

    expect(screen.queryByRole('button', { name: 'Move Bag into lot Bag' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/Lot Bag was made/)).toBeNull()
  })

  it('stops asking to finish a new lot’s move once the batch shows it there', async () => {
    const user = userEvent.setup()
    const start = read('8', [{ id: 'o1', name: 'Bag', lot: 'a' }])
    const lots = [...start.lots, lot('n', 'Bag') as never]
    const edit = vi.fn(async (change: { kind: string }) =>
      change.kind === 'observation_move' ? false : { ...start, revision: '9', lots },
    )
    const show = showMap(start, edit as never)
    await user.click(await screen.findByRole('button', { name: 'New lot from region: Bag' }))
    await screen.findByText(/Lot Bag was made/)
    show({ ...read('10', [{ id: 'o1', name: 'Bag', lot: 'n', changedAt: '10' }]), lots })

    expect(screen.queryByText(/Lot Bag was made/)).toBeNull()
    // Moved back on purpose, so the old step must not return.
    show({ ...read('11', [{ id: 'o1', name: 'Bag', lot: 'a', changedAt: '11' }]), lots })
    expect(screen.queryByText(/Lot Bag was made/)).toBeNull()
  })

  it('keeps a chosen same item when marking it is refused', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => false)
    const regions = [
      { id: 'o1', name: 'Bag', lot: 'a' },
      { id: 'o2', name: 'Again', lot: 'a' },
    ]
    showMap(read('8', regions), edit)
    await screen.findByRole('combobox', { name: 'Bag is the same item as' })
    await searchAndPick(user, 'Bag is the same item as', 'again', /Again/)
    await user.click(screen.getByRole('button', { name: 'Mark Bag as the same item' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('could not be marked')
    expect(pickerText('Bag is the same item as')).toContain('Again')
  })

  it('keeps a chosen lot while the region is as it was, whatever else changes', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const regions = [
      { id: 'o1', name: 'Bag', lot: 'a' },
      { id: 'o2', name: 'Again', lot: 'a' },
    ]
    const show = showMap(read('8', regions), edit)
    await screen.findByRole('combobox', { name: 'Move Bag to' })
    await searchAndPick(user, 'Move Bag to', 'packet b', 'Packet B')
    show(read('9', [regions[0], { ...regions[1], lot: 'c', changedAt: '9' }]))

    await user.click(screen.getByRole('button', { name: 'Move Bag' }))
    expect(edit).toHaveBeenCalledTimes(1)
  })

  it('stops offering to finish a new lot’s move once another client moves the region', async () => {
    const user = userEvent.setup()
    const withLot = read('9', [{ id: 'o1', name: 'Bag', lot: 'a' }])
    withLot.lots.push(lot('n', 'Bag') as never)
    const edit = vi.fn(async (change: { kind: string }) =>
      change.kind === 'observation_move' ? false : withLot,
    )
    const show = showMap(read('8', [{ id: 'o1', name: 'Bag', lot: 'a' }]), edit as never)
    await user.click(await screen.findByRole('button', { name: 'New lot from region: Bag' }))
    await screen.findByRole('button', { name: 'Move Bag into lot Bag' })
    const moved = read('10', [{ id: 'o1', name: 'Bag', lot: 'c', changedAt: '10' }])
    show({ ...moved, lots: withLot.lots })

    expect(screen.queryByRole('button', { name: 'Move Bag into lot Bag' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/Lot Bag was made/)).toBeNull()
  })

  it('makes a lot from a region, then moves the region into it', async () => {
    const user = userEvent.setup()
    const withLot = { ...regioned, revision: '5', lots: [...regioned.lots, lot('n', '1N4148')] }
    const edit = vi.fn(async () => withLot as never)
    const props = {
      retiredLotIds: new Set<string>(),
      onDirtyChange: vi.fn(),
    }
    render(<ReviewMapStage standing="current" batch={regioned} {...props} />, {
      commands: { edit, reload: vi.fn(async () => undefined) },
      clients: { media: versioned() },
    })
    await user.click(await screen.findByRole('button', { name: 'New lot from region: 1N4148' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'add_lot',
      label: '1N4148',
      note: 'Made from region “1N4148”.',
      part_subject_id: null,
    })
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(
        {
          kind: 'observation_move',
          observation_id: 'o1',
          lot_id: 'n',
          shown: { lot_id: 'a', group: ['o1'] },
        },
        // The move follows the new lot's save, so it names that save's revision.
        '5',
      ),
    )
  })

  it('offers to finish moving the region when the new lot was made but the move was not', async () => {
    const user = userEvent.setup()
    const withLot = { ...regioned, revision: '5', lots: [...regioned.lots, lot('n', '1N4148')] }
    const edit = vi.fn(async (change: { kind: string }) =>
      change.kind === 'observation_move' ? false : (withLot as never),
    )
    const props = {
      retiredLotIds: new Set<string>(),
      onDirtyChange: vi.fn(),
    }
    render(<ReviewMapStage standing="current" batch={regioned} {...props} />, {
      commands: { edit, reload: vi.fn(async () => undefined) },
      clients: { media: versioned() },
    })
    await user.click(await screen.findByRole('button', { name: 'New lot from region: 1N4148' }))
    const finish = await screen.findByRole('button', { name: 'Move 1N4148 into lot 1N4148' })
    edit.mockImplementation(async () => true as never)
    await user.click(finish)
    expect(edit).toHaveBeenLastCalledWith(
      {
        kind: 'observation_move',
        observation_id: 'o1',
        lot_id: 'n',
        shown: { lot_id: 'a', group: ['o1'] },
      },
      undefined,
    )
    expect(edit.mock.calls.filter(([change]) => change.kind === 'add_lot')).toHaveLength(1)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Move 1N4148 into lot 1N4148' })).toBeNull(),
    )
  })

  it('adjusts a region on the selected photo through the observation edit', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    render(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({ edit, reload: vi.fn(async () => undefined) })}
        >
          <ReviewMapStage
            standing="current"
            batch={regioned}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Show links for Front label' }))
    const stage = screen.getByRole('region', { name: 'Regions of Front label' })
    await user.click(within(stage).getByRole('button', { name: 'Adjust 1N4148' }))
    const x = within(stage).getByLabelText('Left')
    await user.clear(x)
    await user.type(x, '3')
    await user.click(within(stage).getByRole('button', { name: 'Save region' }))
    expect(edit).toHaveBeenCalledWith(
      {
        kind: 'observation',
        observation_id: 'o1',
        evidence_version_id: 'v1',
        page: 1,
        region: {
          kind: 'pixels',
          x: 3,
          y: 0,
          width: 1,
          height: 1,
          source_width: 9,
          source_height: 9,
        },
      },
      regioned.revision,
      undefined,
      expect.any(Function),
    )
  })

  it('keeps a region draft when its save is not confirmed', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => false)
    const onDirtyChange = vi.fn()
    render(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({ edit, reload: vi.fn(async () => undefined) })}
        >
          <ReviewMapStage
            standing="current"
            batch={regioned}
            retiredLotIds={new Set()}
            onDirtyChange={onDirtyChange}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Show links for Front label' }))
    const stage = screen.getByRole('region', { name: 'Regions of Front label' })
    await user.click(within(stage).getByRole('button', { name: 'Adjust 1N4148' }))
    const x = within(stage).getByLabelText('Left')
    await user.clear(x)
    await user.type(x, '3')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    // Another region or file cannot replace the unsaved draft.
    expect(within(stage).getByRole('button', { name: 'Add a region' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show links for Front label' })).toBeDisabled()
    await user.click(within(stage).getByRole('button', { name: 'Save region' }))
    expect(edit).toHaveBeenCalledTimes(1)
    expect(within(stage).getByLabelText('Left')).toHaveValue(3)
  })

  it('drops a region draft when the batch’s local edits are discarded', async () => {
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    const props = {
      batch: regioned,
      retiredLotIds: new Set<string>(),
      onDirtyChange,
    }
    const view = render(<ReviewMapStage standing="current" {...props} discarded={0} />, {
      commands: { edit: vi.fn(async () => false), reload: vi.fn(async () => undefined) },
      clients: { media: versioned() },
    })
    await user.click(await screen.findByRole('button', { name: 'Show links for Front label' }))

    const stage = () => screen.getByRole('region', { name: 'Regions of Front label' })

    await user.click(within(stage()).getByRole('button', { name: 'Adjust 1N4148' }))
    expect(within(stage()).getByLabelText('Left')).toBeInTheDocument()
    view.rerender(<ReviewMapStage standing="current" {...props} discarded={1} />)
    expect(within(stage()).queryByLabelText('Left')).toBeNull()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('shows only the displayed page’s regions', async () => {
    const user = userEvent.setup()
    const twoPages = {
      ...regioned,
      evidence_observations: [
        ...regioned.evidence_observations,
        {
          ...regioned.evidence_observations[0],
          id: 'o2',
          page: 2,
          readings: { markings: ['LM358'] },
        },
      ],
    } as unknown as CaptureSnapshotDto
    render(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({
            edit: vi.fn(async () => true),
            reload: vi.fn(async () => undefined),
          })}
        >
          <ReviewMapStage
            standing="current"
            batch={twoPages}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Show links for Front label' }))
    const stage = screen.getByRole('region', { name: 'Regions of Front label' })
    expect(within(stage).getByRole('button', { name: 'Adjust 1N4148' })).toBeInTheDocument()
    expect(within(stage).queryByRole('button', { name: 'Adjust LM358' })).toBeNull()
  })

  it('adds a region to the selected photo', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    render(
      <ApiClientsProvider value={{ media: versioned() }}>
        <BatchCommandsProvider
          value={batchCommands({ edit, reload: vi.fn(async () => undefined) })}
        >
          <ReviewMapStage
            standing="current"
            batch={regioned}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Show links for Front label' }))
    const stage = screen.getByRole('region', { name: 'Regions of Front label' })
    await user.click(within(stage).getByRole('button', { name: 'Add a region' }))
    await user.click(within(stage).getByRole('button', { name: 'Save region' }))
    expect(edit).toHaveBeenCalledWith(
      {
        kind: 'observation',
        evidence_version_id: 'v1',
        page: 1,
        region: {
          kind: 'pixels',
          x: 225,
          y: 150,
          width: 450,
          height: 300,
          source_width: 900,
          source_height: 600,
        },
      },
      regioned.revision,
      undefined,
      expect.any(Function),
    )
  })

  it('forgets a new lot that was not saved, so a later lot is never linked by mistake', async () => {
    const user = userEvent.setup()
    const client = media()
    const props = {
      retiredLotIds: new Set<string>(),
      onDirtyChange: vi.fn(),
    }
    const view = render(<ReviewMapStage standing="current" batch={batch} {...props} />, {
      commands: { edit: vi.fn(async () => false), reload: vi.fn(async () => undefined) },
      clients: { media: client },
    })
    await user.click(await screen.findByRole('button', { name: 'New lot from this: Stray photo' }))
    view.rerender(
      <ReviewMapStage
        standing="current"
        batch={
          {
            ...batch,
            revision: '5',
            lots: [...batch.lots, lot('x', 'Stray photo')],
          } as unknown as CaptureSnapshotDto
        }
        {...props}
      />,
    )

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(client.edit).not.toHaveBeenCalled()
  })

  it('makes two edits in a row with live hints on and polling off, the second once the first is read again', async () => {
    const client = media()
    const linked = {
      ...snapshot,
      revision: '10',
      evidence: [snapshot.evidence[0], { ...snapshot.evidence[1], linked_subject_ids: ['a'] }],
    } as MediaSnapshotDto
    const reread = deferred<MediaSnapshotDto>()
    vi.mocked(client.edit).mockResolvedValueOnce(linked)
    const cache = createServerQueryClient()
    render(
      <RetainedPollIntervalContext.Provider value={false}>
        <ReviewMapStage
          standing="current"
          batch={batch}
          retiredLotIds={new Set()}
          onDirtyChange={vi.fn()}
        />
      </RetainedPollIntervalContext.Provider>,
      {
        cache,
        clients: { media: client },
        commands: { edit: vi.fn(async () => true), reload: vi.fn(async () => undefined) },
      },
    )
    const stray = await screen.findByRole('listitem', { name: /Stray photo/ })
    await pickOption(userEvent.setup(), 'Link Stray photo to a lot', 'Packet A', stray)
    vi.mocked(client.snapshot).mockReturnValueOnce(reread.promise)
    fireEvent.click(within(stray).getByRole('button', { name: 'Link' }))
    await waitFor(() => expect(client.edit).toHaveBeenCalledTimes(1))

    // The receipt is shown, but only a read of the map's own verifies the next edit.
    const unlink = await screen.findByRole('button', { name: 'Unlink Packet A from Stray photo' })
    expect(unlink).toBeDisabled()
    expect(client.snapshot).toHaveBeenCalledTimes(2)

    // A live hint while the reread is in flight fences it: only a read started after the hint
    // verifies the next edit, which the hint's reconciliation then reads.
    act(() => freshReads(cache).noteHint())
    await act(async () => {
      reread.resolve(linked)
      await reread.promise
    })
    expect(unlink).toBeDisabled()
    vi.mocked(client.snapshot).mockResolvedValueOnce(linked)
    await act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'media', batch.id) })
    })
    await waitFor(() => expect(unlink).toBeEnabled())
    fireEvent.click(unlink)
    await waitFor(() =>
      expect(client.edit).toHaveBeenLastCalledWith(
        batch.id,
        {
          expected_revision: '10',
          change: { kind: 'link', evidence_id: 'f2', subject_id: 'a', linked: false },
        },
        expect.any(String),
      ),
    )
  })

  it('a return visit shows the cached map at once, with its edits waiting for the read', async () => {
    const client = media()
    const read = deferred<MediaSnapshotDto>()
    vi.mocked(client.snapshot).mockReturnValueOnce(read.promise)
    const cache = createServerQueryClient()
    cache.setQueryData(serverQueryKey(fixtureScope, 'media', batch.id), snapshot)
    render(
      <ReviewMapStage
        standing="current"
        batch={batch}
        retiredLotIds={new Set()}
        onDirtyChange={vi.fn()}
      />,
      {
        cache,
        clients: { media: client },
        commands: { edit: vi.fn(async () => true), reload: vi.fn(async () => undefined) },
      },
    )

    const stray = screen.getByRole('listitem', { name: /Stray photo/ })
    expect(picker('Link Stray photo to a lot', stray)).toBeDisabled()
    expect(within(stray).getByRole('button', { name: 'Link' })).toBeDisabled()
    await act(async () => {
      read.resolve(snapshot)
      await read.promise
    })
    await waitFor(() => expect(picker('Link Stray photo to a lot', stray)).toBeEnabled())
    await pickOption(userEvent.setup(), 'Link Stray photo to a lot', 'Packet A', stray)
    expect(within(stray).getByRole('button', { name: 'Link' })).toBeEnabled()
  })

  it('polls on the 15 s safety interval for truncated live streams and updates links changed elsewhere', async () => {
    vi.useFakeTimers()
    try {
      const lotId = 'a0000000-0000-4000-8000-000000000001'
      const polledBatch = {
        ...batch,
        lots: [lot(lotId, 'Packet A')],
      } as unknown as CaptureSnapshotDto
      const before: MediaSnapshotDto = {
        batch_id: batch.id,
        revision: '9',
        groups: [],
        evidence: [
          {
            id: 'e0000000-0000-4000-8000-000000000001',
            label: 'Front label',
            group_id: null,
            linked_subject_ids: [lotId],
            versions: [
              {
                id: 'f0000000-0000-4000-8000-000000000001',
                evidence_id: 'e0000000-0000-4000-8000-000000000001',
                kind: 'original',
                digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                byte_size: '2048',
                media_type: 'image/jpeg',
                state: 'queued',
                decoder_build: null,
                recipe: null,
                pages: [],
              },
            ],
          },
          {
            id: 'e0000000-0000-4000-8000-000000000002',
            label: 'Stray photo',
            group_id: null,
            linked_subject_ids: [],
            versions: [
              {
                id: 'f0000000-0000-4000-8000-000000000002',
                evidence_id: 'e0000000-0000-4000-8000-000000000002',
                kind: 'original',
                digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                byte_size: '2048',
                media_type: 'image/jpeg',
                state: 'queued',
                decoder_build: null,
                recipe: null,
                pages: [],
              },
            ],
          },
        ],
        attachments: [],
        derivations: [],
      }
      validate('MediaSnapshot', before)
      const after: MediaSnapshotDto = {
        ...before,
        revision: '10',
        evidence: [before.evidence[0], { ...before.evidence[1], linked_subject_ids: [lotId] }],
      }
      validate('MediaSnapshot', after)
      const client = {
        ...media(),
        snapshot: vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce(after),
      }
      render(
        <RetainedPollIntervalContext.Provider value={15_000}>
          <ReviewMapStage
            standing="current"
            batch={polledBatch}
            retiredLotIds={new Set()}
            onDirtyChange={vi.fn()}
          />
        </RetainedPollIntervalContext.Provider>,
        {
          clients: { media: client },
          commands: { edit: vi.fn(async () => true), reload: vi.fn(async () => undefined) },
        },
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      const strayBefore = screen.getByRole('listitem', { name: /Stray photo/ })
      expect(within(strayBefore).getByRole('button', { name: 'Link' })).toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(client.snapshot).toHaveBeenCalledTimes(2)
      const strayAfter = screen.getByRole('listitem', { name: /Stray photo/ })
      expect(
        within(strayAfter).getByRole('button', { name: /Unlink Packet A from Stray photo/ }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
