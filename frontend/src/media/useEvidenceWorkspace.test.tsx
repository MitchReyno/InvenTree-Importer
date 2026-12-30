import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { validate, type MediaSnapshotDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { fixtureScope } from '#/test/render'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaClient } from './types'
import { useEvidenceWorkspace } from './useEvidenceWorkspace'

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
    second = await result.current.send({ kind: 'remove', evidence_ids: [back] })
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
    await result.current.send({ kind: 'remove', evidence_ids: [front] })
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
    await result.current.send({ kind: 'remove', evidence_ids: [front] })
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
