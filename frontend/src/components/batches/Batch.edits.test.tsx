import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import { Batch } from '#/components/batches/Batch'
import { createWriteGate, WritesBlocked, type WriteGate } from '#/lifecycle/write-gate'
import {
  a,
  b,
  batch,
  batchId,
  c,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
  otherPart,
  partId,
} from '#/test/operator-review'
import { FAILED_READ_RECOVERY_MS } from '#/queries/useFreshRead'
import { deferred } from '#/test/deferred'
import {
  applied,
  mountFollowed,
  observedBatch,
  observedPhoto,
  splitBatch,
} from '#/test/followed-batch'
import { mediaClient } from '#/test/media-evidence'
import { render } from '#/test/render'

installOperatorReviewTest()

type Edit = (id: string, edit: CaptureEditDto, key: string) => Promise<typeof batch>

/** Opens the exclusion form of the first lot, whose edits go to `edit`. */
async function openExclusion(edit: Edit, read = async () => batch) {
  const route = `${batchId}/review/lots/${a}`
  history.replaceState(null, '', `#${route}`)
  const user = userEvent.setup()
  const sent = vi.fn(edit)
  render(
    <Batch
      id={batchId}
      route={route}
      client={{ read: vi.fn(read), edit: sent } as unknown as Client}
      manual={manualClient()}
      onDirtyChange={vi.fn()}
    />,
    { clients: { operator: operatorClient() } },
  )
  await user.click(await screen.findByRole('button', { name: 'Exclude…' }))
  const reason = screen.getByLabelText(/^Why leave/)

  return {
    sent,
    reason,
    type: (text: string) => user.type(reason, text),
    exclude: () => user.click(screen.getByRole('button', { name: 'Exclude this lot' })),
  }
}

const LOST = new IntakeRequestError(500, 'internal_error')
const APPROVED = new IntakeRequestError(409, 'lot_already_approved')

test.each([
  { name: 'alone is let go', failures: [APPROVED], said: [/already approved/], released: true },
  {
    name: 'after a send with no answer is let go, as that send saved nothing',
    failures: [LOST, APPROVED],
    said: [/Save not confirmed/, /already approved/],
    released: true,
  },
  {
    name: 'by a newer server after a send with no answer stays unconfirmed',
    // The write gate throws this in place of the server's `update_required`.
    failures: [LOST, new WritesBlocked('update_required')],
    said: [/Save not confirmed/, /Save not confirmed/],
    released: false,
  },
  {
    name: 'before the server looked for a send with no answer stays unconfirmed',
    failures: [LOST, new IntakeRequestError(400, 'invalid_request')],
    said: [/Save not confirmed/, /Save not confirmed/],
    released: false,
  },
  {
    name: 'for access after a send with no answer says why and stays held',
    failures: [LOST, new IntakeRequestError(401, 'sign_in_required')],
    said: [/Save not confirmed/, /Your session has ended/],
    released: false,
  },
])('an exclusion refused $name', async ({ failures, said, released }) => {
  const left: Error[] = [...failures]
  const { sent, type, exclude } = await openExclusion(async () => {
    const failure = left.shift()
    if (failure) {
      throw failure
    }
    return { ...batch, revision: String(BigInt(batch.revision) + 1n) }
  })
  await type('Damaged')
  for (const [index, words] of said.entries()) {
    await exclude()
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(index + 1))
    expect(await screen.findByText(words)).toBeVisible()
  }
  expect(screen.queryByText(/before this could be sent/)).toBeNull()

  await type(' leads')
  await exclude()
  const calls = sent.mock.calls
  if (released) {
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(failures.length + 1))
    expect(calls.at(-1)?.[1].change).toMatchObject({ reason: 'Damaged leads' })
    expect(calls.at(-1)?.[2]).not.toBe(calls[0][2])
  } else {
    expect(await screen.findByText(/An earlier save is unconfirmed/)).toBeVisible()
    expect(sent).toHaveBeenCalledTimes(failures.length)
    expect(calls[1]).toEqual(calls[0])
  }
})

/** Review's first lot with why it is left out typed. */
async function typeExclusion() {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Exclude…' }))
  const reason = screen.getByLabelText(/^Why leave/)
  await user.type(reason, 'Damaged')

  return {
    page,
    reason,
    exclude: () => user.click(screen.getByRole('button', { name: 'Exclude this lot' })),
  }
}

const excludedFor = (page: ReturnType<typeof mountFollowed>) =>
  page.saved().lots.find((lot) => lot.id === a)?.excluded?.reason

test('a typed exclusion is saved once another client has changed the batch', async () => {
  const { page, reason, exclude } = await typeExclusion()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  expect(reason).toBeEnabled()
  await exclude()
  await waitFor(() => expect(excludedFor(page)).toBe('Damaged'))
})

test('an exclusion typed over another client’s says so, and replaces it on the next save', async () => {
  const { page, reason, exclude } = await typeExclusion()
  page.change((read) =>
    applied(read, { kind: 'lot_exclusion', lot_id: a, reason: 'Counted twice' }),
  )
  await page.readAgain('manual')
  await exclude()
  expect(await screen.findByText(/The exclusion changed since you began editing/)).toBeVisible()
  expect(excludedFor(page)).toBe('Counted twice')
  expect(reason).toHaveValue('Damaged')

  await exclude()
  await waitFor(() => expect(excludedFor(page)).toBe('Damaged'))
})

test('an exclusion typed for a lot split since is kept, and says the lot is gone', async () => {
  const { page, reason, exclude } = await typeExclusion()
  page.splits(a)
  await page.readAgain('manual')
  await exclude()
  expect(await screen.findByText(/no longer in the batch/)).toBeVisible()
  expect(reason).toHaveValue('Damaged')
})

const theirQuantity = (page: ReturnType<typeof mountFollowed>, value: string) =>
  page.change(
    (read) => ({
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === a ? { ...lot, quantity: { mode: 'set' as const, value } } : lot,
      ),
    }),
    a,
  )

/** Review on the first lot, whose list of lots follows the batch. */
async function openLot(gate?: WriteGate) {
  const page = mountFollowed(`review/lots/${a}`, undefined, undefined, gate)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quantity = await screen.findByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '40')

  return {
    page,
    user,
    quantity,
    save: () => user.click(screen.getByRole('button', { name: 'Save lot values' })),
  }
}

test('a quantity typed in Review is saved once another client has changed the batch', async () => {
  const { page, save } = await openLot()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await save()
  await waitFor(() => expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '40' }))
})

/** Lets the page render what it just read. */
const shown = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

test('a typed quantity stays usable whichever newer read lands first', async () => {
  const { page, quantity } = await openLot()
  page.addLotUnread()
  await page.readAgain('operator-review')
  await shown()
  expect(quantity).toBeEnabled()
  await page.readAgain('manual')
  await shown()
  expect(quantity).toBeEnabled()
})

test('a value typed over one changed since says so, and replaces it on the next save', async () => {
  const { page, quantity, save } = await openLot()
  theirQuantity(page, '25')
  await page.readAgain('manual')
  await save()
  expect(await screen.findByText(/The quantity changed since you began editing/)).toBeVisible()
  expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '25' })
  expect(quantity).toHaveValue('40')

  await save()
  await waitFor(() => expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '40' }))
})

test('a value typed after discarding is told of a change again', async () => {
  const { page, user, quantity, save } = await openLot()
  theirQuantity(page, '25')
  // The save reads what changed, but the page's own read fails, so discarding shows the old one.
  page.client.read
    .mockImplementationOnce(async () => page.saved())
    .mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await save()
  expect(await screen.findByText(/The quantity changed since you began editing/)).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  await user.clear(quantity)
  await user.type(quantity, '50')
  await save()
  await waitFor(() => expect(page.client.edit).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(/The quantity changed since you began editing/)).toBeVisible()
  expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '25' })
})

test('a changed quantity found while access was lost is told on the next save', async () => {
  const gate = createWriteGate()
  const { page, save } = await openLot(gate)
  theirQuantity(page, '25')
  page.client.read.mockImplementationOnce(async () => {
    gate.setAccess(false)
    gate.setAccess(true)
    return page.saved()
  })
  await save()
  expect(await screen.findByText(/can’t confirm your access/)).toBeVisible()

  await save()
  expect(await screen.findByText(/The quantity changed since you began editing/)).toBeVisible()
  expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '25' })
})

test('Review stays locked when its operator review can’t be read, though the batch moved on', async () => {
  const { page, quantity } = await openLot()
  page.addLotUnread()
  await page.readAgain('manual')
  expect(quantity).toBeEnabled()
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  await waitFor(() => expect(quantity).toBeDisabled())
  await page.readAgain('operator-review')
  await waitFor(() => expect(quantity).toBeEnabled())
})

test('the lot editor is locked too while the operator review can’t be read', async () => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit lot details' }))
  const label = await screen.findByLabelText('Lot label')
  await user.type(label, '!')
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  await waitFor(() => expect(label).toBeDisabled())
  await page.readAgain('operator-review')
  await waitFor(() => expect(label).toBeEnabled())
  expect(label).toHaveValue('Packet A!')
})

test('a failed operator review is read again by itself, so what is typed can be saved', async () => {
  const { page, quantity, save } = await openLot()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    vi.mocked(page.operator.read).mockRejectedValueOnce(
      new IntakeRequestError(500, 'internal_error'),
    )
    await page.readAgain('operator-review')
    await waitFor(() => expect(quantity).toBeDisabled())
    await act(() => vi.advanceTimersByTimeAsync(FAILED_READ_RECOVERY_MS))
    await waitFor(() => expect(quantity).toBeEnabled())
  } finally {
    vi.useRealTimers()
  }
  expect(quantity).toHaveValue('40')
  await save()
  await waitFor(() => expect(page.saved().lots[0].quantity).toEqual({ mode: 'set', value: '40' }))
})

test('a value typed for a lot split since is kept, and says the lot is gone', async () => {
  const { page, quantity, save } = await openLot()
  page.splits(a)
  await page.readAgain('manual')
  await save()
  expect(await screen.findByText(/no longer in the batch/)).toBeVisible()
  expect(quantity).toHaveValue('40')
})

test.each([
  { editor: 'quick', open: 'Edit lot values', name: 'Exact pieces' },
  { editor: 'full', open: 'Edit lot details', name: 'Lot label' },
])('nothing can be typed in the $editor editor while a reload would drop it', async (shows) => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: shows.open }))
  const field = await screen.findByLabelText(shows.name)
  await user.type(field, '1')
  page.addLotUnread()
  await page.readAgain('manual')
  const read = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(read.promise)
  await user.click(screen.getByRole('button', { name: 'Load current saved choices' }))
  expect(field).toBeDisabled()
  await act(async () => read.reject(new IntakeRequestError(500, 'internal_error')))
  await waitFor(() => expect(field).toBeEnabled())
})

test('the editor of a lot split since is not opened again from the address', async () => {
  const page = mountFollowed(`review/lots/${c}?edit=${c}`)
  expect(
    await screen.findByRole('button', { name: 'Prepare exact selected effects' }),
  ).toBeVisible()
  expect(page.saved().lots.find((lot) => lot.id === c)?.retired).toBe(true)
  expect(screen.queryByLabelText('Lot label')).toBeNull()
})

test('Review stays locked while its lots can’t be read', async () => {
  const { page, quantity } = await openLot()
  vi.mocked(page.manual.workspace).mockRejectedValue(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('manual')
  await waitFor(() => expect(quantity).toBeDisabled())
  expect(quantity).toHaveValue('40')
})

test('a region on the Map moved by another client says so, though the Map already shows it', async () => {
  const [reading] = observedBatch.evidence_observations
  const page = mountFollowed(
    'review/map',
    observedBatch,
    undefined,
    undefined,
    mediaClient(batchId, [observedPhoto]),
  )

  const left = () => {
    const { region } = page.saved().evidence_observations[0]
    return region.kind === 'pixels' ? region.x : undefined
  }

  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Show links for Packet photo' }))
  await user.click(await screen.findByRole('button', { name: 'Adjust LM358' }))
  await user.clear(screen.getByLabelText('Left'))
  await user.type(screen.getByLabelText('Left'), '40')
  page.change((read) =>
    applied(read, {
      kind: 'observation',
      observation_id: reading.id,
      evidence_version_id: reading.evidence_version_id,
      region: { ...reading.region, x: 25 } as typeof reading.region,
    }),
  )
  await page.readAgain('capture')
  await shown()

  const save = () => user.click(screen.getByRole('button', { name: 'Save region' }))

  await save()
  expect(await screen.findByText(/The region changed since you began editing/)).toBeVisible()
  expect(left()).toBe(25)
  await save()
  await waitFor(() => expect(left()).toBe(40))
})

/** The first lot's Part comparison, with another existing Part chosen. */
async function choosePart() {
  // The lot split earlier keeps its Part, and is no longer one the choice reaches.
  const page = mountFollowed(`review/lots/${a}`, {
    ...splitBatch,
    lots: splitBatch.lots.map((lot) => (lot.retired ? { ...lot, part_subject_id: partId } : lot)),
    observations: [
      ...splitBatch.observations,
      {
        ...splitBatch.observations.find(({ id }) => id === otherPart)!,
        id: 'd0000000-0000-4000-8000-000000000033',
        pk: '33',
      },
    ],
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Compare matches' }))
  await user.click(screen.getByRole('radio', { name: /#31/ }))

  return {
    page,
    user,
    use: () => user.click(screen.getByRole('button', { name: /^Use #31 for/ })),
    chosen() {
      const { choice } = page.saved().parts[0]
      return choice.mode === 'set' ? choice.value.pk : choice.mode
    },
  }
}

test('a Part chosen from the comparison is saved once another client has changed the batch', async () => {
  const { page, use, chosen } = await choosePart()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part comparison says when the review can’t be read, and reads it again', async () => {
  const { page, user, use, chosen } = await choosePart()
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/review can’t be read right now/)).toBeVisible()
  expect(dialog.getByRole('button', { name: /^Use #31 for/ })).toBeDisabled()

  await user.click(dialog.getByRole('button', { name: 'Try now' }))
  await waitFor(() => expect(dialog.queryByText(/can’t be read/)).not.toBeInTheDocument())
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part chosen for lots that have changed since says so, and is saved on the next press', async () => {
  const { page, use, chosen } = await choosePart()
  page.splits(b)
  await page.readAgain('manual')
  await use()
  // The page's own message is behind the dialog.
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(chosen()).toBe('29')
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part comparison stays as it was shown until the choice is saved or discarded', async () => {
  const { page, user, use, chosen } = await choosePart()
  page.readsPartAgain(otherPart, '100 Ω resistor, 5%')
  page.splits(b)
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(dialog.getByRole('radio', { name: /#31/ })).toBeChecked()
  await user.click(dialog.getByRole('radio', { name: /#33/ }))
  expect(dialog.getByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(dialog.queryByText(/5%/)).not.toBeInTheDocument()
  await user.click(dialog.getByRole('radio', { name: /#31/ }))
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
  expect(page.saved().parts[0].choice).toMatchObject({ value: { observation_id: otherPart } })
})

test('a Part choice with no answer says in the dialog that it may not be saved', async () => {
  const { page, use } = await choosePart()
  page.client.edit.mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/^Save not confirmed/)).toBeVisible()
})

test('a Part choice that others save ahead of every time is kept, and the dialog says so', async () => {
  const { page, use, chosen } = await choosePart()
  const send = page.client.edit.getMockImplementation()!
  page.client.edit.mockImplementation((...sent) => {
    page.addLotUnread()
    return send(...sent)
  })
  const opened = Number(page.saved().revision)
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/Check it and save again/)).toBeVisible()
  // Sent once, then again on each of three newer batches.
  expect(page.client.edit.mock.calls.map(([, sent]) => Number(sent.expected_revision))).toEqual([
    opened,
    opened + 1,
    opened + 2,
    opened + 3,
  ])
  expect(screen.getByRole('button', { name: 'Archive batch', hidden: true })).toBeDisabled()
  expect(chosen()).toBe('29')

  page.client.edit.mockImplementation(send)
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

/** Processing with the first lot's marking typed as `Mine`, over an agent's `LM358`. */
async function typeReading() {
  const gate = createWriteGate()
  const page = mountFollowed('processing/examine', observedBatch, undefined, gate)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Edit readings' }))
  const marking = await screen.findByLabelText(/^Marking 1 for/)

  const type = async () => {
    await user.clear(marking)
    await user.type(marking, 'Mine')
  }

  await type()

  return {
    page,
    gate,
    user,
    marking,
    type,
    saved: () => page.saved().evidence_observations[0].readings,
    save: () => user.click(screen.getByRole('button', { name: /^Save readings for/ })),
    agentReads: (markings: string[]) =>
      page.change((read) => ({
        ...read,
        evidence_observations: read.evidence_observations.map((item) => ({
          ...item,
          revision: read.revision,
          readings: { markings },
        })),
      })),
  }
}

const TOLD = /The reading changed since you began editing/

test('a reading is saved after an agent published something else', async () => {
  const { page, save, saved } = await typeReading()
  page.addLotUnread()
  await save()
  await waitFor(() => expect(saved()).toEqual({ markings: ['Mine'] }))
})

test('a reading an agent changed since is named, and replaced on the next save', async () => {
  const { marking, save, saved, agentReads } = await typeReading()
  agentReads(['LM324'])
  await save()
  expect(await screen.findByText(TOLD)).toBeVisible()
  expect([saved().markings, (marking as HTMLInputElement).value]).toEqual([['LM324'], 'Mine'])
  await save()
  await waitFor(() => expect(saved()).toEqual({ markings: ['Mine'] }))
})

test('discarding after the warning shows the changed reading', async () => {
  const { user, save, agentReads } = await typeReading()
  agentReads(['LM324'])
  await save()
  expect(await screen.findByText(TOLD)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Discard' }))
  expect(await screen.findByDisplayValue('LM324')).toBeVisible()
  expect(screen.queryByText(TOLD)).toBeNull()
})

test('a reading typed after discarding is told of the change again', async () => {
  const { page, user, type, save, saved, agentReads } = await typeReading()
  agentReads(['LM324'])
  // The save reads what changed, but the page's own read fails, so discarding shows the old one.
  page.client.read
    .mockImplementationOnce(async () => page.saved())
    .mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await save()
  expect(await screen.findByText(TOLD)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Discard' }))
  await type()
  await save()
  await waitFor(() => expect(page.client.edit).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(TOLD)).toBeVisible()
  expect(saved().markings).toEqual(['LM324'])
})

test('a change found while access was lost is told on the next save', async () => {
  const { page, gate, save, saved, agentReads } = await typeReading()
  agentReads(['LM324'])
  page.client.read.mockImplementationOnce(async () => {
    gate.setAccess(false)
    gate.setAccess(true)
    return page.saved()
  })
  await save()
  expect(await screen.findByText(/can’t confirm your access/)).toBeVisible()
  await save()
  expect(await screen.findByText(TOLD)).toBeVisible()
  expect(saved().markings).toEqual(['LM324'])
})
