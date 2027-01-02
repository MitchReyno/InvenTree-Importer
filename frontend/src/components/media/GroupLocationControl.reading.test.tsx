import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureEdit } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { batch } from '#/test/operator-review'
import { observationOf, place, readId, renderGaining } from '#/test/inventree-picks'
import { pickOption } from '#/test/picker'
import { GroupLocationControl } from './GroupLocationControl'

test('a group counts as unsaved from the pick until its save is answered', async () => {
  let answer: (saved: boolean) => void = () => {}

  const edit = vi.fn<CaptureEdit>(
    () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  )
  const dirty = vi.fn()
  renderGaining(
    (now) => (
      <GroupLocationControl
        batch={now}
        groupId="g"
        name="Reels"
        disabled={false}
        edit={edit}
        onDirtyChange={dirty}
      />
    ),
    { batch, inventree: [place('52', 'Lab/Shelf 2')] },
  )
  await pickOption(userEvent.setup(), 'Location for group Reels', 'Shelf 2 · Lab/Shelf 2 (#52)')
  await vi.waitFor(() => expect(edit).toHaveBeenCalledOnce())
  expect(edit.mock.lastCall![0]).toMatchObject({
    location: { mode: 'set', value: { pk: '52', observation_id: readId('52') } },
  })
  expect(dirty).toHaveBeenCalled()
  expect(dirty).not.toHaveBeenCalledWith(false)
  answer(true)
  await vi.waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
})

test('a location set elsewhere while one is read is not replaced', async () => {
  const edit = vi.fn<CaptureEdit>(async () => true)
  const dirty = vi.fn()
  const shelf = place('52', 'Lab/Shelf 2')
  const read = deferred<CaptureObservationDto | null>()
  const theirs = observationOf(place('53', 'Lab/Shelf 3'), batch)
  const { target_context_id, id: observation_id } = theirs
  const location = {
    mode: 'set' as const,
    value: { model: 'location' as const, pk: '53', target_context_id, observation_id },
  }

  let change: () => void = () => {}

  function Group({ now }: { now: CaptureSnapshotDto }) {
    const [changed, setChanged] = useState(false)
    change = () => setChanged(true)
    return (
      <GroupLocationControl
        batch={
          changed ? { ...now, group_locations: [{ group_id: 'g', version: '1', location }] } : now
        }
        groupId="g"
        name="Reels"
        disabled={false}
        edit={edit}
        onDirtyChange={dirty}
      />
    )
  }

  renderGaining((now) => <Group now={now} />, {
    batch,
    inventree: [shelf],
    read: () => read.promise,
  })
  await pickOption(userEvent.setup(), 'Location for group Reels', 'Shelf 2 · Lab/Shelf 2 (#52)')
  act(() => change())
  await act(async () => read.resolve(observationOf(shelf, batch)))
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible()
  expect(edit).not.toHaveBeenCalled()
  expect(dirty).toHaveBeenLastCalledWith(true)
})
