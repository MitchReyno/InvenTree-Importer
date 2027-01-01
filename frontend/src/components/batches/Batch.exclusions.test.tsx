import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureEditDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { Client } from '#/capture/client'
import { Batch } from '#/components/batches/Batch'
import { WritesBlocked } from '#/lifecycle/write-gate'
import {
  a,
  batch,
  batchId,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
} from '#/test/operator-review'
import { applied, mountFollowed, observedBatch, observedPhoto } from '#/test/followed-batch'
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
  // Lets the page render what it just read.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

  const save = () => user.click(screen.getByRole('button', { name: 'Save region' }))

  await save()
  expect(await screen.findByText(/The region changed since you began editing/)).toBeVisible()
  expect(left()).toBe(25)
  await save()
  await waitFor(() => expect(left()).toBe(40))
})
