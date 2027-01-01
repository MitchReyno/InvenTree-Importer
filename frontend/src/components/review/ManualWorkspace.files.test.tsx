import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { batch, manualClient, workspace } from '#/test/operator-review'
import { render } from '#/test/render'
import { ManualWorkspace } from './ManualWorkspace'

const RUN = 'f0000000-0000-4000-8000-000000000001'
const ACCEPTED = { run_id: RUN, approval_id: RUN, preparation_id: RUN }

type Files = NonNullable<ManualRunDto['record_files']>

const failed: Files = {
  state: 'ended',
  ended: 'failed',
  total: 2,
  attached: 1,
  unattached: [{ model: 'stockitem', pk: '7101', reason: 'refused' }],
  can_attach: true,
  can_stop: false,
}
const sending: Files = {
  ...failed,
  state: 'sending',
  ended: null,
  can_attach: false,
  can_stop: true,
}

const round = (record_files: Files, revision = '3') =>
  ({
    run_id: RUN,
    approval_id: RUN,
    preparation_id: RUN,
    batch_id: batch.id,
    revision,
    round_number: '1',
    approved_at: '2026-11-08T09:30:00.000Z',
    capability: 'owned-fake-effects/5',
    state: 'settled_complete',
    effect_certainty: 'confirmed',
    confirmed_stock_ids: ['7101'],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [],
    record_files,
    cursor: { stream_id: RUN, sequence: '1' },
  }) as ManualRunDto

async function showRound(files: Files) {
  const client = manualClient()
  vi.mocked(client.workspace).mockResolvedValue({ ...workspace, runs: [round(files)] })
  render(<ManualWorkspace batch={batch} client={client} stage="results" navigate={vi.fn()} />)
  const button = await screen.findByRole('button', { name: /round 1’s files$/ })
  await waitFor(() => expect(button).toBeEnabled())
  return { client, button }
}

const conflict = () => new IntakeRequestError(412, 'revision_conflict')

test('Try again is sent once for the round as it was read, however often it is pressed', async () => {
  const { client, button } = await showRound(failed)
  const reply = deferred<typeof ACCEPTED>()
  vi.mocked(client.attachRecordFiles).mockReturnValue(reply.promise)

  await userEvent.click(button)
  await waitFor(() => expect(button).toBeDisabled())
  await userEvent.click(button)

  expect(vi.mocked(client.attachRecordFiles).mock.calls).toEqual([
    [RUN, { expected_run_revision: '3' }, expect.any(String)],
  ])
  vi.mocked(client.workspace).mockResolvedValue({ ...workspace, runs: [round(sending, '4')] })
  reply.resolve(ACCEPTED)
  expect(await screen.findByText('Attaching provenance files: 1 of 2.')).toBeVisible()
})

test.each([
  ['record_files_not_offered', 409, /aren’t waiting for Try again now, so nothing was asked for/],
  ['run_writes_unavailable', 409, /isn’t set up to start or recover runs, or attach their files/],
  ['access_denied', 403, /This page’s access was out of date/],
])('Try again refused with %s says so', async (code, status, words) => {
  const { client, button } = await showRound(failed)
  vi.mocked(client.attachRecordFiles).mockRejectedValue(new IntakeRequestError(status, code))
  await userEvent.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent(words)
})

test('Stop is asked again of the round as it is now, when a file attached meanwhile moved it', async () => {
  const { client, button } = await showRound(sending)
  vi.mocked(client.stopRecordFiles)
    .mockRejectedValueOnce(conflict())
    .mockResolvedValueOnce(ACCEPTED)
  vi.mocked(client.run).mockResolvedValue(round(sending, '4'))

  await userEvent.click(button)

  await waitFor(() => expect(client.stopRecordFiles).toHaveBeenCalledTimes(2))
  const [first, second] = vi.mocked(client.stopRecordFiles).mock.calls
  expect(second[1]).toEqual({ expected_run_revision: '4' })
  expect(second[2]).not.toBe(first[2])
  await waitFor(() => expect(button).toBeEnabled())
  expect(screen.queryByRole('alert')).toBeNull()
})

test('Stop refused twice, or for anything else, says so', async () => {
  const { client, button } = await showRound(sending)
  vi.mocked(client.run).mockResolvedValue(round(sending, '4'))
  vi.mocked(client.stopRecordFiles).mockRejectedValue(conflict())
  await userEvent.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent('Saved state changed')
  expect(client.stopRecordFiles).toHaveBeenCalledTimes(2)

  await waitFor(() => expect(button).toBeEnabled())
  vi.mocked(client.stopRecordFiles).mockRejectedValue(new IntakeRequestError(404, 'run_not_found'))
  await userEvent.click(button)
  await waitFor(() => expect(client.stopRecordFiles).toHaveBeenCalledTimes(3))
  expect(client.run).toHaveBeenCalledTimes(1)
})
