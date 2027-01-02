import { useState } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { LotFlagDto } from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { flagsClient, problemFlag, refusedFlag, suggestionFlag } from '#/test/lot-flags'
import { fixtureScope, render } from '#/test/render'
import { splitLot } from '#/test/split-lot'
import { LotFlags } from './LotFlags'

const noReport = () => {}

const batch = identityBatch()
const lotId = IDENTITY_IDS.lot

const problem = problemFlag(lotId)

const suggestion = suggestionFlag(lotId)

function show(flags: LotFlagDto[], { archived = false } = {}) {
  const { client, held, processing } = flagsClient(batch.id, flags)
  const report = vi.fn<(dirty: boolean) => void>()
  const cache = createServerQueryClient()

  const at = (shown: typeof batch) => <LotFlags batch={shown} lotId={lotId} report={report} />

  const view = render(at({ ...batch, archived }), { clients: { processing }, cache })

  /** The batch once the lot is split, read before the flags are. */
  const retire = () =>
    view.rerender(
      at(
        nextCapture(batch, { events: 1, batch: 1 }, (read) => ({
          ...read,
          lots: splitLot(read.lots, lotId),
        })),
      ),
    )

  // What a live update does to every retained read of the batch's Processing.
  const refresh = () =>
    act(() =>
      cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', batch.id) }),
    )

  return { ...view, client, held, report, cache, refresh, retire }
}

const line = (name: RegExp) => screen.findByRole('group', { name })

/** Opens the problem's form and types a reason. */
async function typeReason(user: ReturnType<typeof userEvent.setup>, reason: string) {
  await user.click(await screen.findByRole('button', { name: 'Resolve' }))
  await user.type(screen.getByRole('textbox', { name: 'How did you settle it?' }), reason)
}

const save = () => screen.getByRole('button', { name: 'Resolve problem' })

describe('LotFlags', () => {
  it('shows a problem with who raised it, what it is about and that it holds the approval', async () => {
    show([problem])

    const shown = within(await line(/^Problem/))
    expect(shown.getByText(problem.text)).toBeVisible()
    expect(
      shown.getByText('From the Research agent, about MPN and manufacturer, part details'),
    ).toBeVisible()
    expect(shown.getByText('This lot can’t be approved until you resolve it.')).toBeVisible()
    expect(shown.getByRole('button', { name: 'Resolve' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows a suggestion more quietly, which holds nothing', async () => {
    show([suggestion])

    const shown = within(await line(/^Suggestion/))
    expect(shown.getByText('From the Images agent, about images')).toBeVisible()
    expect(shown.queryByText(/can’t be approved/)).toBeNull()
    expect(shown.getByRole('button', { name: 'Dismiss' })).toBeEnabled()
    expect(shown.queryByRole('button', { name: 'Resolve' })).toBeNull()
  })

  it('lists problems before suggestions and leaves out another lot’s', async () => {
    show([suggestion, problemFlag(IDENTITY_IDS.part, 3, { text: 'Another lot.' }), problem])

    await line(/^Problem/)
    expect(screen.getAllByRole('group').map((row) => row.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Problem/),
      expect.stringMatching(/^Suggestion/),
    ])
    expect(screen.queryByText('Another lot.')).toBeNull()
  })

  it('shows nothing for a lot with nothing flagged', async () => {
    const { client } = show([])
    await waitFor(() => expect(client.flags).toHaveBeenCalled())
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('says when the flags can’t be read, though none was flagged before', async () => {
    const { client, held, refresh } = show([suggestion])
    await line(/^Suggestion/)
    held.flags = []
    await refresh()
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull())
    client.flags.mockRejectedValueOnce(new Error('offline'))
    await refresh()
    expect(await screen.findByRole('region')).toHaveTextContent(
      'What the agents flagged on this lot can’t be read right now.',
    )
  })

  it('keeps the flags last read, saying they may be out of date, when a read fails', async () => {
    const { client, refresh } = show([problem])
    await line(/^Problem/)
    client.flags.mockRejectedValueOnce(new Error('offline'))
    await refresh()
    expect(await screen.findByText(/may be out of date/)).toBeVisible()
    expect(screen.getByText(problem.text)).toBeVisible()
  })

  it('resolves a problem only with a reason, sent trimmed', async () => {
    const user = userEvent.setup()
    const { client, report } = show([problem])
    await user.click(await screen.findByRole('button', { name: 'Resolve' }))
    expect(screen.getByRole('textbox', { name: 'How did you settle it?' })).toHaveFocus()
    expect(save()).toBeDisabled()
    await user.type(screen.getByRole('textbox'), '   ')
    expect(save()).toBeDisabled()
    await user.type(screen.getByRole('textbox'), 'Measured it: it is 0603. ')
    expect(report).toHaveBeenLastCalledWith(true)

    await user.click(save())

    expect(client.resolveFlag).toHaveBeenCalledExactlyOnceWith(
      batch.id,
      problem.id,
      { reason: 'Measured it: it is 0603.' },
      expect.any(String),
    )
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
    expect(screen.getByText('Problem resolved')).toBeVisible()
    expect(report).toHaveBeenLastCalledWith(false)
    // The line that held focus is gone, so focus stays with the lot rather than the page's top.
    expect(screen.getByRole('region', { name: 'Flagged by agents' })).toHaveFocus()
  })

  it('dismisses a suggestion at once, with no reason', async () => {
    const user = userEvent.setup()
    const { client } = show([problem, suggestion])
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(client.resolveFlag).toHaveBeenCalledExactlyOnceWith(
      batch.id,
      suggestion.id,
      {},
      expect.any(String),
    )
    await waitFor(() => expect(screen.queryByText(suggestion.text)).toBeNull())
    expect(screen.getByText(problem.text)).toBeVisible()
  })

  it('reads the lot’s approval and Needs you again once a flag is settled', async () => {
    const user = userEvent.setup()
    const { cache } = show([suggestion])
    const invalidate = vi.spyOn(cache, 'invalidateQueries')
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText(suggestion.text)).toBeNull())
    for (const read of ['processing', 'operator-review', 'manual', 'attention'] as const) {
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: serverQueryKey(fixtureScope, read, batch.id),
      })
    }
  })

  it('shows a resolution in progress and takes no second one', async () => {
    const user = userEvent.setup()
    const { client } = show([problem])
    const sent = deferred<{ flag_id: string; state: 'resolved' }>()
    client.resolveFlag.mockReturnValueOnce(sent.promise)
    await typeReason(user, 'Checked')
    await user.click(save())
    expect(save()).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('textbox')).toBeDisabled()
    await user.click(save())
    expect(client.resolveFlag).toHaveBeenCalledOnce()
    await act(async () => sent.resolve({ flag_id: problem.id, state: 'resolved' }))
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
  })

  it('keeps the reason when the outcome is unknown, and tries again with the same key', async () => {
    const user = userEvent.setup()
    const { client, report, refresh } = show([problem])
    client.resolveFlag.mockRejectedValueOnce(new Error('lost'))
    await typeReason(user, 'Checked')
    await user.click(save())
    expect(await screen.findByRole('alert')).toHaveTextContent(/may not have been saved/)
    expect(screen.getByRole('textbox')).toHaveValue('Checked')
    expect(report).toHaveBeenLastCalledWith(true)

    // A refresh in between, even one that shows it settled, keeps the retry.
    client.flags.mockResolvedValue({ batch_id: batch.id, flags: [] })
    await refresh()
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    const [first, second] = client.resolveFlag.mock.calls
    expect(second).toEqual(first)
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
  })

  it('tries a suggestion’s dismissal again with the same key', async () => {
    const user = userEvent.setup()
    const { client } = show([suggestion])
    client.resolveFlag.mockRejectedValueOnce(new Error('lost'))
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    const [first, second] = client.resolveFlag.mock.calls
    expect(second).toEqual(first)
  })

  it.each([
    ['flag_closed', /already settled/],
    ['lot_retired', /split or merged/],
    ['batch_archived', /Resume this batch/],
  ])('says why a resolution was refused as %s, and keeps the reason', async (code, words) => {
    const user = userEvent.setup()
    const { client } = show([problem])
    client.resolveFlag.mockRejectedValueOnce(refusedFlag(code))
    await typeReason(user, 'Checked')
    await user.click(save())
    expect(await screen.findByRole('alert')).toHaveTextContent(words)
    expect(screen.getByRole('textbox')).toHaveValue('Checked')
  })

  it('settles nothing on a lot retired since the flags were read, and keeps the reason', async () => {
    const user = userEvent.setup()
    const { retire } = show([problem, suggestion])
    await typeReason(user, 'Checked')
    retire()
    expect(screen.getByRole('textbox')).toHaveValue('Checked')
    expect(save()).toBeDisabled()
    expect(screen.queryByText(suggestion.text)).toBeNull()
  })

  it('says a retired lot’s flags can’t be settled, where one held the focus', async () => {
    const { retire } = show([suggestion])
    const dismiss = await screen.findByRole('button', { name: 'Dismiss' })
    act(() => dismiss.focus())
    retire()
    expect(await screen.findByText(/flags can’t be settled here any more/)).toBeVisible()
    expect(screen.queryByText(/Nothing else is flagged/)).toBeNull()
  })

  it('reads the flags again after a refusal, since what is shown was out of date', async () => {
    const user = userEvent.setup()
    const { client } = show([suggestion])
    client.resolveFlag.mockRejectedValueOnce(refusedFlag('flag_closed'))
    client.flags.mockResolvedValue({ batch_id: batch.id, flags: [] })
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText(suggestion.text)).toBeNull())
  })

  it('follows flags raised and settled elsewhere, keeping a typed reason through a refresh', async () => {
    const user = userEvent.setup()
    const { held, refresh } = show([problem])
    await typeReason(user, 'Half typed')

    held.flags = [problem, suggestion]
    await refresh()
    expect(await screen.findByText(suggestion.text)).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Half typed')

    held.flags = [suggestion]
    await refresh()
    // Withdrawn while a reason was being typed: it says so, and nothing can be sent.
    expect(await screen.findByText(/can’t be resolved here any more/)).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Half typed')
    expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox')).toBeEnabled()
    expect(screen.getByRole('textbox')).toHaveFocus()
    expect(save()).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Discard my reason' }))
    expect(screen.queryByText(problem.text)).toBeNull()
  })

  it('drops a flag withdrawn elsewhere that nobody was answering', async () => {
    const { held, refresh } = show([problem])
    await line(/^Problem/)
    held.flags = []
    await refresh()
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
  })

  it('cancels a resolution, returning focus to its button', async () => {
    const user = userEvent.setup()
    const { report, client } = show([problem])
    await typeReason(user, 'Never mind')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Resolve' })).toHaveFocus()
    expect(report).toHaveBeenLastCalledWith(false)
    expect(client.resolveFlag).not.toHaveBeenCalled()
  })

  it('shows eight problems, each with its whole text and its own reason', async () => {
    const user = userEvent.setup()
    const long = `${'The reel holds less than the count says. '.repeat(12)}End.`.padEnd(500, '.')
    show(
      Array.from({ length: 8 }, (_, n) =>
        problemFlag(lotId, n + 1, { text: n === 7 ? long : `Problem number ${n + 1}.` }),
      ),
    )
    await screen.findByText(long)
    const rows = screen.getAllByRole('group', { name: /^Problem/ })
    expect(rows).toHaveLength(8)
    await user.click(within(rows[0]).getByRole('button', { name: 'Resolve' }))
    await user.type(within(rows[0]).getByRole('textbox'), 'First')
    await user.click(within(rows[1]).getByRole('button', { name: 'Resolve' }))
    expect(within(rows[1]).getByRole('textbox')).toHaveValue('')
    expect(within(rows[0]).getByRole('textbox')).toHaveValue('First')
  })

  it('waits for a current read before sending', async () => {
    const user = userEvent.setup()
    const { client, refresh } = show([suggestion])
    const button = await screen.findByRole('button', { name: 'Dismiss' })
    client.flags.mockRejectedValueOnce(new Error('offline'))
    await refresh()
    await waitFor(() => expect(button).toHaveAccessibleDescription('Status unavailable'))
    await user.click(button)
    expect(client.resolveFlag).not.toHaveBeenCalled()
  })

  it('drops a dismissal whose outcome is unknown, even once the batch is archived', async () => {
    const user = userEvent.setup()
    const { client, report, rerender } = show([suggestion])
    client.resolveFlag.mockRejectedValueOnce(new Error('lost'))
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    await screen.findByRole('button', { name: 'Try again' })
    expect(report).toHaveBeenLastCalledWith(true)
    rerender(<LotFlags batch={{ ...batch, archived: true }} lotId={lotId} report={report} />)
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(report).toHaveBeenLastCalledWith(false)
    expect(screen.queryByText(/may not have been saved/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it.each([
    ['its batch is archived', suggestion],
    ['the problem is settled elsewhere', problem],
  ])('keeps focus on a retry lost again after %s', async (_what, flag) => {
    const user = userEvent.setup()
    const { client, held, report, rerender, refresh } = show([flag])
    client.resolveFlag.mockRejectedValue(new Error('lost'))
    if (flag === problem) {
      await typeReason(user, 'Measured it.')
      await user.click(save())
      held.flags = []
      await refresh()
    } else {
      await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
      await screen.findByRole('button', { name: 'Try again' })
      rerender(<LotFlags batch={{ ...batch, archived: true }} lotId={lotId} report={report} />)
    }
    screen.getByRole('button', { name: 'Try again' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(client.resolveFlag).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', { name: 'Try again' })).toHaveFocus()
  })

  it('moves focus to the lot’s flags when the line holding it is settled elsewhere', async () => {
    const user = userEvent.setup()
    const { held, refresh } = show([problem])
    await user.click(await screen.findByRole('button', { name: 'Resolve' }))
    held.flags = []
    await refresh()
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
    expect(screen.getByRole('region', { name: 'Flagged by agents' })).toHaveFocus()
  })

  it('leaves focus where it is when a line without it goes', async () => {
    const { held, refresh } = show([problem, suggestion])
    const dismiss = await screen.findByRole('button', { name: 'Dismiss' })
    dismiss.focus()
    held.flags = [suggestion]
    await refresh()
    await waitFor(() => expect(screen.queryByText(problem.text)).toBeNull())
    expect(dismiss).toHaveFocus()
  })

  it('doesn’t bring back a refusal that said nothing of the flag once its line goes', async () => {
    const user = userEvent.setup()
    const { client, held, refresh } = show([suggestion])
    client.resolveFlag.mockRejectedValueOnce(refusedFlag('batch_archived'))
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByText(/Resume this batch/)).toBeVisible()
    held.flags = []
    await refresh()
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull())
    expect(screen.queryByText(/Resume this batch/)).toBeNull()
  })

  it('keeps saying why a dismissal was refused after its line has gone', async () => {
    const user = userEvent.setup()
    const { client, held } = show([suggestion])
    client.resolveFlag.mockRejectedValueOnce(refusedFlag('flag_closed'))
    const dismiss = await screen.findByRole('button', { name: 'Dismiss' })
    held.flags = []
    await user.click(dismiss)
    await waitFor(() => expect(screen.queryByText(suggestion.text)).toBeNull())
    const region = screen.getByRole('region', { name: 'Flagged by agents' })
    expect(await within(region).findByRole('alert')).toHaveTextContent(/already settled/)
    expect(region).toHaveFocus()
  })

  it('takes no action in an archived batch', async () => {
    show([problem, suggestion], { archived: true })
    await line(/^Problem/)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('takes the operator to the lot’s problems once, when a link asks for it', async () => {
    const onFocused = vi.fn()
    const { processing } = flagsClient(batch.id, [problem])
    render(
      <LotFlags batch={batch} lotId={lotId} report={vi.fn()} focusProblem onFocused={onFocused} />,
      { clients: { processing } },
    )
    await line(/^Problem/)
    expect(screen.getByRole('region', { name: 'Flagged by agents' })).toHaveFocus()
    expect(onFocused).toHaveBeenCalled()
  })

  it.each([
    ['the read fails', async (fail: () => void) => fail()],
    ['the operator has started on something else', () => userEvent.keyboard('{Tab}')],
  ])('gives up a link’s focus once %s', async (_when, happen) => {
    const { client, processing } = flagsClient(batch.id, [problem])
    const first = deferred<Awaited<ReturnType<typeof client.flags>>>()
    client.flags.mockReturnValueOnce(first.promise)
    const cache = createServerQueryClient()

    function Linked() {
      const [asked, setAsked] = useState(true)
      return (
        <LotFlags
          batch={batch}
          lotId={lotId}
          report={noReport}
          focusProblem={asked}
          onFocused={() => setAsked(false)}
        />
      )
    }

    render(<Linked />, { clients: { processing }, cache })
    await act(async () => happen(() => first.reject(new Error('offline'))))
    await act(async () => first.resolve({ batch_id: batch.id, flags: [problem] }))
    await waitFor(() => expect(client.flags).toHaveBeenCalled())
    await act(() =>
      cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', batch.id) }),
    )
    await line(/^Problem/)
    expect(document.body).toHaveFocus()
  })

  it('leaves focus alone when the problem was settled before the link opened', async () => {
    const onFocused = vi.fn()
    const { processing } = flagsClient(batch.id, [suggestion])
    render(
      <LotFlags batch={batch} lotId={lotId} report={vi.fn()} focusProblem onFocused={onFocused} />,
      { clients: { processing } },
    )
    await waitFor(() => expect(onFocused).toHaveBeenCalled())
    expect(document.body).toHaveFocus()
  })
})
