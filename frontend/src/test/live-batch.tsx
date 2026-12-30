import { useQuery } from '@tanstack/react-query'
import { act, render as renderUi } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'
import {
  LIVE_PROTOCOL,
  validate,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type ConnectionStatusDto,
  type InstructionEditDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import { previewNodes } from '#/changes/model'
import { Batch } from '#/components/batches/Batch'
import { LiveUpdates } from '#/components/operations/LiveUpdates'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { ApiClientsProvider, ConfirmationProvider } from '#/context'
import type { ManualClient } from '#/manual/types'
import type { MediaClient } from '#/media/types'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from './deferred'
import { photoEvidence } from './media-evidence'
import {
  actor,
  batch as fixture,
  batchId,
  c,
  lot,
  operatorClient,
  operatorLot,
  operatorReview,
  workspace,
} from './operator-review'
import { fixtureScope } from './render'

export type ReadName = 'capture' | 'review' | 'manual' | 'processing'

/** One request the page sent, with its reply still to land; an approval is still to arrive. */
interface Held {
  name: ReadName | 'save' | 'approve'
  land: () => void
  fail: () => void
}

// The server marks a split lot retired in the capture snapshot too (`capture/capture.service.ts`).
const batch: CaptureSnapshotDto = {
  ...fixture,
  lots: fixture.lots.map((item) => (item.id === c ? { ...item, retired: true } : item)),
}

const lotId = (index: number) =>
  `3100000${index % 10}-0000-4000-8000-${String(index).padStart(12, '0')}`

/**
 * One batch on a server that keeps moving, with every reply landed by the test. It follows
 * `intake-server/src`:
 * - a read answers with the batch as it is when the request arrives, however late the reply lands;
 * - a capture edit is refused with 412 at any other revision, else raises it by one and commits one
 *   event (`lockCaptureForEdit` and `applyLockedCaptureEdit` in `capture/capture.service.ts`);
 * - an agent's new lot raises the revision the same way (`formLots`, through the same lock);
 * - saved instructions raise it too, under the same check (`instruct` in
 *   `operator-review/operator-review.service.ts`);
 * - an approval records its round and an event, and no revision (`approve` in
 *   `review/approval.service.ts`);
 * - each committed event sends one `changed` frame to a live socket (`live/projection.service.ts`).
 */
export function liveBatchServer() {
  let sequence = 20
  let state: CaptureSnapshotDto = batch
  let runs: ManualRunDto[] = []
  let preparations: ManualPreviewDto[] = []
  let instructions: OperatorReviewDto['instructions'] = []
  const held: Held[] = []
  let holding: boolean | Held['name'] = false
  let socket: FakeLiveSocket | undefined
  const seen = new Set<FakeLiveSocket>()

  const cursor = () => ({ ...batch.cursor, sequence: String(sequence) })

  const capture = (): CaptureSnapshotDto => ({ ...state, cursor: cursor() })

  const review = (): OperatorReviewDto => ({
    ...operatorReview,
    revision: state.revision,
    cursor: cursor(),
    instructions,
    lots: [
      ...operatorReview.lots,
      ...state.lots.slice(batch.lots.length).map((item) => operatorLot(item.id, item.label, {})),
    ],
  })

  const manual = (): ManualWorkspaceDto => ({
    ...workspace,
    revision: state.revision,
    cursor: cursor(),
    lots: state.lots.map((item) => ({ lot_id: item.id, reviewed: false, issues: [] })),
    runs,
    preparations,
  })

  const processing = (): ProcessingSnapshotDto => ({
    batch_id: batchId,
    capture_revision: state.revision,
    runner_status: 'fixture_only',
    cursor: cursor(),
    jobs: [],
  })

  function changed() {
    sequence += 1
    socket?.frame({
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: batchId,
      stream_id: batch.cursor.stream_id,
      sequence: String(sequence),
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    })
  }

  /** The reply to a request that has arrived; it lands at once unless replies are held. */
  function reply<T>(name: Held['name'], value: T): Promise<T> {
    const answer = structuredClone(value)
    if (holding !== true && holding !== name) {
      return Promise.resolve(answer)
    }
    const { promise, resolve, reject } = deferred<T>()
    held.push({
      name,
      land: () => resolve(answer),
      fail: () => reject(new Error('server_unreachable')),
    })
    return promise
  }

  const next = () => String(BigInt(state.revision) + 1n)

  function edit(_id: string, { expected_revision: expected, change }: CaptureEditDto) {
    if (expected !== state.revision) {
      return Promise.reject(new IntakeRequestError(412, 'revision_conflict'))
    }
    state = {
      ...state,
      revision: next(),
      ...(change.kind === 'batch' && change.title !== undefined ? { title: change.title } : {}),
      ...(change.kind === 'lot'
        ? {
            lots: state.lots.map((item) =>
              item.id === change.id && change.quantity
                ? { ...item, quantity: change.quantity }
                : item,
            ),
          }
        : {}),
    }
    const answer = reply('save', capture())
    changed()
    return answer
  }

  function instruct(_id: string, input: InstructionEditDto) {
    if (input.expected_revision !== state.revision) {
      return Promise.reject(new IntakeRequestError(412, 'revision_conflict'))
    }
    state = { ...state, revision: next() }
    instructions = [
      {
        group_id: null,
        version: String(BigInt(instructions[0]?.version ?? '0') + 1n),
        text: input.text,
        actor_id: actor,
        created_at: '2026-11-02T12:00:00Z',
      },
    ]
    const answer = reply('save', review())
    changed()
    return answer
  }

  const server = {
    clients: {
      capture: {
        read: vi.fn(() => reply('capture', capture())),
        edit: vi.fn(edit),
      } as unknown as Client,
      operator: {
        ...operatorClient(),
        read: vi.fn(() => reply('review', review())),
        instruct: vi.fn(instruct),
      },
      manual: {
        workspace: vi.fn(() => reply('manual', manual())),
        activity: vi.fn(async () => ({ runs: [], truncated: false })),
        tree: vi.fn(async () => ({
          preparation_id: PREPARATION,
          plan_version: 'bench-stock-plan/1',
          nodes: previewNodes(prepared),
          complete: true,
        })),
        // Recorded when the request arrives, which a test can put off by holding it.
        approve: vi.fn(async () => {
          await reply('approve', null)
          runs = [approved]
          preparations = []
          changed()
          return { run_id: ROUND }
        }),
      } as unknown as ManualClient,
      processing: {
        read: vi.fn(() => reply('processing', processing())),
      } as unknown as ProcessingClient,
      media: {
        snapshot: vi.fn(async () => ({
          batch_id: batchId,
          revision: '1',
          // A photo of the lot that was split.
          evidence: [photoEvidence(2, 'split-bag.jpg', { linked_subject_ids: [c] })],
          attachments: [],
          groups: [],
          derivations: [],
        })),
      } as unknown as MediaClient,
    },
    revision: () => state.revision,
    lots: () => state.lots,
    quantityOf(id: string) {
      const quantity = state.lots.find((item) => item.id === id)?.quantity
      return quantity?.mode === 'set' ? quantity.value : ''
    },
    text: () => instructions[0]?.text ?? '',
    prepare() {
      preparations = [prepared]
    },
    /** An agent forms a lot. */
    agentAddsLot() {
      const index = state.lots.length
      state = {
        ...state,
        revision: next(),
        lots: [
          ...state.lots,
          {
            ...lot(
              lotId(index),
              `Agent lot ${index}`,
              `71000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
              null,
            ),
            origin: 'agent',
            agent_session_id: '80000000-0000-4000-8000-000000000008',
          },
        ],
      }
      changed()
    },
    /** Holds every reply from now on, only those of one name, or none. */
    hold(value: boolean | Held['name']) {
      holding = value
    },
    held: (name?: Held['name']) => held.filter((item) => name === undefined || item.name === name),
    /** Lands the oldest held reply of that name, or fails it. */
    land(name: Held['name'], outcome: 'land' | 'fail' = 'land') {
      const index = held.findIndex((item) => item.name === name)
      if (index < 0) {
        throw new Error(`nothing_held: ${name}`)
      }
      const [item] = held.splice(index, 1)
      item[outcome]()
    },
    landAll() {
      for (const item of held.splice(0)) {
        item.land()
      }
    },
    accepted: (value: FakeLiveSocket) => seen.has(value),
    connect(value: FakeLiveSocket) {
      socket = value
      seen.add(value)
      value.onopen?.()
      value.frame({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [
          { stream_id: batch.cursor.stream_id, sequence: String(sequence), batch_id: batchId },
        ],
        truncated: false,
      })
    },
    disconnect() {
      const current = socket
      socket = undefined
      current?.onclose?.({ code: 1006 })
    },
  }
  validate('CaptureSnapshot', capture())
  validate('OperatorReview', review())
  validate('ManualWorkspace', { ...manual(), runs: [approved], preparations: [prepared] })
  validate('ProcessingSnapshot', processing())
  return server
}

export type LiveBatchServer = ReturnType<typeof liveBatchServer>

const PREPARATION = 'b0000000-0000-4000-8000-000000000001'
export const ROUND = 'b0000000-0000-4000-8000-000000000002'
const pinned = batch.lots[0]

const prepared: ManualPreviewDto = {
  id: PREPARATION,
  batch_id: batchId,
  selected_lot_ids: [pinned.id],
  remaining_lot_ids: [],
  plan_sha256: 'a'.repeat(64),
  review_fingerprint: 'b'.repeat(64),
  target_revision: '3',
  capability: 'owned-fake-stock/1',
  effects: [
    {
      lot_id: pinned.id,
      lot_label: pinned.label,
      part_id: '29',
      part_label: '100 Ω resistor',
      quantity: '17',
      location_id: '43',
      location_label: 'Drawer 4',
      contribution_key: pinned.contribution_key,
      barcode: `bi1:${batch.source_id}:${pinned.contribution_key}`,
    },
  ],
}

const approved: ManualRunDto = {
  run_id: ROUND,
  approval_id: 'c0000000-0000-4000-8000-000000000003',
  preparation_id: PREPARATION,
  batch_id: batchId,
  round_number: '1',
  revision: '1',
  state: 'queued',
  effect_certainty: 'none',
  confirmed_stock_ids: [],
  attributed_stock_ids: [],
  cancellation_requested: false,
  dispatch_state: 'not_requested',
  operations: [
    {
      operation_key: pinned.id,
      lot_id: pinned.id,
      lot_label: pinned.label,
      quantity: '17',
      certainty: 'none',
      remote_pk: null,
      recovery_allowed: false,
    },
  ],
  cursor: batch.cursor,
}

/** The browser socket `LiveUpdates` opens; the test accepts it and sends its frames. */
export class FakeLiveSocket {
  static opened: FakeLiveSocket[] = []
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void

  constructor() {
    FakeLiveSocket.opened.push(this)
  }

  send() {}

  close() {}

  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}

function subscribeHash(notify: () => void) {
  window.addEventListener('hashchange', notify)
  return () => window.removeEventListener('hashchange', notify)
}

/** Lets time and every reply already landed settle. Fake timers must be on. */
export async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** The batch page on its address, under the real live channel. */
export function openLiveBatch(server: LiveBatchServer, path: string, onDirtyChange = vi.fn()) {
  FakeLiveSocket.opened = []
  vi.stubGlobal('WebSocket', FakeLiveSocket)
  history.replaceState(null, '', `#${batchId}/${path}`)
  const cache = createServerQueryClient()
  const connection: ConnectionStatusDto = {
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    target: {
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
      credential_source: 'environment',
      credential_saved_at: null,
    },
  }
  validate('ConnectionStatus', connection)

  const refreshBootstrap = () => undefined

  function Page() {
    // The header's connection read, which approval waits for.
    useQuery({
      queryKey: serverQueryKey(fixtureScope, 'header-connection'),
      queryFn: async () => connection,
    })
    const route = useSyncExternalStore(subscribeHash, () => location.hash.slice(1))
    return (
      <Batch
        id={batchId}
        client={server.clients.capture}
        manual={server.clients.manual}
        route={route}
        onDirtyChange={onDirtyChange}
      />
    )
  }

  const page = (key: number) => (
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <ConfirmationProvider>
        <ApiClientsProvider value={server.clients}>
          <LiveUpdates csrfToken={'a'.repeat(64)} refreshBootstrap={refreshBootstrap}>
            <Page key={key} />
          </LiveUpdates>
        </ApiClientsProvider>
      </ConfirmationProvider>
    </ServerStateProvider>
  )

  let mount = 0
  const view = renderUi(page(mount))
  return {
    ...view,
    cache,
    onDirtyChange,
    /** Accepts the socket the page last opened, unless it already has. */
    connect() {
      const latest = FakeLiveSocket.opened.at(-1)!
      if (!server.accepted(latest)) {
        act(() => server.connect(latest))
      }
    },
    remount() {
      mount += 1
      view.rerender(page(mount))
    },
    async go(next: string) {
      await act(async () => {
        history.replaceState(null, '', `#${batchId}/${next}`)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      })
    },
  }
}
