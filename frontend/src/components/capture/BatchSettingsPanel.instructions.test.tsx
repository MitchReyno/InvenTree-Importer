import { nextCapture } from '@invimport/contracts/testing'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, OperatorReviewDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { SettingsPorts } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { changedValues } from '#/test/saved-settings'
import { BatchSettingsPanel } from './BatchSettingsPanel'
import {
  batch,
  Host,
  idle,
  installBatchSettingsPanelTest,
  instruction,
  instructs,
  latest,
  nextSnapshot,
  review,
  savedRevision,
  saves,
  settle,
  setup,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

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

test('the instructions lane registers when the review projection arrives after Capture', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Host withoutReview />)
  view.rerender(<Host operatorReview={review} />)
  await settle()
  await user.type(screen.getByRole('textbox', { name: 'Custom instructions' }), 'Keep reels apart.')
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(instructs.map((item) => item.text)).toEqual(['Keep reels apart.'])
})
