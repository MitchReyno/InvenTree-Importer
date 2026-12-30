import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureEditDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import { Batch } from '#/components/batches/Batch'
import { createWriteGate, WritesBlocked } from '#/lifecycle/write-gate'
import {
  a,
  batch,
  batchId,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
} from '#/test/operator-review'
import { mountFollowed, observedBatch } from '#/test/followed-batch'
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

test('an exclusion changed after another client saved first is sent as a new save', async () => {
  let current = batch
  // Any other revision is refused before anything is applied (`capture/capture.service.ts`).
  const { sent, reason, type, exclude } = await openExclusion(
    async (_id, edit) => {
      if (edit.expected_revision !== current.revision) {
        throw new IntakeRequestError(412, 'revision_conflict')
      }
      return current
    },
    async () => current,
  )
  await type('Damaged')
  current = { ...batch, revision: String(BigInt(batch.revision) + 1n) }
  await exclude()
  expect(await screen.findByText(/Another client saved first/)).toBeVisible()

  // The draft keeps the revision it was opened on, so the server refuses it again as a conflict.
  await type(' leads')
  await exclude()
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(2))
  expect(sent.mock.calls[1][2]).not.toBe(sent.mock.calls[0][2])
  expect(await screen.findByText(/Another client saved first/)).toBeVisible()
  expect(screen.queryByText(/An earlier save is unconfirmed/)).toBeNull()
  expect(reason).toHaveValue('Damaged leads')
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
