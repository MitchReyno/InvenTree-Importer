import { OPERATOR_LOT } from '@invimport/contracts/testing'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Profiler } from 'react'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { CatalogueClient } from '#/catalogue/types'
import { render } from '#/test/render'
import { changedValues } from '#/test/saved-settings'
import { CaptureWorkspace } from './CaptureWorkspace'
import { BatchCommandsProvider, UpdateHealthContext } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import {
  batch,
  Host,
  idle,
  installBatchSettingsPanelTest,
  instructs,
  keepButton,
  nextSnapshot,
  refuse,
  savedRevision,
  saves,
  settle,
  setup,
  titleOf,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

/** Capture names its unsaved settings for the batch's notice. */
const settingsChange = { label: 'the batch settings', discard: expect.any(Function) }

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

test('keeping edits leaves every setting the operator never changed as the other client saved it', async () => {
  const newer = {
    ...batch,
    revision: '5',
    title: 'Their title',
    setting_notes: [
      {
        scope: 'batch',
        text: 'Their note',
        version: '5',
        actor_id: batch.actor_id,
        created_at: '',
      },
    ],
  } as CaptureSnapshotDto
  const { user, panel } = setup({ read: async () => newer })
  const tag = within(panel).getByRole('textbox', { name: 'Add a tag to every Part' })
  await user.type(tag, 'bench{Enter}')
  await settle()
  await refuse(saves[0])
  await user.click(keepButton())
  await settle()
  expect(saves[1]).toMatchObject({ revision: '5' })
  expect(changedValues(saves[1].change)).toEqual({ shared_tags: ['bench'] })
  expect(screen.getByLabelText('Batch title')).toHaveValue('Their title')
  expect(screen.getByLabelText('Notes for the whole batch')).toHaveValue('Their note')
})

test('a kept title put back after its save failed shows the newer one it was to replace', async () => {
  const { user, title } = setup({
    read: async () => ({ ...batch, title: 'Their title', revision: '5' }),
  })
  await user.type(title, ' A')
  await idle()
  await refuse(saves[0])
  await user.click(keepButton())
  await settle()
  await act(async () => saves[1].reject(new IntakeRequestError(409, 'stored_data_damaged')))
  await user.type(title, 'B')
  fireEvent.change(title, { target: { value: batch.title } })
  await idle()
  expect(title).toHaveValue('Their title')
  expect(saves).toHaveLength(2)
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
