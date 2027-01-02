import { nextCapture } from '@invimport/contracts/testing'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, OperatorReviewDto } from '@invimport/contracts'
import type { SettingsPorts } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { BatchSettingsPanel } from './BatchSettingsPanel'
import {
  batch,
  Host,
  idle,
  installBatchSettingsPanelTest,
  instruction,
  instructs,
  keepButton,
  latest,
  nextSnapshot,
  refuse,
  review,
  savedRevision,
  saves,
  settle,
  setup,
  titleOf,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

const instructionsField = () => screen.getByRole('textbox', { name: 'Custom instructions' })

/** The batch's review at `revision`, whose instructions were saved by the save that made it. */
const reviewAt = (revision: string, text: string): OperatorReviewDto => ({
  ...review,
  revision,
  instructions: [instruction(text, (BigInt(revision) - 1n).toString())],
})

/** The batch after another client's saves. */
const newerBatch = { ...batch, revision: '5' }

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
  expect(instructs[1]).toMatchObject({ text: 'Mine', base: 'Theirs', revision: '5' })
  expect(saves).toHaveLength(0)
})

const saveSettings = async () => {
  await act(async () => saves[0].resolve(nextSnapshot(newerBatch, saves[0])))
  await settle()
}

/** An edit of "One" is refused and kept over "Two", behind a title that is on its way. */
async function keepInstructions() {
  const read = async () => latest ?? newerBatch

  const savedReview = reviewAt('5', 'Two')
  const page = setup({ read, savedReview, operatorReview: reviewAt('1', 'One') })
  await page.user.type(instructionsField(), '!')
  await idle()
  await refuse(instructs[0])
  await page.user.type(page.title, ' A')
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

test('kept instructions put back before they are sent show the newer ones, and send nothing', async () => {
  const { user, show } = await keepInstructions()
  await user.type(instructionsField(), '{Backspace}')
  expect(instructionsField()).toHaveValue('Two')
  await saveSettings()
  await idle()
  expect(instructs).toHaveLength(1)
  show({ operatorReview: reviewAfterKeep })

  await user.type(instructionsField(), '?')
  await idle()
  expect(instructs[1]).toMatchObject({ text: 'Two?', base: 'Two', revision: '6' })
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

test('discarding kept instructions shows the ones they were to replace', async () => {
  const { user, show } = await keepInstructions()
  show({ withoutReview: true, connected: false })
  await saveSettings()
  await user.click(screen.getByRole('button', { name: 'Discard unsent settings edits' }))
  expect(instructionsField()).toHaveValue('Two')
  show({ withoutReview: true })
  await settle()
  await user.type(instructionsField(), '?')
  await idle()
  expect(instructs[1]).toMatchObject({ text: 'Two?', base: 'Two' })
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

/** A title edit met a newer batch, and the operator kept it: its read is still on the way. */
async function keepWhileReading() {
  const read = deferred<CaptureSnapshotDto>()
  const reads = vi.fn(() => read.promise)
  const page = setup({ read: reads })
  await page.user.type(page.title, ' A')
  await idle()
  await refuse(saves[0])
  // The refusal reads the newer batch too.
  reads.mockClear()
  await page.user.click(keepButton())
  return {
    ...page,
    reads,
    read,
    async answer() {
      await act(async () => read.resolve({ ...batch, revision: '5', title: 'Other operator' }))
      await settle()
    },
  }
}

test('edits are kept once, however often it is asked', async () => {
  const { user, read, reads } = await keepWhileReading()
  expect(keepButton()).toHaveAttribute('aria-busy', 'true')
  await user.click(keepButton())
  expect(reads).toHaveBeenCalledTimes(1)

  await act(async () => read.reject(new TypeError('network')))
  await settle()
  expect(keepButton()).not.toHaveAttribute('aria-busy')
})

test('a draft put back while what is saved is being read follows it, and sends nothing', async () => {
  const { user, title, answer } = await keepWhileReading()
  await user.type(title, '{Backspace}{Backspace}')
  await answer()
  await idle()
  expect(title).toHaveValue('Other operator')
  expect(saves).toHaveLength(1)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a draft changed while what is saved is being read has to be kept again', async () => {
  const { user, title, answer } = await keepWhileReading()
  await user.type(title, 'B')
  await answer()
  await idle()
  expect(title).toHaveValue('Two packets AB')
  expect(saves).toHaveLength(1)
  await user.click(keepButton())
  await settle()
  expect(saves[1].change.settings.title).toEqual({
    base: 'Other operator',
    value: 'Two packets AB',
  })
})

test('text being composed when what is saved arrives has to be kept again', async () => {
  const { user, title, answer } = await keepWhileReading()
  fireEvent.compositionStart(title)
  fireEvent.change(title, { target: { value: 'Two packets 電子' } })
  await answer()
  fireEvent.compositionEnd(title)
  await idle()
  expect(title).toHaveValue('Two packets 電子')
  expect(saves).toHaveLength(1)
  await user.click(keepButton())
  await settle()
  expect(titleOf(saves[1])).toBe('Two packets 電子')
})

test('nothing is kept while a field is being composed, even before its text changes', async () => {
  const { title, answer } = await keepWhileReading()
  fireEvent.compositionStart(title)
  await answer()
  expect(screen.getByRole('alert')).toHaveTextContent('another change was saved first')
  fireEvent.compositionEnd(title)
  await idle()
  expect(saves).toHaveLength(1)
  expect(keepButton()).toBeEnabled()
})

test('a kept draft changed before its save is answered is compared with what the operator saw', async () => {
  const { user, title, answer } = await keepWhileReading()
  await answer()
  await user.type(title, 'B')
  await refuse(saves[1])
  await idle()
  expect(saves).toHaveLength(2)
  expect(title).toHaveValue('Two packets AB')
  expect(keepButton()).toBeEnabled()
})

/** An edit of "One" is refused, and Keep's reads answer only when the test says so. */
async function refusedInstructions() {
  const [reviewRead, batchRead] = [deferred<OperatorReviewDto>(), deferred<CaptureSnapshotDto>()]
  const page = setup({
    read: () => batchRead.promise,
    readReview: () => reviewRead.promise,
    operatorReview: reviewAt('1', 'One'),
  })
  await page.user.type(instructionsField(), '!')
  await idle()
  await refuse(instructs[0], 'instructions_changed')
  return {
    ...page,
    reviewAnswers: () => act(async () => reviewRead.resolve(reviewAt('5', 'Two'))),
    batchAnswers: () => act(async () => batchRead.resolve(newerBatch)),
  }
}

test('instructions put back while the conflict waits need no choice, and send nothing', async () => {
  const { user } = await refusedInstructions()
  await user.type(instructionsField(), '{Backspace}')
  await idle()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(instructs).toHaveLength(1)
})

test.each(['review', 'batch'])(
  'instructions put back while Keep reads the %s follow the newer ones',
  async (during) => {
    const { user, view, reviewAnswers, batchAnswers } = await refusedInstructions()
    await user.click(keepButton())
    if (during === 'batch') {
      await reviewAnswers()
    }
    await user.type(instructionsField(), '{Backspace}')
    await reviewAnswers()
    await batchAnswers()
    await idle()
    // Nothing is left to keep, so they follow the review the page reads for itself.
    view.rerender(<Host operatorReview={reviewAt('5', 'Two')} />)
    await settle()
    expect(instructionsField()).toHaveValue('Two')
    expect(instructs).toHaveLength(1)
  },
)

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
