import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, vi } from 'vitest'
import type {
  CaptureBatchSettingsChangeDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { SettingsPorts } from '#/capture/types'
import type { CatalogueClient } from '#/catalogue/types'
import { fixtureScope, render } from '#/test/render'
import { savedSettings } from '#/test/saved-settings'
import { CaptureWorkspace } from '#/components/capture/CaptureWorkspace'
import { ApiClientsProvider, BatchCommandsProvider, WriteGateContext } from '#/context'
import { type WriteGate } from '#/lifecycle/write-gate'
import { batchCommands } from '#/test/batch-commands'

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
export function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

export const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: '30000000-0000-4000-8000-000000000003',
  target_context_id: fixtureScope.targetContextId,
  title: 'Two packets',
  revision: '1',
  updated_at: '2026-11-03T00:00:00.000Z',
  archived: false,
  defaults: { location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '1' },
}

export const review: OperatorReviewDto = {
  batch_id: batch.id,
  revision: '1',
  lots: [],
  retired_lots: [],
  instructions: [],
  cursor: batch.cursor,
}

/** The batch's instructions as saved by a request sent at `revision`. */
export function instruction(
  text: string,
  revision: string,
): OperatorReviewDto['instructions'][number] {
  return {
    group_id: null,
    version: (BigInt(revision) + 1n).toString(),
    text,
    actor_id: batch.actor_id,
    created_at: '2026-11-03T00:00:00Z',
  }
}

export type Save = {
  change: CaptureBatchSettingsChangeDto
  revision: string
  key: string
  resolve: (snapshot: CaptureSnapshotDto) => void
  reject: (error: unknown) => void
}

export let saves: Save[]

export let instructs: {
  text: string
  base: string
  revision: string
  key: string
  /** Answers with the review as it is by then: right after this save unless `now` is given. */
  resolve: (now?: string) => void
  reject: (error: unknown) => void
}[]

/** The batch as last saved by this page, over which its next save goes. */
export let latest: CaptureSnapshotDto | undefined

export const titleOf = ({ change }: Save) => change.settings.title?.value

export function nextSnapshot(base: CaptureSnapshotDto, save: Save): CaptureSnapshotDto {
  const from = latest && BigInt(latest.revision) > BigInt(base.revision) ? latest : base
  latest = savedSettings(from, save.change)
  return latest
}

export function Host({
  initial = batch,
  connected = true,
  read,
  onDirtyChange = () => undefined,
  catalogue,
  observe = async () => null,
  operatorReview = review,
  savedReview,
  readReview = async () => savedReview ?? operatorReview,
  withoutReview = false,
  uploadLogo,
  mediaRevision = async () => '1',
  gate,
}: {
  initial?: CaptureSnapshotDto
  connected?: boolean
  read?: () => Promise<CaptureSnapshotDto>
  onDirtyChange?: (dirty: boolean) => void
  catalogue?: CatalogueClient
  observe?: (model: string, pk: string) => Promise<CaptureObservationDto | null>
  operatorReview?: OperatorReviewDto
  /** The instructions saved now, where the page hasn't read them yet. */
  savedReview?: OperatorReviewDto
  readReview?: () => Promise<OperatorReviewDto>
  withoutReview?: boolean
  uploadLogo?: SettingsPorts['uploadLogo']
  mediaRevision?: SettingsPorts['mediaRevision']
  gate?: WriteGate
}) {
  const [current, setCurrent] = useState(initial)
  const ports: SettingsPorts = {
    connected,
    save: (change, revision, key) =>
      new Promise((resolve, reject) => saves.push({ change, revision, key, resolve, reject })),
    accept: (snapshot) => setCurrent(snapshot),
    read: read ?? (async () => current),
    instruct: ({ text, base }, revision, key) =>
      new Promise((resolve, reject) =>
        instructs.push({
          text,
          base,
          revision,
          key,
          resolve: (now = (BigInt(revision) + 1n).toString()) =>
            resolve({
              ...review,
              revision: now,
              instructions: [instruction(text, revision)],
              // Creating the batch and each save since published one event.
              cursor: { ...batch.cursor, sequence: now },
            }),
          reject,
        }),
      ),
    readReview,
    catalogue,
    uploadLogo,
    mediaRevision,
  }
  const panel = (
    <ApiClientsProvider value={{ operator: {} as never }}>
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: observe as never })}
      >
        <CaptureWorkspace
          batch={current}
          busy={false}
          operatorReview={withoutReview ? undefined : operatorReview}
          onDirtyChange={onDirtyChange}
          settings={ports}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>
  )
  return gate ? <WriteGateContext.Provider value={gate}>{panel}</WriteGateContext.Provider> : panel
}

export const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

export const idle = () => act(() => vi.advanceTimersByTimeAsync(500))

export function setup(props: Parameters<typeof Host>[0] = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host {...props} />)
  const panel = screen.getByRole('region', { name: 'Batch settings' })
  return { user, view, panel, title: within(panel).getByLabelText('Batch title') }
}

const KEEP = 'Keep my edits and save them over the newer version'

export const keepButton = () => screen.getByRole('button', { name: KEEP })

export const refuse = async (
  send: { reject: (error: unknown) => void },
  code = 'revision_conflict',
) => {
  await act(async () => send.reject(new IntakeRequestError(412, code)))
  await settle()
}

/** Gives each test fake timers and no saves yet. Call it once at the top of a test file. */
export function installBatchSettingsPanelTest() {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    saves = []
    instructs = []
    latest = undefined
  })

  afterEach(() => vi.useRealTimers())
}
