import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import type {
  RawOutputMetaDto,
  RawOutputTurnDto,
  RawOutputTurnListDto,
  RawOutputTurnSummaryDto,
} from '@invimport/contracts'
import type { QueryClient } from '@tanstack/react-query'
import { render } from '#/test/render'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from '#/queries/client'
import { RawOutputButton } from './RawOutputButton'
import type { RawOutputReader } from './RawOutputDialog'

/** An attempt ID as the routes accept it (`Id`). */
const ATTEMPT = '90000000-0000-4000-8000-000000000001'
const NEXT_ATTEMPT = '90000000-0000-4000-8000-000000000002'

const META: RawOutputMetaDto = {
  stdout: {
    bytes_read: 20,
    bytes_kept: 20,
    bytes_omitted: 0,
    bytes_refused: 0,
    lines_read: 2,
    lines_omitted: 0,
  },
  stderr: { bytes_read: 5, bytes_kept: 5, bytes_omitted: 0, bytes_refused: 0 },
  redactions: 0,
  incomplete: false,
}

type AvailableSummary = Extract<RawOutputTurnSummaryDto, { available: true }>

function summary(turn: string, meta: RawOutputMetaDto = META): AvailableSummary {
  return {
    turn,
    available: true,
    provider: 'claude',
    settled_state: 'failed',
    captured_at: '2026-12-11T01:02:03.000Z',
    meta,
  }
}

function text(turn: string, meta: RawOutputMetaDto = META): RawOutputTurnDto {
  return {
    ...summary(turn, meta),
    stdout: `stdout of turn ${turn}`,
    stderr: `stderr of turn ${turn}`,
  }
}

function reader(list: RawOutputTurnListDto, turns: Record<string, RawOutputTurnDto> = {}) {
  return {
    rawOutput: vi.fn<RawOutputReader['rawOutput']>().mockResolvedValue(list),
    rawOutputTurn: vi
      .fn<RawOutputReader['rawOutputTurn']>()
      .mockImplementation(async (_attempt, turn) => turns[turn] ?? { turn, available: false }),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function open(read: RawOutputReader, cache?: QueryClient) {
  const user = userEvent.setup()
  render(<RawOutputButton attemptId={ATTEMPT} reader={read} />, { cache })
  await user.click(screen.getByRole('button', { name: 'Raw output' }))
  return { user, dialog: await screen.findByRole('dialog', { name: /Raw output/ }) }
}

test('nothing is read until the dialog opens, and the newest turn is shown first', async () => {
  const read = reader({ turn_count: '2', turns: [summary('2'), summary('1')] }, { '2': text('2') })
  const user = userEvent.setup()
  render(<RawOutputButton attemptId={ATTEMPT} reader={read} />)
  expect(read.rawOutput).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Raw output' }))

  const dialog = await screen.findByRole('dialog', { name: /Raw output/ })
  expect(within(dialog).getByText('stdout of turn 2')).toBeInTheDocument()
  // Every turn's text carries the redaction limit, even with nothing else to note.
  const notes = within(dialog).getByRole('list', { name: 'Notes on this output' })
  expect(within(notes).getAllByRole('listitem')).toHaveLength(1)
  expect(within(notes).getByText(/Redaction is best effort/)).toBeInTheDocument()
  expect(read.rawOutput).toHaveBeenCalledWith(ATTEMPT, expect.any(AbortSignal))
  expect(read.rawOutputTurn).toHaveBeenCalledTimes(1)
  expect(read.rawOutputTurn).toHaveBeenCalledWith(ATTEMPT, '2', expect.any(AbortSignal))
})

test("a current failure's turn, the newest, is selected even when it has no saved output", async () => {
  const read = reader(
    {
      turn_count: '3',
      turns: [{ turn: '3', available: false }, summary('2'), summary('1')],
      failure_turn: '3',
    },
    { '2': text('2') },
  )

  const { dialog } = await open(read)

  expect(await within(dialog).findByText(/No output is saved for this turn/)).toBeInTheDocument()
  expect(within(dialog).getByRole('combobox', { name: 'Turn' })).toHaveValue('3')
  // A turn the list already shows as unavailable is never read.
  expect(read.rawOutputTurn).not.toHaveBeenCalled()
})

test('choosing an older turn reads only that turn', async () => {
  const read = reader(
    { turn_count: '2', turns: [summary('2'), summary('1')] },
    { '1': text('1'), '2': text('2') },
  )
  const { user, dialog } = await open(read)
  await within(dialog).findByText('stdout of turn 2')

  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Turn' }), '1')

  expect(await within(dialog).findByText('stdout of turn 1')).toBeInTheDocument()
  expect(read.rawOutputTurn.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [ATTEMPT, '2'],
    [ATTEMPT, '1'],
  ])
})

test('stderr shows when chosen', async () => {
  const read = reader({ turn_count: '1', turns: [summary('1')] }, { '1': text('1') })
  const { user, dialog } = await open(read)
  await within(dialog).findByText('stdout of turn 1')

  await user.click(within(dialog).getByRole('button', { name: 'stderr' }))

  expect(within(dialog).getByText('stderr of turn 1')).toBeInTheDocument()
  expect(within(dialog).queryByText('stdout of turn 1')).not.toBeInTheDocument()
})

test('a session with no turns says so', async () => {
  const read = reader({ turn_count: '0', turns: [] })

  const { dialog } = await open(read)

  expect(await within(dialog).findByText('This session has no turns yet.')).toBeInTheDocument()
  expect(read.rawOutputTurn).not.toHaveBeenCalled()
})

test('more turns than the list holds are named as not shown', async () => {
  const turns = Array.from({ length: 50 }, (_, index) => ({
    turn: String(51 - index),
    available: false as const,
  }))
  const read = reader({ turn_count: '51', turns })

  const { dialog } = await open(read)

  expect(
    await within(dialog).findByText(
      'Showing the newest 50 of 51 turns. Older turns are not shown.',
    ),
  ).toBeInTheDocument()
  expect(within(dialog).getAllByRole('option')).toHaveLength(50)
})

test('notes name omitted, refused, redacted, withheld and unsaved output', async () => {
  const meta: RawOutputMetaDto = {
    // As the recorder counts them: what was read covers what was kept, omitted and refused.
    stdout: {
      bytes_read: 4106,
      bytes_kept: 2048,
      bytes_omitted: 2048,
      bytes_refused: 10,
      lines_read: 40,
      lines_omitted: 12,
    },
    stderr: { bytes_read: 312, bytes_kept: 5, bytes_omitted: 300, bytes_refused: 7 },
    redactions: 3,
    incomplete: true,
  }
  const read = reader({ turn_count: '1', turns: [summary('1', meta)] }, { '1': text('1', meta) })

  const { dialog } = await open(read)

  const notes = await within(dialog).findByRole('list', { name: 'Notes on this output' })
  expect(
    within(notes).getByText(/12 lines \(2\.0 KiB\) from the middle of stdout were not kept/),
  ).toBeInTheDocument()
  expect(within(notes).getByText(/The first 300 B of stderr were not kept/)).toBeInTheDocument()
  expect(
    within(notes).getByText(
      '10 B of stdout the recorder refused were left out; markers in the text say where.',
    ),
  ).toBeInTheDocument()
  // Stderr's refusals leave no marker in the text, so its note points to none.
  expect(
    within(notes).getByText('7 B of stderr the recorder refused were left out.'),
  ).toBeInTheDocument()
  expect(within(notes).getByText(/3 credential values were replaced/)).toBeInTheDocument()
  expect(within(notes).getByText(/This record is marked incomplete/)).toBeInTheDocument()
  expect(within(notes).getByText(/Redaction is best effort/)).toBeInTheDocument()
})

/** A turn whose record holds no text, as `meta` describes it. */
function textless(meta: RawOutputMetaDto) {
  const empty = { ...text('1', meta), stdout: '', stderr: '' }
  return reader({ turn_count: '1', turns: [summary('1', meta)] }, { '1': empty })
}

test('a withheld turn says why it has no text, and points to no markers', async () => {
  const withheld: RawOutputMetaDto = {
    ...META,
    stdout: { ...META.stdout, bytes_kept: 0, bytes_refused: 7 },
    stderr: { ...META.stderr, bytes_kept: 0 },
    withheld: 'credentials_unestablished',
  }

  const { dialog } = await open(textless(withheld))

  expect(await within(dialog).findByText(/This turn’s text was withheld/)).toBeInTheDocument()
  expect(
    within(dialog).getByText('7 B of stdout the recorder refused were left out.'),
  ).toBeInTheDocument()
})

const NOTHING = { bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 }
const NO_LINES = { lines_read: 0, lines_omitted: 0 }

test.each<[string, Partial<RawOutputMetaDto>, { stdout: string; stderr: string }]>([
  [
    'a turn that printed nothing',
    { stdout: { ...NOTHING, ...NO_LINES }, stderr: NOTHING },
    { stdout: 'Nothing was printed to stdout.', stderr: 'Nothing was printed to stderr.' },
  ],
  [
    'a withheld turn that printed to stdout alone',
    {
      stdout: { ...NOTHING, bytes_read: 2048, lines_read: 4, lines_omitted: 0 },
      stderr: NOTHING,
      withheld: 'credentials_unestablished',
    },
    {
      stdout: 'Text was withheld: this turn printed 2.0 KiB to stdout.',
      stderr: 'Nothing was printed to stderr.',
    },
  ],
  [
    // Blank stdout lines are read and skipped; stderr past the work budget is omitted whole.
    'a turn whose text was not kept',
    {
      stdout: { ...NOTHING, ...NO_LINES, bytes_read: 3 },
      stderr: { ...NOTHING, bytes_read: 300, bytes_omitted: 300 },
      incomplete: true,
    },
    {
      stdout: 'No text was kept: this turn printed 3 B to stdout.',
      stderr: 'No text was kept: this turn printed 300 B to stderr.',
    },
  ],
])('%s says so in each empty pane', async (_, changes, words) => {
  const { user, dialog } = await open(textless({ ...META, ...changes }))

  // Read whole, so a second, contradicting line in the pane fails.
  expect(await within(dialog).findByLabelText('stdout')).toHaveTextContent(
    new RegExp(`^${words.stdout}$`),
  )
  await user.click(within(dialog).getByRole('button', { name: 'stderr' }))
  expect(within(dialog).getByLabelText('stderr')).toHaveTextContent(new RegExp(`^${words.stderr}$`))
})

test('Copy copies the shown stream, and Download saves it as a text file', async () => {
  const older = ['3', '2', '1'].map((turn) => ({ turn, available: false as const }))
  const read = reader({ turn_count: '4', turns: [summary('4'), ...older] }, { '4': text('4') })
  const { user, dialog } = await open(read)
  await within(dialog).findByText('stdout of turn 4')
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const createObjectURL = vi.fn().mockReturnValue('blob:raw-output')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  await user.click(within(dialog).getByRole('button', { name: 'Copy' }))
  await user.click(within(dialog).getByRole('button', { name: 'Download' }))

  expect(writeText).toHaveBeenCalledWith('stdout of turn 4')
  const blob = createObjectURL.mock.calls[0][0] as Blob
  expect(await blob.text()).toBe('stdout of turn 4')
  const anchor = click.mock.contexts[0] as HTMLAnchorElement
  expect(anchor.download).toBe('turn-4-stdout.txt')
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:raw-output')
})

test('a failed list read says the output is unavailable', async () => {
  const read = reader({ turn_count: '0', turns: [] })
  read.rawOutput.mockRejectedValue(new Error('offline'))

  const { dialog } = await open(read)

  expect(
    await within(dialog).findByText('Raw output is unavailable right now.'),
  ).toBeInTheDocument()
})

test('closing keeps nothing: no read stays cached, and opening again reads afresh', async () => {
  const read = reader({ turn_count: '1', turns: [summary('1')] }, { '1': text('1') })
  const cache = createServerQueryClient()
  const { user, dialog } = await open(read, cache)
  await within(dialog).findByText('stdout of turn 1')

  const rawOutputQueries = () =>
    cache
      .getQueryCache()
      .getAll()
      .filter((query) => JSON.stringify(query.queryKey).includes('raw-output'))

  expect(rawOutputQueries()).toHaveLength(2)

  await user.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(rawOutputQueries()).toHaveLength(0))
  await user.click(screen.getByRole('button', { name: 'Raw output' }))

  const reopened = await screen.findByRole('dialog', { name: /Raw output/ })
  await within(reopened).findByText('stdout of turn 1')
  expect(read.rawOutput).toHaveBeenCalledTimes(2)
  expect(read.rawOutputTurn).toHaveBeenCalledTimes(2)
})

test('closing while a read is in flight cancels it and keeps nothing', async () => {
  const read = reader({ turn_count: '0', turns: [] })
  const signals: (AbortSignal | undefined)[] = []
  read.rawOutput.mockImplementation(
    (_attempt, signal) =>
      new Promise((_resolve, reject) => {
        signals.push(signal)
        signal?.addEventListener('abort', () => reject(signal.reason))
      }),
  )
  const cache = createServerQueryClient()
  const { user, dialog } = await open(read, cache)
  await waitFor(() => expect(signals).toHaveLength(1))

  await user.click(within(dialog).getByRole('button', { name: 'Close' }))

  await waitFor(() => expect(signals[0]?.aborted).toBe(true))
  await waitFor(() => expect(cache.getQueryCache().getAll()).toHaveLength(0))
  await user.click(screen.getByRole('button', { name: 'Raw output' }))
  await waitFor(() => expect(read.rawOutput).toHaveBeenCalledTimes(2))
})

test('a turn the refreshed list reads as expired shows no text and no export', async () => {
  const available = { turn_count: '1', turns: [summary('1')] }
  const expired = { turn_count: '1', turns: [{ turn: '1', available: false as const }] }
  const read = reader(available, { '1': text('1') })
  const cache = createServerQueryClient()
  const { dialog } = await open(read, cache)
  await within(dialog).findByText('stdout of turn 1')

  read.rawOutput.mockResolvedValue(expired)
  await act(() => cache.invalidateQueries())

  expect(await within(dialog).findByText(/No output is saved for this turn/)).toBeInTheDocument()
  expect(within(dialog).queryByText('stdout of turn 1')).not.toBeInTheDocument()
  expect(within(dialog).queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
})

test('a list or turn read again says so, then that it couldn’t be', async () => {
  const read = reader({ turn_count: '1', turns: [summary('1')] }, { '1': text('1') })
  const cache = createServerQueryClient()
  const { dialog } = await open(read, cache)
  await within(dialog).findByText('stdout of turn 1')
  expect(within(dialog).queryByText('Updating…')).toBeNull()

  const again = deferred<RawOutputTurnListDto>()
  read.rawOutput.mockReturnValue(again.promise)
  act(() => void cache.invalidateQueries())
  expect(await within(dialog).findByText('Updating…')).toBeVisible()
  await act(async () => {
    again.reject(new Error('offline'))
    await again.promise.catch(() => undefined)
  })
  expect(await within(dialog).findByText('Status unavailable')).toBeVisible()
  expect(within(dialog).getByText('stdout of turn 1')).toBeVisible()
})

test('a session isn’t said to have no turns while its list is read again', async () => {
  const read = reader({ turn_count: '0', turns: [] })
  const cache = createServerQueryClient()
  const { dialog } = await open(read, cache)
  await within(dialog).findByText('This session has no turns yet.')
  read.rawOutput.mockReturnValue(new Promise(() => undefined))
  act(() => void cache.invalidateQueries())
  expect(await within(dialog).findByText('Updating…')).toBeVisible()
  expect(within(dialog).queryByText('This session has no turns yet.')).toBeNull()
})

test('output saved after the dialog opened shows by itself, and a failed check isn’t taken for none', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const read = reader(
    { turn_count: '1', turns: [{ turn: '1', available: false }] },
    { '1': text('1') },
  )
  render(<RawOutputButton attemptId={ATTEMPT} reader={read} />)
  fireEvent.click(screen.getByRole('button', { name: 'Raw output' }))
  const dialog = await screen.findByRole('dialog', { name: /Raw output/ })
  expect(await within(dialog).findByText(/No output is saved for this turn/)).toBeVisible()

  read.rawOutput.mockRejectedValueOnce(new Error('offline'))
  await act(() => vi.advanceTimersByTimeAsync(3_000))
  expect(within(dialog).getByText('Status unavailable')).toBeVisible()
  expect(within(dialog).queryByText(/No output is saved for this turn/)).toBeNull()

  read.rawOutput.mockResolvedValue({ turn_count: '1', turns: [summary('1')] })
  await act(() => vi.advanceTimersByTimeAsync(3_000))
  expect(await within(dialog).findByText('stdout of turn 1')).toBeVisible()
  const reads = read.rawOutput.mock.calls.length
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(read.rawOutput).toHaveBeenCalledTimes(reads)
})

test('a refused copy says so', async () => {
  const read = reader({ turn_count: '1', turns: [summary('1')] }, { '1': text('1') })
  const { user, dialog } = await open(read)
  await within(dialog).findByText('stdout of turn 1')
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))

  await user.click(within(dialog).getByRole('button', { name: 'Copy' }))

  expect(
    await within(dialog).findByText("Couldn't copy: the browser refused clipboard access."),
  ).toBeInTheDocument()
})

test('an open dialog stays on the attempt it opened for when the row moves to a new one', async () => {
  const read = reader({ turn_count: '0', turns: [] })
  const user = userEvent.setup()
  const { rerender } = render(<RawOutputButton attemptId={ATTEMPT} reader={read} />)
  await user.click(screen.getByRole('button', { name: 'Raw output' }))
  await screen.findByText('This session has no turns yet.')

  rerender(<RawOutputButton attemptId={NEXT_ATTEMPT} reader={read} />)

  expect(screen.getByRole('dialog', { name: /Raw output/ })).toBeInTheDocument()
  expect(read.rawOutput.mock.calls.map((call) => call[0])).toEqual([ATTEMPT])
})

test('a chosen turn the refreshed list no longer holds falls back to the newest', async () => {
  // The list holds the newest 50 turns, so turn 51 pushes turn 1 out of it.
  const listed = (newest: number) =>
    Array.from({ length: 50 }, (_, index) => summary(String(newest - index)))

  const turns = Object.fromEntries(['1', '50', '51'].map((turn) => [turn, text(turn)]))
  const read = reader({ turn_count: '50', turns: listed(50) }, turns)
  const cache = createServerQueryClient()
  const { user, dialog } = await open(read, cache)
  await within(dialog).findByText('stdout of turn 50')
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Turn' }), '1')
  await within(dialog).findByText('stdout of turn 1')

  read.rawOutput.mockResolvedValue({ turn_count: '51', turns: listed(51) })
  await act(() => cache.invalidateQueries())

  expect(await within(dialog).findByText('stdout of turn 51')).toBeInTheDocument()
  expect(within(dialog).getByRole('combobox', { name: 'Turn' })).toHaveValue('51')
})
