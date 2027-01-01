import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { validate, type MediaEditDto, type MediaSnapshotDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { fixtureScope } from '#/test/render'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaClient } from './types'
import { useEvidenceWorkspace } from './useEvidenceWorkspace'

/** These files are on no lot, so deleting them changes nothing else. */
const NO_IMPACT = {
  lot_ids: [],
  sole_evidence_lot_ids: [],
  cleared_image_lot_ids: [],
  selected_attachment_of: [],
}

const batchId = '10000000-0000-4000-8000-000000000001'
const front = '60000000-0000-4000-8000-000000000006'
const back = '70000000-0000-4000-8000-000000000007'

const group = '80000000-0000-4000-8000-000000000008'

/** A file as uploaded: its original waits to be decoded. */
function file(id: string, label: string): MediaSnapshotDto['evidence'][number] {
  return {
    id,
    label,
    group_id: null,
    linked_subject_ids: [],
    versions: [
      {
        id: id.replace('0000', '1111'),
        evidence_id: id,
        kind: 'original',
        digest: '0'.repeat(64),
        byte_size: '100',
        media_type: 'image/jpeg',
        state: 'queued',
        decoder_build: null,
        recipe: null,
        pages: [],
      },
    ],
  }
}

function snapshot(revision: string): MediaSnapshotDto {
  return {
    batch_id: batchId,
    revision,
    groups: [{ id: group, label: 'Packet A' }],
    evidence: [file(front, 'Front label'), file(back, 'Back marking')],
    attachments: [],
    derivations: [],
  }
}

/** The batch once the front label is deleted. */
function withoutFront(revision: string): MediaSnapshotDto {
  const { evidence, ...rest } = snapshot(revision)
  return {
    ...rest,
    evidence: evidence.filter((item) => item.id !== front),
    removed: [
      {
        id: front,
        label: 'Front label',
        preview_id: null,
        removed_revision: '5',
        removed_at: '2026-11-04T00:00:00Z',
        position: 0,
        removed_versions: file(front, 'Front label').versions.map(({ id, kind, media_type }) => ({
          id,
          kind,
          media_type,
        })),
      },
    ],
  }
}

test('the snapshots these tests answer with are ones the contract accepts', () => {
  expect(() => validate('MediaSnapshot', snapshot('4'))).not.toThrow()
  expect(() => validate('MediaSnapshot', withoutFront('5'))).not.toThrow()
})

function client(): MediaClient {
  return {
    snapshot: vi.fn(async () => snapshot('4')),
    removalImpact: vi.fn(),
    edit: vi.fn(async () => snapshot('5')),
    upload: vi.fn(),
  }
}

function wrapper({ children }: { children: ReactNode }) {
  return <ServerStateProvider scope={fixtureScope}>{children}</ServerStateProvider>
}

async function mount(media: MediaClient) {
  const view = renderHook(() => useEvidenceWorkspace(batchId, media, false, vi.fn()), { wrapper })
  await waitFor(() => expect(view.result.current.snapshot?.revision).toBe('4'))
  return view
}

test('a change refused because another change is unconfirmed is not reported as unconfirmed', async () => {
  const media = client()
  vi.mocked(media.edit).mockRejectedValueOnce(new Error('lost'))
  const { result } = await mount(media)

  let first: string | undefined
  await act(async () => {
    first = await result.current.send({ kind: 'ungroup', group_id: front })
  })
  expect(first).toBe('unconfirmed')
  let second: string | undefined
  await act(async () => {
    second = await result.current.send({
      kind: 'remove',
      evidence_ids: [back],
      confirmed_impact: NO_IMPACT,
    })
  })

  expect(second).toBe('not_sent')
  expect(media.edit).toHaveBeenCalledOnce()
})

test('a selection taken at another revision keeps it after a confirmed delete', async () => {
  const media = client()
  vi.mocked(media.edit).mockResolvedValueOnce(withoutFront('5'))
  vi.mocked(media.edit).mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
  const { result } = await mount(media)
  act(() => result.current.select([back], '3'))

  vi.mocked(media.snapshot).mockResolvedValue(withoutFront('5'))
  await act(async () => {
    await result.current.send({
      kind: 'remove',
      evidence_ids: [front],
      confirmed_impact: NO_IMPACT,
    })
  })
  expect(result.current.selected).toEqual([back])
  await act(async () => {
    await result.current.move([back], group)
  })

  expect(vi.mocked(media.edit).mock.calls[1][1]).toMatchObject({ expected_revision: '3' })
})

test('a selection never takes in a change made between a delete and its retry', async () => {
  const media = client()
  // The delete was saved at 5 and its answer lost; another change made the batch 6 before the retry.
  vi.mocked(media.edit).mockRejectedValueOnce(new Error('lost'))
  vi.mocked(media.edit).mockResolvedValueOnce(withoutFront('6'))
  vi.mocked(media.edit).mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
  const { result } = await mount(media)
  act(() => result.current.select([front, back], '4'))

  await act(async () => {
    await result.current.send({
      kind: 'remove',
      evidence_ids: [front],
      confirmed_impact: NO_IMPACT,
    })
  })
  vi.mocked(media.snapshot).mockResolvedValue(withoutFront('6'))
  await act(async () => {
    await result.current.retry()
  })
  await act(async () => {
    await result.current.move([back], group)
  })

  expect(result.current.selected).toEqual([back])
  expect(vi.mocked(media.edit).mock.calls[2][1]).toMatchObject({ expected_revision: '5' })
})

/** Holds the next media read open until the returned function answers it. */
function heldRead(media: MediaClient) {
  let answer: (value: MediaSnapshotDto) => void = () => undefined

  vi.mocked(media.snapshot).mockReturnValueOnce(
    new Promise<MediaSnapshotDto>((resolve) => (answer = resolve)),
  )
  return (value: MediaSnapshotDto) => answer(value)
}

test('files the batch no longer has leave the selection', async () => {
  const media = client()
  vi.mocked(media.edit).mockRejectedValueOnce(new Error('lost'))
  const { evidence, ...rest } = withoutFront('6')
  const empty: MediaSnapshotDto = {
    ...rest,
    evidence: [],
    removed: [
      ...rest.removed!,
      {
        ...rest.removed![0],
        id: back,
        label: 'Back marking',
        removed_revision: '6',
        position: 1,
        removed_versions: evidence[0].versions.map(({ id, kind, media_type }) => ({
          id,
          kind,
          media_type,
        })),
      },
    ],
  }
  expect(() => validate('MediaSnapshot', empty)).not.toThrow()
  vi.mocked(media.edit).mockResolvedValueOnce(empty)
  const { result } = await mount(media)
  act(() => result.current.select([front, back]))
  await act(async () => {
    await result.current.send({
      kind: 'remove',
      evidence_ids: [front],
      confirmed_impact: NO_IMPACT,
    })
  })
  vi.mocked(media.snapshot).mockResolvedValue(empty)
  await act(async () => {
    await result.current.retry()
  })

  expect(result.current.selected).toEqual([])
  expect(result.current.selectedRevision()).toBeNull()
})

test('files selected while a saved move is read again stay selected', async () => {
  const media = client()
  const { result } = await mount(media)
  act(() => result.current.select([front]))
  const answer = heldRead(media)
  let moved: Promise<unknown> = Promise.resolve()
  await act(async () => {
    moved = result.current.move([front], group)
    await vi.waitFor(() => expect(media.snapshot).toHaveBeenCalledTimes(2))
  })
  expect(result.current.selected).toEqual([])
  act(() => result.current.select([back]))
  await act(async () => {
    answer(snapshot('5'))
    await moved
  })

  expect(result.current.selected).toEqual([back])
  expect(result.current.selectedRevision()).toBe('5')
})

test('a reload does not count for files selected while it ran', async () => {
  const media = client()
  const { result } = await mount(media)
  act(() => result.current.select([front]))
  const answer = heldRead(media)
  let reloaded: Promise<unknown> = Promise.resolve()
  await act(async () => {
    reloaded = result.current.reconcile()
    await vi.waitFor(() => expect(media.snapshot).toHaveBeenCalledTimes(2))
  })
  act(() => result.current.select([back]))
  await act(async () => {
    answer(snapshot('6'))
    await reloaded
  })
  expect(result.current.snapshot?.revision).toBe('6')
  expect(result.current.selectedRevision()).toBe('4')

  vi.mocked(media.snapshot).mockResolvedValue(snapshot('6'))
  await act(async () => {
    await result.current.reconcile()
  })
  expect(result.current.selectedRevision()).toBe('6')
})

test('moving a file that is not selected is sent at the revision on screen', async () => {
  const media = client()
  const { result } = await mount(media)
  act(() => result.current.select([front], '3'))
  await act(async () => {
    await result.current.move([back], group)
  })

  expect(vi.mocked(media.edit).mock.calls[0][1]).toMatchObject({
    expected_revision: '4',
    change: { evidence_ids: [back] },
  })
})

test('a command’s own conflict message is never shown for the command after it', async () => {
  const media = client()
  const { result } = await mount(media)
  const answer = heldRead(media)
  let first: Promise<unknown> = Promise.resolve()
  await act(async () => {
    first = result.current.move([front], group, '4', {
      refusals: { revision_conflict: 'The first was refused' },
    })
    await vi.waitFor(() => expect(media.snapshot).toHaveBeenCalledTimes(2))
  })
  vi.mocked(media.edit).mockRejectedValueOnce(new Error('lost'))
  await act(async () => {
    await result.current.move([back], group)
  })
  await act(async () => {
    answer(snapshot('5'))
    await first
  })
  vi.mocked(media.edit).mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
  await act(async () => {
    await result.current.retry()
  })

  expect(result.current.error).toBe('')
  expect(result.current.command.message).toMatch(/^Another client saved first/)
})

test.each([
  ['reload', 'finishes'],
  ['reload', 'fails'],
  ['Refresh', 'fails'],
])('a %s that %s keeps a refusal shown while it ran', async (read, end) => {
  const media = client()
  const { result } = await mount(media)
  act(() => result.current.select([front]))

  let settle: (value: MediaSnapshotDto | Promise<never>) => void = () => undefined

  vi.mocked(media.snapshot).mockReturnValueOnce(
    new Promise<MediaSnapshotDto>((resolve) => (settle = resolve)),
  )
  let reloaded: Promise<unknown> = Promise.resolve()
  await act(async () => {
    reloaded = read === 'reload' ? result.current.reconcile() : result.current.refreshSaved()
    await vi.waitFor(() => expect(media.snapshot).toHaveBeenCalledTimes(2))
  })
  vi.mocked(media.edit).mockRejectedValueOnce(new IntakeRequestError(412, 'revision_conflict'))
  await act(async () => {
    await result.current.move([back], group, '3', {
      refusals: { revision_conflict: 'It was refused' },
    })
  })
  await act(async () => {
    settle(end === 'fails' ? Promise.reject(new Error('offline')) : snapshot('5'))
    await reloaded
  })

  expect(result.current.error).toBe('It was refused')
})

test('a refusal is shown even when something newer has started since its command', async () => {
  const media = client()

  let refuse: (reason: Error) => void = () => undefined

  vi.mocked(media.edit).mockReturnValueOnce(
    new Promise<MediaSnapshotDto>((_resolve, reject) => (refuse = reject)),
  )
  const { result } = await mount(media)
  let undone: Promise<unknown> = Promise.resolve()
  act(() => {
    undone = result.current.move([front], group, '3', {
      refusals: { revision_conflict: 'It was refused' },
    })
  })
  vi.mocked(media.snapshot).mockResolvedValue(snapshot('5'))
  const crop: MediaEditDto = {
    expected_revision: '4',
    change: {
      kind: 'derive',
      evidence_id: front,
      recipe: {
        version: 'documentary-rotated-region/1',
        source_version_id: '80000000-0000-4000-8000-000000000008',
        source_digest: 'a'.repeat(64),
        page: 1,
        source_width: 80,
        source_height: 60,
        center_x_micro: '40000000',
        center_y_micro: '30000000',
        width_micro: '20000000',
        height_micro: '20000000',
        rotation_millidegrees: 0,
        output_width: 20,
        output_height: 20,
        aspect_ratio: null,
      },
    },
  }
  validate('MediaEdit', crop)
  await act(async () => {
    await result.current.saveCrop(crop, crypto.randomUUID())
  })
  await act(async () => {
    refuse(new IntakeRequestError(412, 'revision_conflict'))
    await undone
  })

  expect(result.current.error).toBe('It was refused')
})

test('a Refresh that fails says so', async () => {
  const media = client()
  const { result } = await mount(media)
  vi.mocked(media.snapshot).mockRejectedValue(new Error('offline'))
  await act(async () => {
    expect(await result.current.refreshSaved()).toBeNull()
  })

  expect(result.current.error).toBe('Refresh failed. Local drafts are preserved.')
})
