import { EMPTY_CAPTURE, OPERATOR_LOT, nextCapture } from '@invimport/contracts/testing'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Profiler, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type {
  CaptureBatchSettingsChangeDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { SettingsPorts } from '#/capture/types'
import type { CatalogueClient } from '#/catalogue/types'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { changedValues, savedSettings } from '#/test/saved-settings'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { BatchSettingsPanel } from './BatchSettingsPanel'
import { CaptureWorkspace } from './CaptureWorkspace'
import {
  ApiClientsProvider,
  BatchCommandsProvider,
  UpdateHealthContext,
  WriteGateContext,
} from '#/context'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { batchCommands } from '#/test/batch-commands'

/** Capture names its unsaved settings for the batch's notice. */
const settingsChange = { label: 'the batch settings', discard: expect.any(Function) }

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

const batch: CaptureSnapshotDto = {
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
const review: OperatorReviewDto = {
  batch_id: batch.id,
  revision: '1',
  lots: [],
  retired_lots: [],
  instructions: [],
  cursor: batch.cursor,
}

/** The batch's instructions as saved by a request sent at `revision`. */
function instruction(text: string, revision: string): OperatorReviewDto['instructions'][number] {
  return {
    group_id: null,
    version: (BigInt(revision) + 1n).toString(),
    text,
    actor_id: batch.actor_id,
    created_at: '2026-11-03T00:00:00Z',
  }
}

type Save = {
  change: CaptureBatchSettingsChangeDto
  revision: string
  key: string
  resolve: (snapshot: CaptureSnapshotDto) => void
  reject: (error: unknown) => void
}

let saves: Save[]
let instructs: {
  text: string
  base: string
  revision: string
  key: string
  /** Answers with the review as it is by then: right after this save unless `now` is given. */
  resolve: (now?: string) => void
  reject: (error: unknown) => void
}[]

/** The batch as last saved by this page, over which its next save goes. */
let latest: CaptureSnapshotDto | undefined

const titleOf = ({ change }: Save) => change.settings.title?.value

function nextSnapshot(base: CaptureSnapshotDto, save: Save): CaptureSnapshotDto {
  const from = latest && BigInt(latest.revision) > BigInt(base.revision) ? latest : base
  latest = savedSettings(from, save.change)
  return latest
}

function Host({
  initial = batch,
  connected = true,
  read,
  onDirtyChange = () => undefined,
  catalogue,
  observe = async () => null,
  operatorReview = review,
  savedReview,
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
    readReview: async () => savedReview ?? operatorReview,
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

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

const idle = () => act(() => vi.advanceTimersByTimeAsync(500))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  saves = []
  instructs = []
  latest = undefined
})
afterEach(() => vi.useRealTimers())

function setup(props: Parameters<typeof Host>[0] = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host {...props} />)
  const panel = screen.getByRole('region', { name: 'Batch settings' })
  return { user, view, panel, title: within(panel).getByLabelText('Batch title') }
}

test('the panel has the simplified fields, no explicit save and the disabled PO directly below supplier', async () => {
  const { panel } = setup()
  expect(within(panel).queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument()
  expect(
    within(panel).queryByRole('button', { name: /Discard Batch settings/ }),
  ).not.toBeInTheDocument()
  expect(within(panel).queryByText(/Quantity/)).not.toBeInTheDocument()
  expect(within(panel).queryByLabelText(/Note relates to/)).not.toBeInTheDocument()
  expect(within(panel).queryByLabelText(/Capture tags mode/)).not.toBeInTheDocument()
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  const po = within(panel).getByRole('checkbox', { name: 'Create a purchase order in InvenTree' })
  const tags = within(panel).getByRole('textbox', { name: 'Add a tag to every Part' })
  expect(po).toHaveAttribute('aria-disabled', 'true')
  expect(po).toHaveAccessibleDescription(/doesn’t know yet whether it can make purchase orders/)
  expect(supplier.compareDocumentPosition(po) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(po.compareDocumentPosition(tags) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(within(panel).getByRole('combobox', { name: 'Default location' })).toBeVisible()
  expect(within(panel).getByRole('textbox', { name: 'Custom instructions' })).toBeVisible()
})

test('typing waits for the idle debounce, then sends only what changed in one command', async () => {
  const dirty = vi.fn()
  const { user, title } = setup({ onDirtyChange: dirty })
  await user.type(title, ' draft')
  expect(dirty).toHaveBeenLastCalledWith(true, [settingsChange])
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(saves).toHaveLength(0)
  await idle()
  expect(saves).toHaveLength(1)
  // A sent save keeps its own recovery: still unsaved, but not offered to the notice's Discard.
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(saves[0]).toMatchObject({
    revision: '1',
    change: {
      kind: 'batch_settings',
      settings: { title: { base: 'Two packets', value: 'Two packets draft' } },
      drafts: [],
    },
  })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  expect(savedRevision('Batch settings')).toBe('2')
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('blur flushes a valid edit immediately and focus survives the acknowledgement', async () => {
  const { user, title } = setup()
  await user.type(title, '!')
  await user.tab()
  await settle()
  expect(saves).toHaveLength(1)
  await user.click(title)
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(screen.getByLabelText('Batch title')).toBe(title)
  expect(title).toHaveFocus()
  expect(title).toHaveValue('Two packets!')
})

test('a blank title is retained with feedback and never sent', async () => {
  const { user, title } = setup()
  await user.clear(title)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(saves).toHaveLength(0)
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a batch title.')
  expect(screen.getAllByRole('status').map((item) => item.textContent)).toContain(
    'Batch settings: Not saved · fix the highlighted fields',
  )
  await user.type(title, 'Renamed')
  await idle()
  expect(saves.map(titleOf)).toEqual(['Renamed'])
})

test('newer input during an in-flight save is sent later against the acknowledged revision', async () => {
  const { user, title } = setup()
  await user.type(title, ' A')
  await idle()
  await user.type(title, 'B')
  await idle()
  expect(saves).toHaveLength(1)
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  expect(title).toHaveValue('Two packets AB')
  expect(savedRevision('Batch settings')).not.toBe('2')
  expect(saves[1]).toMatchObject({
    revision: '2',
    change: { settings: { title: { value: 'Two packets AB' } } },
  })
  expect(saves[1].key).not.toBe(saves[0].key)
})

test('IME composition pauses autosave until the composed text is complete', async () => {
  const { title } = setup()
  fireEvent.compositionStart(title)
  fireEvent.change(title, { target: { value: 'Two packets で' } })
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(saves).toHaveLength(0)
  fireEvent.change(title, { target: { value: 'Two packets 電子' } })
  fireEvent.compositionEnd(title)
  await idle()
  expect(saves.map(titleOf)).toEqual(['Two packets 電子'])
})

test('an uncertain acknowledgement freezes the exact request and offers exact retry only', async () => {
  const { user, title } = setup()
  await user.type(title, ' A')
  await idle()
  await act(async () => saves[0].reject(new TypeError('network')))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('Save not confirmed')
  await user.type(title, 'B')
  await idle()
  expect(saves).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(saves[1]).toEqual({ ...saves[0], resolve: saves[1].resolve, reject: saves[1].reject })
  expect(title).toHaveValue('Two packets AB')
})

test('a conflict keeps local input and only an explicit choice sends it over the newer revision', async () => {
  const newer = { ...batch, revision: '5', title: 'Other operator' }
  const { user, title } = setup({ read: async () => newer })
  await user.type(title, ' A')
  await idle()
  await act(async () => saves[0].reject(new IntakeRequestError(412, 'revision_conflict')))
  await settle()
  expect(screen.getByRole('alert')).toHaveTextContent('another change was saved first')
  expect(title).toHaveValue('Two packets A')
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(saves).toHaveLength(1)
  await user.click(
    screen.getByRole('button', { name: 'Keep my edits and save them over the newer version' }),
  )
  await settle()
  expect(saves[1]).toMatchObject({
    revision: '5',
    change: { settings: { title: { base: 'Other operator', value: 'Two packets A' } } },
  })
})

const KEEP = 'Keep my edits and save them over the newer version'

const keepButton = () => screen.getByRole('button', { name: KEEP })

const instructionsField = () => screen.getByRole('textbox', { name: 'Custom instructions' })

/** The batch's review at `revision`, whose instructions were saved by the save that made it. */
const reviewAt = (revision: string, text: string): OperatorReviewDto => ({
  ...review,
  revision,
  instructions: [instruction(text, (BigInt(revision) - 1n).toString())],
})

/** The batch after another client's saves. */
const newerBatch = { ...batch, revision: '5' }

const refuse = async (send: { reject: (error: unknown) => void }, code = 'revision_conflict') => {
  await act(async () => send.reject(new IntakeRequestError(412, code)))
  await settle()
}

test('instructions typed over newer ones not read yet are refused, and sent over them only once kept', async () => {
  const read = async () => latest ?? newerBatch

  const savedReview = reviewAt('5', 'Theirs')
  const { user, view } = setup({ read, savedReview })
  await user.type(instructionsField(), 'Mine')
  await idle()
  expect(instructs[0]).toMatchObject({ text: 'Mine', base: '' })
  await refuse(instructs[0])
  expect(screen.getByRole('alert')).toHaveTextContent('another change was saved first')
  // The page's batch waits for the edit, so the newer review isn't shown to the panel.
  view.rerender(<Host read={read} savedReview={savedReview} withoutReview />)
  await idle()
  expect(instructionsField()).toHaveValue('Mine')
  expect(instructs).toHaveLength(1)

  await user.click(keepButton())
  await settle()
  // The settings go first, though nothing in them changed.
  expect(saves[0].revision).toBe('5')
  expect(changedValues(saves[0].change)).toEqual({})
  await saveSettings()
  expect(instructs[1]).toMatchObject({ text: 'Mine', base: 'Theirs', revision: '6' })
})

const saveSettings = async () => {
  await act(async () => saves[0].resolve(nextSnapshot(newerBatch, saves[0])))
  await settle()
}

/** An edit of "One" is refused and kept over "Two"; the settings that go before it are on their way. */
async function keepInstructions() {
  const read = async () => latest ?? newerBatch

  const savedReview = reviewAt('5', 'Two')
  const page = setup({ read, savedReview, operatorReview: reviewAt('1', 'One') })
  await page.user.type(instructionsField(), '!')
  await idle()
  await refuse(instructs[0])
  await page.user.click(keepButton())
  await settle()

  const show = (props: Parameters<typeof Host>[0]) =>
    page.view.rerender(<Host read={read} savedReview={savedReview} {...props} />)

  // The batch is now the one Keep read, and its review isn't read yet.
  show({ withoutReview: true })
  expect(instructs).toHaveLength(1)
  return { ...page, show }
}

/** What the page reads after the settings are saved: the other client's instructions still stand. */
const reviewAfterKeep = { ...reviewAt('5', 'Two'), revision: '6' }

test('kept instructions put back before they are sent leave the newer ones saved', async () => {
  const { user, show } = await keepInstructions()
  await user.type(instructionsField(), '{Backspace}')
  await saveSettings()
  await idle()
  expect(instructs).toHaveLength(1)

  // What is typed next was typed over the text put back, not over what Keep read.
  await user.type(instructionsField(), '?')
  await idle()
  expect(instructs[1]).toMatchObject({ text: 'One?', base: 'One', revision: '6' })
  await refuse(instructs[1], 'instructions_changed')
  show({ operatorReview: reviewAfterKeep })
  expect(instructionsField()).toHaveValue('One?')
})

test('kept instructions put back show the newer ones', async () => {
  const { user, show } = await keepInstructions()
  await user.type(instructionsField(), '{Backspace}')
  await saveSettings()
  show({ operatorReview: reviewAfterKeep })
  await settle()
  expect(instructionsField()).toHaveValue('Two')
})

test('an edit after kept instructions are saved replaces those', async () => {
  const { user } = await keepInstructions()
  await saveSettings()
  await act(async () => instructs[1].resolve())
  await settle()
  await user.type(instructionsField(), '?')
  await idle()
  expect(instructs[2]).toMatchObject({ text: 'One!?', base: 'One!' })
})

test('discarding kept instructions ends what they may replace', async () => {
  const { user, show } = await keepInstructions()
  show({ withoutReview: true, connected: false })
  await saveSettings()
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(instructionsField()).toHaveValue('One')
  show({ withoutReview: true })
  await settle()
  await user.type(instructionsField(), '?')
  await idle()
  expect(instructs[1]).toMatchObject({ text: 'One?', base: 'One' })
})

test('a lost save of kept instructions is sent again as it was, though they were put back since', async () => {
  const { user } = await keepInstructions()
  await saveSettings()
  expect(instructs[1]).toMatchObject({ text: 'One!', base: 'Two' })
  await act(async () => instructs[1].reject(new TypeError('network')))
  await user.type(instructionsField(), '{Backspace}')
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  const { text, base, revision, key } = instructs[1]
  expect(instructs[2]).toMatchObject({ text, base, revision, key })
})

test('edits are kept once, however often it is asked', async () => {
  const reads = [deferred<CaptureSnapshotDto>(), deferred<CaptureSnapshotDto>()]
  const read = vi.fn(() => reads[read.mock.calls.length - 1].promise)
  const { user, title } = setup({ read })
  await user.type(title, ' A')
  await idle()
  await refuse(saves[0])
  await user.click(keepButton())
  expect(keepButton()).toBeDisabled()
  await user.click(keepButton())
  expect(read).toHaveBeenCalledTimes(1)

  await act(async () => reads[0].reject(new TypeError('network')))
  await settle()
  expect(keepButton()).toBeEnabled()
})

/** The panel given each batch and review by the test, as the page reads them. */
function panelShowing(instruct?: SettingsPorts['instruct']) {
  const ports: SettingsPorts = {
    connected: true,
    save: vi.fn(),
    accept: vi.fn(),
    read: async () => batch,
    instruct: instruct ?? vi.fn(),
    readReview: vi.fn(),
  }

  return (revision: string, operatorReview?: OperatorReviewDto) => (
    <BatchSettingsPanel
      batch={{ ...batch, revision }}
      ports={ports}
      operatorReview={operatorReview}
      observe={vi.fn()}
      reload={async () => undefined}
      onDirty={() => undefined}
    />
  )
}

/** The batch moved on, and the review read with it arrives only when the test shows it. */
async function awaitingReview() {
  const instruct = vi.fn<NonNullable<SettingsPorts['instruct']>>(() => new Promise(() => undefined))
  const shown = panelShowing(instruct)
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(shown('1', reviewAt('1', 'One')))
  view.rerender(shown('2'))
  await settle()
  return {
    user,
    sent: () => instruct.mock.calls.map(([edit]) => edit),
    reviewArrives: () => view.rerender(shown('2', reviewAt('2', 'Two'))),
  }
}

test('instructions read while the operator types are never what their edit claims to replace', async () => {
  const { user, sent, reviewArrives } = await awaitingReview()
  await user.type(instructionsField(), '!')
  reviewArrives()
  await idle()
  expect(instructionsField()).toHaveValue('One!')
  expect(sent()).toEqual([{ text: 'One!', base: 'One' }])
})

test('instructions composed while newer ones arrive are sent with the text they were typed over', async () => {
  const { sent, reviewArrives } = await awaitingReview()
  fireEvent.compositionStart(instructionsField())
  fireEvent.change(instructionsField(), { target: { value: '電子' } })
  reviewArrives()
  await settle()
  fireEvent.compositionEnd(instructionsField())
  await idle()
  expect(instructionsField()).toHaveValue('電子')
  expect(sent()).toEqual([{ text: '電子', base: 'One' }])
})

test('instructions read while another field is composed are shown once that ends', async () => {
  const { user, sent, reviewArrives } = await awaitingReview()
  const title = screen.getByLabelText('Batch title')
  fireEvent.compositionStart(title)
  reviewArrives()
  expect(instructionsField()).toHaveValue('One')
  fireEvent.compositionEnd(title)
  await settle()
  expect(instructionsField()).toHaveValue('Two')
  await user.type(instructionsField(), '!')
  await idle()
  expect(sent()).toEqual([{ text: 'Two!', base: 'Two' }])
})

test('instructions that arrived while they were typed over are followed once that is put back', async () => {
  const { user, reviewArrives } = await awaitingReview()
  await user.type(instructionsField(), '!')
  reviewArrives()
  expect(instructionsField()).toHaveValue('One!')
  await user.type(instructionsField(), '{Backspace}')
  expect(instructionsField()).toHaveValue('Two')
})

test('a review from before instructions were saved here never replaces them', async () => {
  const instruct = vi.fn(async ({ text }: { text: string }) => reviewAt('3', text))
  const shown = panelShowing(instruct)
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(shown('1', reviewAt('1', 'One')))
  view.rerender(shown('2'))
  await user.type(instructionsField(), '!')
  await idle()
  await settle()
  expect(instruct).toHaveBeenCalledTimes(1)
  view.rerender(shown('2', { ...reviewAt('1', 'One'), revision: '2' }))
  await settle()
  expect(instructionsField()).toHaveValue('One!')
})

test('a lost instructions save is sent again as it was, without another check', async () => {
  const { user } = setup()
  await user.type(instructionsField(), 'Mine')
  await idle()
  await act(async () => instructs[0].reject(new TypeError('network')))
  await settle()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(instructs[1]).toMatchObject({
    text: 'Mine',
    base: '',
    revision: '1',
    key: instructs[0].key,
  })
})

test('the operator’s own saves leave the instructions free to edit', async () => {
  const { user, title } = setup()
  await user.type(title, ' A')
  await idle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await user.type(instructionsField(), 'One')
  await idle()
  await act(async () => instructs[0].resolve())
  await settle()
  // The review holding them isn't read yet, and composing mustn't bring the old text back.
  fireEvent.compositionStart(title)
  fireEvent.compositionEnd(title)
  await user.type(instructionsField(), ' two')
  await idle()
  expect(instructionsField()).toHaveValue('One two')
  expect(instructs[1]).toMatchObject({ text: 'One two', base: 'One' })
})

test('custom instructions save separately in the same serialized revision queue', async () => {
  const { user, title, panel } = setup()
  await user.type(title, ' A')
  await user.type(within(panel).getByRole('textbox', { name: 'Custom instructions' }), 'Keep lots')
  await idle()
  expect(saves).toHaveLength(1)
  expect(instructs).toHaveLength(0)
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  expect(instructs).toEqual([expect.objectContaining({ text: 'Keep lots', revision: '2' })])
  expect(savedRevision('Batch settings')).toBe('2')
  expect(screen.getAllByRole('status').map((item) => item.textContent)).toContain(
    'Custom instructions: Saving…',
  )
})

test('a draft waiting behind retried instructions never takes in a change saved in between', async () => {
  // The batch as it is after the instructions, saved at 2, and another change, saved at 3.
  const later = nextCapture(batch, { events: 2, batch: 2 }, (saved) => ({
    ...saved,
    title: 'Two packets, one open',
  }))
  const { user, title, panel } = setup({ read: async () => later })
  await user.type(within(panel).getByRole('textbox', { name: 'Custom instructions' }), 'Keep lots')
  await idle()
  await user.type(title, ' A')
  await act(async () => instructs[0].reject(new TypeError('network')))
  await idle()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await act(async () => instructs[1].resolve('3'))
  await settle()

  expect(saves).toEqual([
    expect.objectContaining({
      revision: '2',
      change: expect.objectContaining({
        settings: { title: { base: 'Two packets', value: 'Two packets A' } },
      }),
    }),
  ])
})

test('a disconnected API disables fields, keeps drafts and reads before resuming', async () => {
  const read = vi.fn(async () => batch)
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host read={read} />)
  const title = screen.getByLabelText('Batch title')
  await user.type(title, ' A')
  view.rerender(<Host read={read} connected={false} />)
  await idle()
  expect(saves).toHaveLength(0)
  expect(screen.getByLabelText('Batch title')).toBeDisabled()
  expect(screen.getByLabelText('Batch title')).toHaveValue('Two packets A')
  expect(screen.getByText(/Application connection unavailable/)).toBeVisible()
  read.mockClear()
  view.rerender(<Host read={read} connected />)
  await settle()
  expect(read).toHaveBeenCalledOnce()
  expect(saves.map(titleOf)).toEqual(['Two packets A'])
})

test('a clean panel follows newer saved values but a dirty one keeps its draft', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

  function Polling({ value }: { value: CaptureSnapshotDto }) {
    return <Host key="host" initial={value} />
  }

  const view = render(<Polling value={batch} />)
  expect(screen.getByLabelText('Batch title')).toHaveValue('Two packets')
  view.unmount()
  const ports = {
    connected: true,
    save: vi.fn(() => new Promise<CaptureSnapshotDto>(() => undefined)),
    accept: vi.fn(),
    read: vi.fn(async () => batch),
  }
  const shown = render(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), observe: vi.fn() })}>
      <CaptureWorkspace batch={batch} busy={false} settings={ports} />
    </BatchCommandsProvider>,
  )
  const newer = { ...batch, revision: '3', title: 'Renamed elsewhere' }
  shown.rerender(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), observe: vi.fn() })}>
      <CaptureWorkspace batch={newer} busy={false} settings={ports} />
    </BatchCommandsProvider>,
  )
  await settle()
  expect(screen.getByLabelText('Batch title')).toHaveValue('Renamed elsewhere')
  await user.type(screen.getByLabelText('Batch title'), ' mine')
  shown.rerender(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), observe: vi.fn() })}>
      <CaptureWorkspace
        batch={{ ...newer, revision: '4', title: 'Third' }}
        busy={false}
        settings={ports}
      />
    </BatchCommandsProvider>,
  )
  await settle()
  expect(screen.getByLabelText('Batch title')).toHaveValue('Renamed elsewhere mine')
  await idle()
  // The edit was made from the value followed, not from the one read since.
  expect(ports.save).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: { title: { base: 'Renamed elsewhere', value: 'Renamed elsewhere mine' } },
    }),
    '3',
    expect.any(String),
  )
})

test('batch notes are always shown, autosave, and clearing them sends a tombstone', async () => {
  const { user } = setup()
  // Batch settings owns the field; Capture draws it in the evidence card.
  const notes = screen.getByRole('textbox', { name: 'Notes for the whole batch' })
  // The label says what the field is; no grey helper sentence explains it.
  expect(notes).toHaveAccessibleDescription('')
  expect(screen.queryByText(/Plain language is fine/)).not.toBeInTheDocument()
  await user.type(notes, 'Two bags')
  await idle()
  expect(saves[0].change.settings).toEqual({ batch_note: { base: null, value: 'Two bags' } })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  await user.clear(notes)
  await idle()
  expect(saves[1].change.settings).toEqual({ batch_note: { base: 'Two bags', value: null } })
})

test('a fuzzy supplier suggestion is observed before retention; No supplier keeps it recoverable', async () => {
  const supplier = {
    kind: 'supplier' as const,
    pk: '7',
    name: 'Mouser Electronics',
    description: '',
    manufacturer: false,
  }
  const catalogue = {
    candidates: vi.fn(async () => ({
      model: 'supplier' as const,
      target_context_id: fixtureScope.targetContextId,
      candidates: [supplier],
      coverage: { loaded: 1, total: 1, truncated: false },
    })),
    search: vi.fn(async (_id: string, model: 'location' | 'supplier', q: string) => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      query: q,
      results: [],
      coverage: { loaded: 0, total: 0, truncated: false },
      exact_id: { status: 'not_requested' as const },
    })),
  } as unknown as CatalogueClient
  const observation = {
    id: '70000000-0000-4000-8000-000000000007',
    model: 'company',
    pk: '7',
    target_context_id: fixtureScope.targetContextId,
    label: 'Mouser Electronics',
    mapping: { kind: 'company', supplier: true },
  } as unknown as CaptureObservationDto
  const observe = vi.fn(async () => observation)
  const { user, panel } = setup({ catalogue, observe })
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Mousr')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await settle()
  expect(observe).toHaveBeenCalledWith('company', '7', undefined, expect.any(Function))
  expect(saves[0].change.settings.supplier?.value).toEqual({
    absent: false,
    selection: {
      mode: 'existing',
      reference: {
        observation_id: observation.id,
        target_context_id: fixtureScope.targetContextId,
        model: 'company',
        pk: '7',
      },
    },
  })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await settle()
  expect(saves[1].change.settings.supplier?.value).toMatchObject({
    absent: true,
    selection: { mode: 'existing' },
  })
  expect(within(panel).getByRole('combobox', { name: 'Supplier' })).toBeDisabled()
})

test('socket-only failure with HTTP fallback keeps settings editable and saving', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  render(
    <UpdateHealthContext.Provider value={{ state: 'polling', observedAt: null, truncated: false }}>
      <Host />
    </UpdateHealthContext.Provider>,
  )
  const title = screen.getByLabelText('Batch title')
  expect(title).toBeEnabled()
  await user.type(title, ' A')
  await idle()
  expect(saves.map(titleOf)).toEqual(['Two packets A'])
})

test('a target-only failure disables search but not title autosave or the current selection', async () => {
  const catalogue = {
    candidates: vi.fn(async () => {
      throw new IntakeRequestError(503, 'catalogue_unavailable')
    }),
    search: vi.fn(async () => {
      throw new IntakeRequestError(503, 'catalogue_unavailable')
    }),
  } as unknown as CatalogueClient
  const { user, title, panel } = setup({ catalogue })
  await user.click(within(panel).getByRole('combobox', { name: 'Supplier' }))
  expect(
    await within(panel).findByText(/Supplier search unavailable\. The current selection is kept/),
  ).toBeVisible()
  await user.click(within(panel).getByRole('combobox', { name: 'Default location' }))
  expect(
    await within(panel).findByText(
      /Default location search unavailable\. The current selection is kept/,
    ),
  ).toBeVisible()
  expect(within(panel).queryByText(/No matches/)).not.toBeInTheDocument()
  await user.type(title, ' A')
  await idle()
  expect(saves.map(titleOf)).toEqual(['Two packets A'])
})

test('lot overrides stay visible and link to the pinned Review subject', () => {
  const lotId = '60000000-0000-4000-8000-000000000009'
  setup({
    initial: {
      ...batch,
      lots: [
        {
          ...OPERATOR_LOT,
          id: lotId,
          label: 'Packet A',
          revision: '1',
          contribution_key: '80000000-0000-4000-8000-000000000008',
          part_subject_id: null,
          quantity: { mode: 'set', value: '3' },
          location: { mode: 'clear' },
        },
      ],
    },
  })
  // The override and the Proposed lots glance both open the lot in Review.
  const links = screen.getAllByRole('link', { name: 'Packet A' })
  expect(links.length).toBeGreaterThan(0)
  for (const link of links) {
    expect(link).toHaveAttribute('href', `#${batch.id}/review/lots/${lotId}`)
  }
  expect(screen.getByText(/1 lot overrides this:/)).toHaveTextContent(
    '1 lot overrides this: Packet A.',
  )
})

const savedInstruction = {
  group_id: null,
  text: 'Keep date codes apart.',
  version: '4',
  actor_id: batch.actor_id,
  created_at: '2026-11-03T00:00:00Z',
}

test('saved instructions that load after Capture populate the clean textbox', async () => {
  const view = render(<Host withoutReview />)
  expect(screen.queryByRole('textbox', { name: 'Custom instructions' })).not.toBeInTheDocument()
  view.rerender(
    <Host operatorReview={{ ...review, instructions: [savedInstruction] } as OperatorReviewDto} />,
  )
  await settle()
  expect(screen.getByRole('textbox', { name: 'Custom instructions' })).toHaveValue(
    'Keep date codes apart.',
  )
})

test('composed instructions are saved and stay dirty while composing', async () => {
  const dirty = vi.fn()
  const { title, panel } = setup({ onDirtyChange: dirty })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await user.type(title, ' A')
  await idle()
  const text = within(panel).getByRole('textbox', { name: 'Custom instructions' })
  fireEvent.compositionStart(text)
  fireEvent.change(text, { target: { value: '電子' } })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  // Text still being composed is unsaved, but nothing the notice can drop.
  expect(dirty).toHaveBeenLastCalledWith(true)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(instructs).toHaveLength(0)
  fireEvent.compositionEnd(text)
  await idle()
  expect(instructs.map((item) => item.text)).toEqual(['電子'])
})

test('a rerender during reconnection cannot release writes before the read completes', async () => {
  let finish = () => undefined as void

  const read = vi.fn(
    () =>
      new Promise<CaptureSnapshotDto>((resolve) => {
        finish = () => resolve(batch)
      }),
  )
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host read={read} />)
  await user.type(screen.getByLabelText('Batch title'), ' A')
  view.rerender(<Host read={read} connected={false} />)
  view.rerender(<Host read={read} connected />)
  view.rerender(<Host read={read} connected />)
  await idle()
  expect(saves).toHaveLength(0)
  expect(read).toHaveBeenCalledOnce()
  await act(async () => finish())
  await settle()
  expect(saves.map(titleOf)).toEqual(['Two packets A'])
})

test('a refused logo is reported and a replacement file can be chosen', async () => {
  const uploadLogo = vi.fn(async () => {
    throw new IntakeRequestError(415, 'unsupported_media')
  })
  const dirty = vi.fn()
  const { user, panel } = setup({ uploadLogo, onDirtyChange: dirty })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  expect(uploadLogo).toHaveBeenCalledOnce()
  expect(await within(panel).findByText(/The logo was refused/)).toBeVisible()
  expect(within(panel).getByLabelText('Supplier logo (optional)')).toBeEnabled()
  expect(dirty).toHaveBeenLastCalledWith(false)
})

const LOGO = { evidence_id: batch.id, version_id: batch.source_id }
const LOGO_RECEIPT = { evidence_id: LOGO.evidence_id, version: { id: LOGO.version_id } }

/** A new supplier saved at revision 2, and the logo file chosen for it. */
async function supplierWithLogo(props: Parameters<typeof Host>[0]) {
  const view = setup(props)
  const { user, panel } = view
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  return { ...view, file }
}

test('a logo is uploaded over the media’s own revision, and saved over the batch’s', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockResolvedValueOnce('7').mockResolvedValue('8')
  const { user, file } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(uploadLogo.mock.calls).toEqual([[file, 'Supplier logo', '7', expect.any(String)]])

  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  // The same request, though the media has moved on since.
  expect(uploadLogo.mock.calls[1]).toEqual(uploadLogo.mock.calls[0])
  expect(saves.map((save) => save.revision)).toEqual(['1', '2'])
  expect(saves[1].change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a logo refused because other media was added goes over that once it is kept', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
    .mockResolvedValueOnce(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockResolvedValueOnce('7').mockResolvedValue('8')
  const { user } = await supplierWithLogo({ mediaRevision, uploadLogo })
  await user.click(screen.getByRole('button', { name: /Keep my edits/ }))
  await settle()
  // The settings kept with it go first.
  await act(async () => saves[1].resolve(nextSnapshot(batch, saves[1])))
  await idle()
  const [refused, kept] = uploadLogo.mock.calls
  expect([refused[2], kept[2]]).toEqual(['7', '8'])
  expect(kept[3]).not.toBe(refused[3])
  expect(saves.at(-1)!.change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a logo whose media revision can’t be read is sent once it can', async () => {
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValue('7')
  const { user } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(uploadLogo).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  expect(uploadLogo.mock.calls.map((call) => call[2])).toEqual(['7'])
  expect(saves).toHaveLength(2)
})

test('a media revision the server refuses to give keeps the logo for Retry', async () => {
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi
    .fn()
    .mockRejectedValueOnce(new IntakeRequestError(404, 'not_found'))
    .mockResolvedValue('7')
  const { user, panel } = await supplierWithLogo({ mediaRevision, uploadLogo })
  expect(within(panel).queryByText(/The logo was refused/)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await idle()
  expect(uploadLogo).toHaveBeenCalledOnce()
})

test('a logo held since access was lost isn’t uploaded by itself when it returns', async () => {
  // The gate holds a read until access returns, so the revision answers only then.
  const gate = createWriteGate()
  const held = deferred<string>()
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const mediaRevision = vi.fn().mockReturnValueOnce(held.promise).mockResolvedValue('8')
  const { user, panel } = await supplierWithLogo({ gate, mediaRevision, uploadLogo })
  act(() => gate.setAccess(false))
  act(() => gate.setAccess(true))
  await act(async () => held.resolve('7'))
  await idle()
  expect(uploadLogo).not.toHaveBeenCalled()
  expect(within(panel).getByText(/The logo isn’t uploaded yet/)).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Try the same save again' }))
  await idle()
  expect(uploadLogo.mock.calls.map((call) => call[2])).toEqual(['8'])
  expect(saves).toHaveLength(2)
})

test('a logo isn’t uploaded once its form has gone', async () => {
  const read = deferred<string>()
  const uploadLogo = vi.fn().mockResolvedValue(LOGO_RECEIPT)
  const { view } = await supplierWithLogo({ mediaRevision: () => read.promise, uploadLogo })
  view.unmount()
  await act(async () => read.resolve('7'))
  await settle()
  expect(uploadLogo).not.toHaveBeenCalled()
})

test('a logo uploaded while instructions are composed is saved once that ends', async () => {
  const uploaded = deferred<typeof LOGO_RECEIPT>()
  const uploadLogo = vi.fn(() => uploaded.promise as Promise<never>)
  const { panel } = await supplierWithLogo({ uploadLogo })
  const text = within(panel).getByRole('textbox', { name: 'Custom instructions' })

  fireEvent.compositionStart(text)
  await act(async () => uploaded.resolve(LOGO_RECEIPT))
  await idle()
  expect(saves).toHaveLength(1)
  fireEvent.compositionEnd(text)
  await idle()
  expect(saves).toHaveLength(2)
  expect(saves[1].change.drafts[0]).toMatchObject({ value: { logo: LOGO } })
})

test('a logo picked as access is lost is kept, and goes with Try again', async () => {
  const uploadLogo = vi
    .fn<NonNullable<SettingsPorts['uploadLogo']>>()
    .mockRejectedValueOnce(new IntakeRequestError(401, 'sign_in_required'))
    .mockReturnValue(new Promise(() => undefined))
  const { user, panel } = setup({ uploadLogo })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  expect(await within(panel).findByText(/The logo isn’t uploaded yet/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Try the same save again' }))
  await settle()
  expect(uploadLogo).toHaveBeenCalledTimes(2)
  expect(uploadLogo.mock.calls[1][0]).toBe(file)
})

test('a supplier refused for a manufacturer draft’s name says which draft and what to do', async () => {
  const drafted: CaptureSnapshotDto = {
    ...batch,
    catalogue_drafts: [
      {
        draft_id: '60000000-0000-4000-8000-000000000006',
        kind: 'manufacturer',
        value: { name: 'Northbay Crystal' },
        version: '1',
        actor_id: batch.actor_id,
        created_at: '2026-12-11T00:00:00.000Z',
      },
    ],
  }
  const { user, panel } = setup({ initial: drafted })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Northbay Crystal')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Northbay Crystal”' }))
  await settle()
  await act(async () => saves[0].reject(new IntakeRequestError(422, 'company_draft_name_taken')))
  await settle()
  const status = within(panel).getByText(/^Batch settings: Not saved/)
  expect(status).toHaveTextContent(
    'Northbay Crystal is already a new manufacturer in Review, and a batch’s new suppliers and manufacturers can’t share a name. Use one company for both, or rename this supplier.',
  )
  await user.clear(within(panel).getByLabelText('Supplier name'))
  await user.type(within(panel).getByLabelText('Supplier name'), 'Northbay Supply')
  expect(within(panel).queryByText(/already a new manufacturer/)).not.toBeInTheDocument()
})

test('an unconfirmed logo upload says so until the same upload is retried', async () => {
  const uploadLogo = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ evidence_id: 'e-logo', version: { id: 'v-logo' } })
  const dirty = vi.fn()
  const { user, panel } = setup({ uploadLogo, onDirtyChange: dirty })
  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(supplier, 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  const file = new File(['png'], 'logo.png', { type: 'image/png' })
  await user.upload(within(panel).getByLabelText('Supplier logo (optional)'), file)
  await settle()
  const unconfirmed = 'Logo upload not confirmed. Retry the same upload or reload saved values.'
  expect(await within(panel).findByText(unconfirmed)).toBeVisible()
  // An unconfirmed upload keeps its own recovery, so the notice offers no Discard for it.
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(uploadLogo).toHaveBeenCalledTimes(2)
  expect(uploadLogo.mock.calls[1][3]).toBe(uploadLogo.mock.calls[0][3])
  expect(within(panel).queryByText(unconfirmed)).not.toBeInTheDocument()
})

test('composing in one field resumes the other lane once composition ends', async () => {
  const { title, panel, user } = setup()
  await user.type(title, ' A')
  await idle()
  const text = within(panel).getByRole('textbox', { name: 'Custom instructions' })
  await user.type(text, 'Keep apart')
  await idle()
  expect(instructs).toHaveLength(0)
  fireEvent.compositionStart(title)
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(instructs).toHaveLength(0)
  fireEvent.change(title, { target: { value: 'Two packets A 電子' } })
  fireEvent.compositionEnd(title)
  await settle()
  expect(instructs.map((item) => item.text)).toEqual(['Keep apart'])
})

test('a reconnection read that settles after unmount never releases the old drafts', async () => {
  let finish = () => undefined as void

  const read = vi.fn(
    () =>
      new Promise<CaptureSnapshotDto>((resolve) => {
        finish = () => resolve(batch)
      }),
  )
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host read={read} />)
  view.rerender(<Host read={read} connected={false} />)
  await user.type(screen.getByLabelText('Batch title'), ' offline')
  view.rerender(<Host read={read} connected />)
  view.unmount()
  await act(async () => finish())
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(saves).toHaveLength(0)
})

function supplierCatalogue() {
  const record = (pk: string, name: string) => ({
    kind: 'supplier' as const,
    pk,
    name,
    description: '',
    manufacturer: false,
  })

  return {
    candidates: vi.fn(async () => ({
      model: 'supplier' as const,
      target_context_id: fixtureScope.targetContextId,
      candidates: [record('7', 'Mouser Electronics'), record('8', 'Digi-Key')],
      coverage: { loaded: 2, total: 2, truncated: false },
    })),
    search: vi.fn(async (_id: string, model: 'location' | 'supplier', q: string) => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      query: q,
      results: [],
      coverage: { loaded: 0, total: 0, truncated: false },
      exact_id: { status: 'not_requested' as const },
    })),
  } as unknown as CatalogueClient
}

function observation(pk: string): CaptureObservationDto {
  return {
    id: `70000000-0000-4000-8000-${pk.padStart(12, '0')}`,
    model: 'company',
    pk,
    target_context_id: fixtureScope.targetContextId,
    label: `Supplier ${pk}`,
    mapping: { kind: 'company', supplier: true },
  } as unknown as CaptureObservationDto
}

test('a late supplier observation never overrides a newer No supplier or newer selection', async () => {
  const pending = new Map<string, (value: CaptureObservationDto) => void>()
  const observe = vi.fn(
    (_model: string, pk: string) =>
      new Promise<CaptureObservationDto | null>((resolve) => pending.set(pk, resolve)),
  )
  const { user, panel } = setup({ catalogue: supplierCatalogue(), observe })
  const picker = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.type(picker, 'Mous')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await act(async () => pending.get('7')!(observation('7')))
  await idle()
  expect(saves.map((item) => item.change.settings.supplier?.value)).toEqual([
    { absent: true, selection: { mode: 'unset' } },
  ])
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await idle()
  await act(async () => saves[1].resolve(nextSnapshot(batch, saves[1])))
  await user.type(picker, 'Mous')
  await user.click(await screen.findByRole('option', { name: /Mouser Electronics · #7/ }))
  await user.type(picker, 'Digi')
  await user.click(await screen.findByRole('option', { name: /Digi-Key · #8/ }))
  await act(async () => pending.get('8')!(observation('8')))
  await act(async () => pending.get('7')!(observation('7')))
  await idle()
  expect(saves.at(-1)!.change.settings.supplier?.value).toMatchObject({
    absent: false,
    selection: { mode: 'existing', reference: { pk: '8' } },
  })
})

test('a late location observation keeps a supplier draft created while it was pending', async () => {
  let release = () => undefined as void

  const location = {
    kind: 'location' as const,
    pk: '41',
    name: 'Drawer',
    description: '',
    path: 'Bench/Drawer',
    parent_pk: null,
    structural: false,
  }
  const catalogue = {
    candidates: vi.fn(async (_id: string, model: 'location' | 'supplier') => ({
      model,
      target_context_id: fixtureScope.targetContextId,
      candidates: model === 'location' ? [location] : [],
      coverage: { loaded: 1, total: 1, truncated: false },
    })),
    search: supplierCatalogue().search,
  } as unknown as CatalogueClient
  const observe = vi.fn(
    (model: string, pk: string) =>
      new Promise<CaptureObservationDto | null>((resolve) => {
        release = () =>
          resolve({ ...observation(pk), model, mapping: { kind: 'location' } } as never)
      }),
  )
  const { user, panel } = setup({ catalogue, observe })
  await user.type(within(panel).getByRole('combobox', { name: 'Default location' }), 'Draw')
  await user.click(await screen.findByRole('option', { name: /Drawer/ }))
  await user.type(within(panel).getByRole('combobox', { name: 'Supplier' }), 'Rare Parts')
  await user.click(await screen.findByRole('option', { name: 'New supplier “Rare Parts”' }))
  await act(async () => release())
  await idle()
  for (let index = 0; index < saves.length; index += 1) {
    await act(async () => saves[index].resolve(nextSnapshot(batch, saves[index])))
    await idle()
  }
  const sent = Object.assign({}, ...saves.map(({ change }) => changedValues(change)))
  expect(sent).toMatchObject({
    default_location: { mode: 'set', value: { pk: '41' } },
    supplier: { selection: { mode: 'draft' } },
  })
  expect(latest!.reference_drafts.map((item) => item.kind)).toEqual(['company'])
})

test('typed tag text protects navigation before it is added', async () => {
  const dirty = vi.fn()
  const { user, panel } = setup({ onDirtyChange: dirty })
  const tag = within(panel).getByRole('textbox', { name: 'Add a tag to every Part' })
  await user.type(tag, 'bench')
  expect(dirty).toHaveBeenLastCalledWith(true, [settingsChange])
  expect(saves).toHaveLength(0)
  await user.clear(tag)
  expect(dirty).toHaveBeenLastCalledWith(false)
  await user.type(tag, 'bench{Enter}')
  await settle()
  expect(changedValues(saves[0].change)).toEqual({ shared_tags: ['bench'] })
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('instructions that arrive later become the saved baseline, so clearing them is sent', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host />)
  view.rerender(
    <Host operatorReview={{ ...review, instructions: [savedInstruction] } as OperatorReviewDto} />,
  )
  await settle()
  const text = screen.getByRole('textbox', { name: 'Custom instructions' })
  expect(text).toHaveValue('Keep date codes apart.')
  await user.clear(text)
  await idle()
  expect(instructs.map((item) => item.text)).toEqual([''])
})

test('unsent drafts can be discarded locally while the connection is unavailable', async () => {
  const dirty = vi.fn()
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host onDirtyChange={dirty} />)
  // Typing without leaving the field keeps the edit unsent; leaving it would flush the save.
  await user.type(screen.getByRole('textbox', { name: 'Custom instructions' }), 'Draft')
  view.rerender(<Host onDirtyChange={dirty} connected={false} />)
  await idle()
  expect(screen.getByRole('textbox', { name: 'Custom instructions' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(screen.getByRole('textbox', { name: 'Custom instructions' })).toHaveValue('')
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(saves).toHaveLength(0)
  expect(instructs).toHaveLength(0)
})

test('a locally discarded unsent title returns to the saved value', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host />)
  await user.type(screen.getByLabelText('Batch title'), ' offline')
  view.rerender(<Host connected={false} />)
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(screen.getByLabelText('Batch title')).toHaveValue('Two packets')
  view.rerender(<Host />)
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(saves).toHaveLength(0)
})

test('a newer saved instruction from elsewhere replaces an acknowledged local edit without resending it', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host />)
  const text = screen.getByRole('textbox', { name: 'Custom instructions' })
  await user.type(text, 'Mine')
  await idle()
  await act(async () => instructs[0].resolve())
  await settle()
  const external = { ...savedInstruction, text: 'From another client', version: '9' }
  view.rerender(
    <Host
      operatorReview={{ ...review, revision: '3', instructions: [external] } as OperatorReviewDto}
    />,
  )
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(text).toHaveValue('From another client')
  expect(instructs.map((item) => item.text)).toEqual(['Mine'])
})

test('local discard while disconnected also clears tag text not yet added', async () => {
  const dirty = vi.fn()
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host onDirtyChange={dirty} />)
  const tag = screen.getByRole('textbox', { name: 'Add a tag to every Part' })
  await user.type(tag, 'bench{Enter}')
  await settle()
  await act(async () => saves[0].resolve(nextSnapshot(batch, saves[0])))
  await settle()
  // A refused duplicate keeps its text pending, even after the disconnect blurs the input.
  await user.type(tag, 'Bench{Enter}')
  view.rerender(<Host onDirtyChange={dirty} connected={false} />)
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(screen.getByRole('textbox', { name: 'Add a tag to every Part' })).toHaveValue('')
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(saves).toHaveLength(1)
})

test('typed tag text reaches the navigation owner before the next render commits', () => {
  const log: string[] = []
  render(
    <Profiler id="capture" onRender={() => log.push('commit')}>
      <Host onDirtyChange={(dirty) => log.push(`dirty:${dirty}`)} />
    </Profiler>,
  )
  log.length = 0
  fireEvent.change(screen.getByRole('textbox', { name: 'Add a tag to every Part' }), {
    target: { value: 'b' },
  })
  expect(log[0]).toBe('dirty:true')
})

test('local discard restores the acknowledged instructions even when the follow-up read failed', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const read = vi.fn(async () => {
    throw new TypeError('offline')
  })
  const view = render(<Host read={read} />)
  const text = screen.getByRole('textbox', { name: 'Custom instructions' })
  await user.type(text, 'Saved text')
  await idle()
  await act(async () => instructs[0].resolve())
  await settle()
  await user.type(text, ' unsent')
  view.rerender(<Host read={read} connected={false} />)
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(screen.getByRole('textbox', { name: 'Custom instructions' })).toHaveValue('Saved text')
})

test('a newer snapshot after an instruction acknowledgement keeps text being composed', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const read = vi.fn(async () => ({ ...batch, title: 'External saved title', revision: '5' }))
  render(<Host read={read} />)
  const text = screen.getByRole('textbox', { name: 'Custom instructions' })
  await user.type(text, 'Keep apart')
  await idle()
  const title = screen.getByLabelText('Batch title')
  fireEvent.compositionStart(title)
  fireEvent.change(title, { target: { value: 'In-progress IME title' } })
  await act(async () => instructs[0].resolve())
  await settle()
  expect(read).toHaveBeenCalled()
  expect(title).toHaveValue('In-progress IME title')
  fireEvent.compositionEnd(title)
  await idle()
  expect(title).toHaveValue('In-progress IME title')
})

test('a read started before a second disconnect is dropped, and reconnection reads again', async () => {
  const finish: Array<() => void> = []
  const read = vi.fn(
    () =>
      new Promise<CaptureSnapshotDto>((resolve) => {
        finish.push(() => resolve(batch))
      }),
  )
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host read={read} />)
  await user.type(screen.getByLabelText('Batch title'), ' A')
  view.rerender(<Host read={read} connected={false} />)
  view.rerender(<Host read={read} connected />)
  view.rerender(<Host read={read} connected={false} />)
  view.rerender(<Host read={read} connected />)
  await idle()
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => finish[0]())
  await settle()
  expect(saves).toHaveLength(0)
  await act(async () => finish[1]())
  await settle()
  expect(saves.map(titleOf)).toEqual(['Two packets A'])
})

test('unmounting while a failed reconnection read waits to retry leaves no timer behind', async () => {
  const read = vi.fn(async () => Promise.reject(new Error('down')))
  const scheduled = vi.spyOn(globalThis, 'setTimeout')
  const cleared = vi.spyOn(globalThis, 'clearTimeout')
  const view = render(<Host read={read} />)
  view.rerender(<Host read={read} connected={false} />)
  view.rerender(<Host read={read} connected />)
  await settle()
  expect(read).toHaveBeenCalledOnce()
  const retryAt = scheduled.mock.calls.findIndex(([, delay]) => delay === 2000)
  expect(retryAt).toBeGreaterThanOrEqual(0)
  view.unmount()
  expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[retryAt].value)
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(read).toHaveBeenCalledOnce()
})

test('the instructions lane registers when the review projection arrives after Capture', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host withoutReview />)
  view.rerender(<Host operatorReview={review} />)
  await settle()
  await user.type(screen.getByRole('textbox', { name: 'Custom instructions' }), 'Keep reels apart.')
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(instructs.map((item) => item.text)).toEqual(['Keep reels apart.'])
})

function countingCatalogue() {
  const candidates = vi.fn<CatalogueClient['candidates']>(async (_batchId, model) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    candidates:
      model === 'supplier'
        ? [
            {
              kind: 'supplier',
              pk: '7',
              name: 'Mouser Electronics',
              description: '',
              manufacturer: false,
            },
          ]
        : [
            {
              kind: 'location',
              pk: '11',
              name: 'Drawer 4',
              description: '',
              path: 'Bench/Drawer 4',
              parent_pk: null,
              structural: false,
            },
          ],
    coverage: { loaded: 1, total: 1, truncated: false },
  }))
  const search = vi.fn<CatalogueClient['search']>(async (_batchId, model, query) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    query,
    results: [],
    coverage: { loaded: 0, total: 0, truncated: false },
    exact_id: { status: 'not_requested' as const },
  }))
  return {
    candidates,
    search,
    client: { candidates, search } as unknown as CatalogueClient,
  }
}

const batchWithSavedChoices: CaptureSnapshotDto = {
  ...batch,
  defaults: {
    location: {
      mode: 'set',
      value: {
        observation_id: 'obs-loc-11',
        target_context_id: fixtureScope.targetContextId,
        model: 'location',
        pk: '11',
      },
    },
  },
  settings_intent: {
    version: '1',
    actor_id: batch.actor_id,
    created_at: '2026-11-03T00:00:00Z',
    default_location_draft: null,
    value: {
      supplier: {
        absent: false,
        selection: {
          mode: 'existing',
          reference: {
            observation_id: 'obs-sup-7',
            target_context_id: fixtureScope.targetContextId,
            model: 'company',
            pk: '7',
          },
        },
      },
      order: {
        reference: { mode: 'none' },
        purchase_date: { mode: 'none' },
      },
      shared_tags: { manual: [], auto: false },
    },
  },
  reference_drafts: [],
  observations: [
    {
      id: 'obs-loc-11',
      target_context_id: fixtureScope.targetContextId,
      model: 'location',
      pk: '11',
      label: 'Drawer 4',
      observed_at: '2026-11-03T00:00:00Z',
    },
    {
      id: 'obs-sup-7',
      target_context_id: fixtureScope.targetContextId,
      model: 'company',
      pk: '7',
      label: 'Mouser Electronics',
      observed_at: '2026-11-03T00:00:00Z',
    },
  ],
}

test('cold mount, focusing a closed field, and clearing a saved choice make zero catalogue candidate calls', async () => {
  const { candidates, client } = countingCatalogue()
  const { user, panel } = setup({ initial: batchWithSavedChoices, catalogue: client })
  await settle()

  expect(within(panel).getByText('Drawer 4 · #11')).toBeVisible()
  expect(within(panel).getByText('Mouser Electronics · #7')).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(0)

  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  act(() => supplier.focus())
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  await user.click(within(panel).getByRole('button', { name: 'Remove default location' }))
  await user.click(within(panel).getByRole('checkbox', { name: 'No supplier' }))
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)
})

test('disabled fields make zero catalogue candidate calls', async () => {
  const { candidates, client } = countingCatalogue()
  const { panel } = setup({
    initial: batchWithSavedChoices,
    connected: false,
    catalogue: client,
  })
  await settle()

  expect(within(panel).getByRole('combobox', { name: 'Supplier' })).toBeDisabled()
  expect(within(panel).getByRole('combobox', { name: 'Default location' })).toBeDisabled()
  expect(candidates).toHaveBeenCalledTimes(0)
})

test('opening Supplier by pointer requests only suppliers, and opening Default location by keyboard requests only locations', async () => {
  const { candidates, client } = countingCatalogue()
  const { user, panel } = setup({ initial: batchWithSavedChoices, catalogue: client })
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  const supplier = within(panel).getByRole('combobox', { name: 'Supplier' })
  await user.click(supplier)
  expect(await screen.findByRole('option', { name: /Mouser Electronics · #7/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'supplier')

  await user.keyboard('{Escape}')
  const location = within(panel).getByRole('combobox', { name: 'Default location' })
  act(() => location.focus())
  await user.keyboard('{ArrowDown}')
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(2)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'location')
})

test('opening Default location and Parent location shares one location candidate request', async () => {
  const { candidates, client } = countingCatalogue()
  const batchWithLocationDraft: CaptureSnapshotDto = {
    ...batch,
    defaults: { location: { mode: 'unset' } },
    settings_intent: {
      version: '1',
      actor_id: batch.actor_id,
      created_at: '2026-11-03T00:00:00Z',
      default_location_draft: 'draft-loc-1',
      value: {
        supplier: { absent: true, selection: { mode: 'unset' } },
        order: {
          reference: { mode: 'none' },
          purchase_date: { mode: 'none' },
        },
        shared_tags: { manual: [], auto: false },
      },
    },
    reference_drafts: [
      {
        draft_id: 'draft-loc-1',
        kind: 'location',
        version: '1',
        actor_id: batch.actor_id,
        created_at: '2026-11-03T00:00:00Z',
        value: { name: 'New Shelf', description: '', parent: null },
      },
    ],
  }
  const { user, panel } = setup({ initial: batchWithLocationDraft, catalogue: client })
  await settle()
  expect(candidates).toHaveBeenCalledTimes(0)

  await user.click(within(panel).getByRole('combobox', { name: 'Default location' }))
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
  expect(candidates).toHaveBeenLastCalledWith(batch.id, 'location')

  await user.keyboard('{Escape}')
  await user.click(within(panel).getByRole('combobox', { name: 'Parent location' }))
  expect(await screen.findByRole('option', { name: /Drawer 4 · #11/ })).toBeVisible()
  expect(candidates).toHaveBeenCalledTimes(1)
})

const NO_STOCK_DEFAULTS = {
  batch: { mode: 'unset' },
  tags: { mode: 'unset' },
  packaging: { mode: 'unset' },
  currency: { mode: 'unset' },
}

/** The defaults a save sent, without the base they were edited from. */
function sentDefaults(save: Save) {
  const { base: _base, ...defaults } = save.change.stock_defaults ?? { base: {} }
  return defaults
}

/** The snapshot after a save, with the stock defaults the server then holds: those it wrote. */
function savedWithStock(base: CaptureSnapshotDto, save: Save): CaptureSnapshotDto {
  const defaults = Object.fromEntries(
    Object.entries(sentDefaults(save)).filter(([, value]) => value.mode !== 'unset'),
  )
  return { ...nextSnapshot(base, save), stock: { defaults, lots: base.stock.lots } }
}

test('stock defaults for every lot autosave with the batch settings, each save sending them all', async () => {
  const { user, panel, title } = setup()
  await user.type(title, '!')
  await user.tab()
  await settle()
  // Unchanged defaults write nothing, so a batch without any sends them all unset, from unset.
  expect(saves[0].change.stock_defaults).toEqual({ ...NO_STOCK_DEFAULTS, base: NO_STOCK_DEFAULTS })
  await act(async () => saves[0].resolve(savedWithStock(batch, saves[0])))
  await settle()

  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.type(within(stock).getByRole('textbox', { name: 'Stock batch' }), '8231')
  await user.type(within(stock).getByRole('textbox', { name: 'Stock tags' }), 'NOS, surplus')
  await user.type(within(stock).getByRole('textbox', { name: 'Currency' }), 'aud')
  await user.tab()
  await idle()
  // Input typed while a save is in flight is sent once that save is acknowledged, from the
  // defaults that save left: the operator's own, so the server doesn't refuse them as changed.
  for (let index = 1; index < saves.length; index += 1) {
    const save = saves[index]
    await act(async () => save.resolve(savedWithStock(batch, save)))
    await idle()
  }
  expect(saves.length).toBeGreaterThan(2)
  expect(sentDefaults(saves.at(-1)!)).toEqual({
    batch: { mode: 'set', value: '8231' },
    tags: { mode: 'set', value: ['NOS', 'surplus'] },
    packaging: { mode: 'unset' },
    currency: { mode: 'set', value: 'AUD' },
  })
  expect(saves.at(-1)?.change.stock_defaults?.base).toEqual(sentDefaults(saves.at(-2)!))
})

test('a stock default saved once can be cleared again', async () => {
  const { user, panel } = setup()
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  const field = within(stock).getByRole('textbox', { name: 'Stock batch' })
  await user.type(field, '8231')
  await user.tab()
  await idle()
  for (let index = 0; index < saves.length; index += 1) {
    const save = saves[index]
    await act(async () => save.resolve(savedWithStock(batch, save)))
    await idle()
  }
  expect(saves.at(-1)?.change.stock_defaults?.batch).toEqual({ mode: 'set', value: '8231' })
  const sent = saves.length

  await user.clear(field)
  await user.tab()
  await idle()
  expect(saves.length).toBe(sent + 1)
  expect(saves.at(-1)?.change.stock_defaults).toEqual({
    ...NO_STOCK_DEFAULTS,
    base: { ...NO_STOCK_DEFAULTS, batch: { mode: 'set', value: '8231' } },
  })
})

const withCurrency = (currency: string, revision: string) =>
  ({
    ...batch,
    revision,
    stock: { defaults: { currency: { mode: 'set', value: currency } }, lots: [] },
  }) as unknown as CaptureSnapshotDto

/** The operator's save meets a newer revision, and they keep their edits over it. */
async function keepOverNewer(user: ReturnType<typeof setup>['user']) {
  await idle()
  await act(async () => saves[0].reject(new IntakeRequestError(412, 'revision_conflict')))
  await settle()
  await user.click(
    screen.getByRole('button', { name: 'Keep my edits and save them over the newer version' }),
  )
  await settle()
}

test('a default the operator left alone follows one saved since, with no conflict', async () => {
  let read = withCurrency('AUD', '5')
  const { user, panel, title } = setup({ read: async () => read })
  await user.type(title, ' A')
  await keepOverNewer(user)
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  expect(within(stock).queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('AUD')
  expect(saves[1]).toMatchObject({
    revision: '5',
    change: { settings: { title: { value: 'Two packets A' } } },
  })
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'AUD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })

  // Saved again before this save arrived: the refusal reads it, follows it and resends.
  read = withCurrency('USD', '5')
  await act(async () =>
    saves[1].reject(new IntakeRequestError(409, 'stock_field_changed', undefined, ['currency'])),
  )
  await settle()
  expect(within(stock).queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(saves).toHaveLength(3)
  expect(saves[2]).toMatchObject({ revision: '5' })
  expect(saves[2].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'USD' },
    base: { currency: { mode: 'set', value: 'USD' } },
  })
})

/** The operator typed NZD while another client saved AUD; nothing is sent until they choose. */
async function changedBoth(user: ReturnType<typeof setup>['user'], panel: HTMLElement) {
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.type(within(stock).getByRole('textbox', { name: 'Currency' }), 'NZD')
  await keepOverNewer(user)
  expect(saves).toHaveLength(1)
  const changed = within(stock).getByRole('group', {
    name: 'Currency changed since you started editing',
  })
  expect(changed).toHaveTextContent('now AUD')
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('NZD')
  return changed
}

test('a default the operator changed that was saved since is shown, and they keep their own', async () => {
  const { user, panel } = setup({ read: async () => withCurrency('AUD', '5') })
  const changed = await changedBoth(user, panel)
  await user.click(within(changed).getByRole('button', { name: 'Keep mine' }))
  await idle()
  expect(saves).toHaveLength(2)
  expect(saves[1]).toMatchObject({ revision: '5' })
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'NZD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })
})

test('a lost save is sent again as it was, though the defaults it stood on were read since', async () => {
  const reading = deferred<CaptureSnapshotDto>()
  const { user, title } = setup({ read: () => reading.promise })
  await user.type(title, ' A')
  await idle()
  await act(async () =>
    saves[0].reject(new IntakeRequestError(409, 'stock_field_changed', undefined, ['currency'])),
  )

  // The refusal's read is still on its way when the next save goes and its reply is lost.
  await user.type(title, ' B')
  await idle()

  const sent = ({ change, revision, key }: Save) => structuredClone({ change, revision, key })

  const lost = sent(saves[1])
  await act(async () => saves[1].reject(new TypeError('network')))
  await act(async () => reading.resolve(withCurrency('AUD', '5')))
  await settle()

  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(saves).toHaveLength(3)
  expect(sent(saves[2])).toEqual(lost)
})

test('a default the operator changed that was saved since can be taken in place of theirs', async () => {
  const { user, panel } = setup({ read: async () => withCurrency('AUD', '5') })
  const changed = await changedBoth(user, panel)
  await user.click(within(changed).getByRole('button', { name: 'Take the new value' }))
  await idle()
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('AUD')
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'AUD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })
})

test('stock defaults say they are not applied only when the deployment reports so', () => {
  const note = (stock_details?: boolean) => {
    const cache = createServerQueryClient()
    if (stock_details !== undefined) {
      cache.setQueryData(serverQueryKey(fixtureScope, 'header-connection'), {
        target: { writes: 'owned_test', stock_details },
      })
    }
    const view = render(<Host />, { cache })
    const text = view.getByRole('group', { name: 'Stock defaults for every lot' }).textContent
    view.unmount()
    return text
  }

  expect(note(false)).toContain('Not applied by this deployment yet')
  expect(note(true)).not.toContain('Not applied')
  // Until the connection has answered, it isn't known.
  expect(note()).not.toContain('Not applied')
})

test('clearing a default currency a lot’s price uses is held back with its reason', async () => {
  const lot = (n: number, retired: boolean) => ({
    id: `60000000-0000-4000-8000-00000000000${n}`,
    label: retired ? 'Split tube' : 'Tube of 68000s',
    revision: '1',
    contribution_key: `70000000-0000-4000-8000-00000000000${n}`,
    part_subject_id: null,
    quantity: { mode: 'set', value: '12' },
    location: { mode: 'inherit' },
    ...(retired ? { retired: true } : {}),
  })

  const priced = (n: number) => ({
    lot_id: `60000000-0000-4000-8000-00000000000${n}`,
    price: { mode: 'set', value: { amount: '0.35' } },
  })

  const initial = {
    ...batch,
    lots: [lot(1, false), lot(2, true)],
    stock: { defaults: { currency: { mode: 'set', value: 'AUD' } }, lots: [priced(1), priced(2)] },
  } as unknown as CaptureSnapshotDto
  const { user, panel } = setup({ initial })
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.clear(within(stock).getByRole('textbox', { name: 'Currency' }))
  await user.tab()
  await idle()
  expect(within(stock).getByRole('alert').textContent).toMatch(
    /Tube of 68000s has a unit price that uses the default currency/,
  )
  expect(saves).toHaveLength(0)
})
