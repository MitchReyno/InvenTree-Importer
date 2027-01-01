import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import {
  validate,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type MatchCheckReceiptDto,
  type MatchLotDto,
  type MatchQuestionDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import { matchLot, matchOutcome, matchPart, matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { ProcessingMatch } from './ProcessingMatch'

const question = matchQuestion()
const LOT_A = question.lot_id
const LOT_B = '20000000-0000-4000-8000-00000000000b'
const batch = {
  id: H.batch,
  revision: '7',
  archived: false,
  lots: [
    { id: LOT_A, label: 'Packet A' },
    { id: LOT_B, label: 'Packet B' },
  ],
} as unknown as CaptureSnapshotDto

const second = matchQuestion({
  id: '60000000-0000-4000-8000-000000000002',
  lot_id: LOT_B,
  title: 'Is this IC-2?',
  candidates: [matchPart({ part: { pk: '145', name: 'NE555', ipn: 'IC-2', has_image: false } })],
})
const checked: MatchCheckReceiptDto = {
  batch_id: H.batch,
  lots: [{ lot_id: LOT_A, generation: '3' }],
}

const asking = (asked: MatchQuestionDto) =>
  matchLot({ lot_id: asked.lot_id, state: 'question', question_id: asked.id })

let cache = createServerQueryClient()

beforeEach(() => {
  cache = createServerQueryClient()
})

/** Match over a server whose answer the test can change. */
async function show({
  lots = [matchLot()],
  questions = [],
  questionId,
  archived = false,
  displayOnly = false,
  processing = {},
  retired = [],
  available = true,
  shown = {},
  captureFailed = false,
}: {
  lots?: MatchLotDto[]
  questions?: MatchQuestionDto[]
  questionId?: string
  archived?: boolean
  displayOnly?: boolean
  processing?: Partial<Parameters<typeof ProcessingMatch>[0]['processing']>
  retired?: string[]
  available?: boolean
  /** What the batch's newest read has that the page's own batch doesn't. */
  shown?: Partial<CaptureSnapshotDto>
  captureFailed?: boolean
} = {}) {
  const server = { lots, questions, fails: false }
  const receipt = { batch_id: H.batch, question_ids: [question.id], capture_revision: '7' }
  const client = {
    match: vi.fn(async (): Promise<BatchMatchDto> => {
      if (server.fails) {
        throw new Error('down')
      }

      const read: BatchMatchDto = {
        batch_id: H.batch,
        capture_revision: '7',
        lots: server.lots,
        questions: server.questions,
      }
      validate('BatchMatch', read)

      return read
    }),
    checkMatches: vi.fn<NonNullable<ProcessingClient['checkMatches']>>(async () => checked),
    reopenMatch: vi.fn<NonNullable<ProcessingClient['reopenMatch']>>(async () => checked),
    answerMatches: vi.fn<NonNullable<ProcessingClient['answerMatches']>>(async () => ({
      ...receipt,
      question_ids: [question.id, second.id],
      capture_revision: '8',
    })),
    answerMatch: vi.fn<NonNullable<ProcessingClient['answerMatch']>>(async () => receipt),
  }
  const onSaved = vi.fn(async () => {})
  render(
    <ProcessingMatch
      batch={{ ...batch, archived }}
      client={(available ? client : {}) as unknown as ProcessingClient}
      questionId={questionId}
      retiredLotIds={new Set(retired)}
      shownBatch={{ ...batch, archived, ...shown }}
      captureFailed={captureFailed}
      processing={{ archived, settledNow: () => true, ...processing }}
      displayOnly={displayOnly}
      dirty={false}
      onDirtyChange={vi.fn()}
      onSaved={onSaved}
    />,
    { cache },
  )
  if (available) {
    await screen.findByRole('region', { name: 'Lots and their matches' })
  }

  return { server, client, onSaved }
}

const button = (name: string) => screen.getByRole('button', { name })

const press = (name: string) => userEvent.click(button(name))

const all = 'Check InvenTree again'

const summary = () =>
  [...screen.getByLabelText('Match summary').children].map((pill) => pill.textContent)

test('a setup without Match says so', async () => {
  await show({ available: false })
  expect(screen.getByText(/^.?Match isn’t available in this setup/)).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

test('every lot is listed and counted by its result, retired ones left out', async () => {
  await show({
    lots: [asking(question), matchLot({ lot_id: LOT_B, state: 'unavailable' })],
    questions: [question],
    retired: [LOT_B],
  })
  expect(screen.getByText(/1 lot$/)).toBeVisible()
  expect(screen.queryByText('Packet B')).toBeNull()
  expect(summary()).toEqual([expect.stringContaining('1 need you')])
})

test.each<[string, MatchLotDto]>([
  ['1 new', matchLot({ outcome: matchOutcome() })],
  ['1 searching', matchLot({ state: 'searching' })],
  ['1 couldn’t search', matchLot({ state: 'unavailable' })],
])('a lone lot is counted as “%s” and nothing else', async (words, lot) => {
  await show({ lots: [lot] })
  expect(summary()).toEqual([expect.stringContaining(words)])
  expect(screen.getByText(/2 lots$/)).toBeVisible()
})

test('a lot being searched offers no second search', async () => {
  await show({ lots: [matchLot({ state: 'searching' })] })
  expect(screen.queryByRole('button', { name: /Packet A/ })).toBeNull()
})

test('checking again asks for the whole batch, under one key', async () => {
  const { client } = await show({ lots: [] })
  await press(all)
  expect(client.checkMatches).toHaveBeenCalledExactlyOnceWith(
    H.batch,
    { scope: 'batch' },
    expect.any(String),
  )
  // The table is read again for what the check changed.
  await waitFor(() => expect(client.match).toHaveBeenCalledTimes(2))
})

test('checking again is offered before the page knows of any lot, since the server finds them', async () => {
  const { client } = await show({ lots: [], retired: [LOT_A, LOT_B] })
  await press(all)
  expect(client.checkMatches.mock.calls.map((call) => call[1])).toEqual([{ scope: 'batch' }])
})

test('Processing’s read says if the batch is archived, whatever Capture’s still says', async () => {
  await show({ processing: { archived: true } })
  expect(button(all)).toHaveAccessibleDescription('Resume the batch to change its matches.')
})

test('a check waits for Processing’s read after a live hint, as shown and at the press', async () => {
  const { client } = await show({ processing: { settledNow: () => false } })
  await press(all)
  await press('Search again: Packet A')
  expect(client.checkMatches).not.toHaveBeenCalled()
  cleanup()

  for (const reason of ['Updating…', 'Status unavailable'] as const) {
    await show({ processing: { unavailableReason: reason } })
    expect(button(all)).toHaveAccessibleDescription(reason)
    cleanup()
  }
})

const table = () => within(screen.getByRole('region', { name: 'Lots and their matches' }))

test('a batch and matches read together are current, so a lot without a match was never searched', async () => {
  await show()
  expect(table().getByText('Not searched yet')).toBeVisible()
  expect(screen.queryByText('Updating…')).toBeNull()
})

test.each([
  ['the batch was read later', { shown: { revision: '8' } }, 'Updating…'],
  ['Processing named a newer batch', { processing: { captureRevision: '8' } }, 'Updating…'],
  ['the batch can’t be read', { captureFailed: true }, 'Status unavailable'],
])('when %s, no lot is called unsearched', async (_why, reads, said) => {
  await show(reads)
  // Beside the lot count, and for the lot itself.
  expect(screen.getAllByText(said)).toHaveLength(2)
  expect(table().getByText(said)).toBeVisible()
  expect(table().queryByText('Not searched yet')).toBeNull()
})

test('a lot added while Match can’t be read isn’t called unsearched', async () => {
  const { server } = await show()
  server.fails = true
  await act(() => cache.invalidateQueries().catch(() => {}))
  const added = table().getByRole('row', { name: /Packet B/ })
  await waitFor(() => expect(added).toHaveTextContent('–Status unavailable'), { timeout: 5000 })
  expect(table().queryByText('Not searched yet')).toBeNull()
})

test('while a draft holds the page at an older batch, the newest read’s lots are listed', async () => {
  const half = { ...batch.lots[1], id: '20000000-0000-4000-8000-00000000000c', label: 'First half' }
  await show({
    shown: { revision: '7', lots: [batch.lots[0], { ...batch.lots[1], retired: true }, half] },
    retired: [LOT_B],
  })
  expect(table().getByText('First half')).toBeVisible()
  expect(table().queryByText('Packet B')).toBeNull()
  expect(screen.getByText(/2 lots$/)).toBeVisible()
})

test('before Match is first read, the lot count says so once the batch can’t be read', async () => {
  const reading = deferred<BatchMatchDto>()
  render(
    <ProcessingMatch
      batch={batch}
      client={{ match: () => reading.promise } as unknown as ProcessingClient}
      retiredLotIds={new Set()}
      shownBatch={batch}
      captureFailed
      processing={{ archived: false, settledNow: () => true }}
      displayOnly={false}
      dirty={false}
      onDirtyChange={vi.fn()}
      onSaved={vi.fn()}
    />,
    { cache },
  )
  expect(screen.getByText(/2 lots$/)).toBeVisible()
  expect(screen.getByText('Status unavailable')).toBeVisible()
})

test('a lot’s own Search sends only that lot', async () => {
  const { client } = await show({ lots: [] })
  await press('Search: Packet B')
  expect(client.checkMatches.mock.calls[0][1]).toEqual({ lot_ids: [LOT_B] })
})

test('while one command runs, no other is sent', async () => {
  const sending = deferred<MatchCheckReceiptDto>()
  const { client } = await show({ lots: [] })
  client.checkMatches.mockReturnValueOnce(sending.promise)
  await press('Search: Packet A')
  await press('Search: Packet B')
  await press(all)
  expect(client.checkMatches).toHaveBeenCalledOnce()
  await act(async () => sending.resolve(checked))
  await waitFor(() => expect(button(all)).not.toHaveAttribute('aria-disabled', 'true'))
  await press('Search: Packet B')
  expect(client.checkMatches).toHaveBeenCalledTimes(2)
})

test.each([
  ['kept after a lost answer', new TypeError('Failed to fetch'), true, /^.?Not confirmed/],
  [
    'renewed after a refusal',
    new IntakeRequestError(409, 'match_waiting'),
    false,
    /^.?Match can’t do that for this lot yet/,
  ],
])('a command’s key is %s', async (_case, failure, same, words) => {
  const { client } = await show({ lots: [] })
  client.checkMatches.mockRejectedValueOnce(failure)
  await press(all)
  expect(await screen.findByRole('alert')).toHaveTextContent(words)
  await waitFor(() => expect(button(all)).not.toHaveAttribute('aria-disabled', 'true'))
  await press(all)
  const [first, again] = client.checkMatches.mock.calls.map((call) => call[2])
  expect(first === again).toBe(same)
  expect(screen.queryByRole('alert')).toBeNull()
})

test.each<[MatchLotDto['state'], Partial<MatchLotDto>]>([
  [
    'decided',
    {
      outcome: matchOutcome({ basis: { kind: 'decision', decision: 'new_part' } }),
      decided_at: at(3),
    },
  ],
  ['held', { waits: ['research', 'images'] }],
])('a %s lot can be decided again', async (state, settled) => {
  const { client } = await show({ lots: [matchLot({ state, ...settled })] })
  await press('Change: Packet A')
  expect(client.reopenMatch).toHaveBeenCalledExactlyOnceWith(H.batch, LOT_A, expect.any(String))
})

test.each([
  ['an archived batch', { archived: true }],
  ['a restored snapshot', { displayOnly: true }],
])('%s sends nothing', async (_case, shown) => {
  const { client } = await show({ ...shown, lots: [] })
  await press(all)
  await press('Search: Packet A')
  expect(client.checkMatches).not.toHaveBeenCalled()
})

const both = {
  lots: [asking(question), asking(second)],
  questions: [question, second],
}
const each = 'Add stock to each (photos only)'

test('several exact matches are answered at once, and the batch is read for the new targets', async () => {
  const { client, onSaved } = await show(both)
  await press(each)
  expect(client.answerMatches.mock.calls[0].slice(0, 2)).toEqual([
    H.batch,
    {
      answers: [question, second].map((asked) => ({
        question_id: asked.id,
        expected_question_revision: asked.revision,
        option_id: 'add_stock_1',
      })),
    },
  ])
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button', { name: each })).toBeNull()
})

test('the answer goes while a newer read is out, since it names the revisions it saw', async () => {
  const { client } = await show(both)
  const reading = deferred<BatchMatchDto>()
  client.match.mockReturnValueOnce(reading.promise)
  await act(async () => {
    freshReads(cache).noteHint()
    void cache.invalidateQueries()
  })
  expect(client.match).toHaveBeenCalledTimes(2)
  // Searching again names no revision, so it waits for a read made since the live change.
  await press(all)
  expect(client.checkMatches).not.toHaveBeenCalled()
  await press(each)
  expect(client.answerMatches).toHaveBeenCalledOnce()
})

test('one exact match is asked by itself, never as several', async () => {
  await show({ lots: [asking(question)], questions: [question] })
  expect(screen.queryByRole('button', { name: each })).toBeNull()
  expect(screen.getByRole('link', { name: 'Answer: Packet A' })).toBeVisible()
})

test('the question the address names is answered in its own form', async () => {
  const { client, onSaved } = await show({ ...both, questionId: question.id })
  expect(screen.queryByRole('button', { name: each })).toBeNull()
  await userEvent.click(await screen.findByRole('radio', { name: /Add stock to IC-1/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Send answer' }))
  await waitFor(() => expect(client.answerMatch).toHaveBeenCalledOnce())
  expect(client.answerMatch.mock.calls[0].slice(0, 2)).toEqual([H.batch, question.id])
  expect(await screen.findByText(/Answer saved\. Updating/)).toBeVisible()
  // The capture revision didn’t move, so the batch isn’t read again.
  expect(onSaved).not.toHaveBeenCalled()
})

test('a question no longer asked says so', async () => {
  await show({ questionId: H.question })
  expect(await screen.findByText(/This match question is no longer asked/)).toBeVisible()
})

test('a replaced question links to the newer one', async () => {
  const newer = { ...question, id: second.id }
  await show({
    lots: [asking(newer)],
    questions: [{ ...question, state: 'superseded' }, newer],
    questionId: question.id,
  })
  const link = await screen.findByRole('link', { name: 'Open the newer question' })
  expect(link).toHaveAttribute('href', expect.stringContaining(newer.id))
})

test('a failed read keeps the last table and closes its commands', async () => {
  const { server, client } = await show()
  server.fails = true
  await press('Search again: Packet A')
  expect(await screen.findByText(/Match status unavailable/, {}, { timeout: 5000 })).toBeVisible()
  const table = within(screen.getByRole('region', { name: 'Lots and their matches' }))
  expect(table.getByText('Packet A')).toBeVisible()
  client.checkMatches.mockClear()
  await press('Search again: Packet A')
  expect(client.checkMatches).not.toHaveBeenCalled()
})
