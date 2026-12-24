import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { validate, type MediaReceiptDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WriteGateContext } from '#/context'
import {
  createWriteGate,
  HistoryChanged,
  UnqualifiedHistory,
  WritesBlocked,
} from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { mediaId, photoVersion } from '#/test/media-evidence'
import {
  uploadProgress,
  useUploadQueue,
  type UploadItem,
  type UploadQueuePorts,
} from './useUploadQueue'

const GROUP = mediaId(9)

const photo = (name: string) => new File(['data'], name, { type: 'image/png' })

/** The receipt of the nth file kept. */
function receipt(n: number): MediaReceiptDto {
  const value: MediaReceiptDto = {
    status: 'retained',
    batch_id: mediaId(1),
    evidence_id: mediaId(100 + n),
    version: photoVersion(200 + n, 100 + n),
  }
  validate('MediaReceipt', value)

  return value
}

function queue(overrides: Partial<UploadQueuePorts> = {}) {
  let revision = 0
  let kept = 0
  const ports = {
    currentRevision: vi.fn(async () => String((revision += 1))),
    upload: vi.fn<UploadQueuePorts['upload']>(async () => receipt((kept += 1))),
    finish: vi.fn<UploadQueuePorts['finish']>(async () => true),
    onDirtyChange: vi.fn<UploadQueuePorts['onDirtyChange']>(),
    ...overrides,
  }
  const gate = createWriteGate()

  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(WriteGateContext.Provider, { value: gate }, children)

  const { result, unmount } = renderHook(() => useUploadQueue(ports), { wrapper })

  const add = (...names: string[]) =>
    act(async () => result.current.add(names.map(photo), 'photos', GROUP))

  const statuses = () => result.current.items.map(({ name, status }) => `${name} ${status}`)

  return { add, gate, ports, result, statuses, unmount }
}

describe('uploadProgress', () => {
  const item = (pickId: string, pickSize: number, status: UploadItem['status']): UploadItem => ({
    id: `${pickId}-${status}`,
    name: 'a.png',
    pickId,
    pickSize,
    status,
  })

  it('counts every file picked with those still uploading', () => {
    expect(uploadProgress([])).toBeNull()
    expect(uploadProgress([item('a', 2, 'not_added'), item('a', 2, 'unconfirmed')])).toBeNull()
    // The first of three is already in its group, so it has left the list.
    expect(uploadProgress([item('a', 3, 'uploading'), item('a', 3, 'waiting')])).toEqual({
      current: 2,
      total: 3,
    })
    expect(uploadProgress([item('a', 3, 'preparing'), item('b', 2, 'waiting')])).toEqual({
      current: 4,
      total: 5,
    })
  })
})

describe('useUploadQueue', () => {
  it('sends one file at a time, each at the revision the last one made', async () => {
    const first = deferred<MediaReceiptDto>()
    const { add, ports, statuses } = queue({
      upload: vi
        .fn<UploadQueuePorts['upload']>()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(receipt(2)),
    })
    await add('a.png', 'b.png')

    expect(statuses()).toEqual(['a.png uploading', 'b.png waiting'])
    expect(vi.mocked(ports.onDirtyChange).mock.calls).toEqual([[true]])
    // The second file's revision is read only once the first is kept.
    expect(ports.currentRevision).toHaveBeenCalledTimes(1)
    await act(async () => first.resolve(receipt(1)))
    await waitFor(() => expect(statuses()).toEqual([]))
    expect(vi.mocked(ports.upload).mock.calls.map(([file, , at]) => [file.name, at])).toEqual([
      ['a.png', '1'],
      ['b.png', '2'],
    ])
    expect(vi.mocked(ports.finish).mock.calls).toEqual([
      [receipt(1), GROUP, expect.any(Function)],
      [receipt(2), GROUP, expect.any(Function)],
    ])
    expect(ports.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('refuses a file the server would, without sending it', async () => {
    const { ports, result, statuses } = queue()
    const pdf = new File(['data'], 'sheet.pdf', { type: 'application/pdf' })
    const refused = [
      pdf,
      new File([], 'empty.png', { type: 'image/png' }),
      photo('a\u0007.png'),
      Object.defineProperty(photo('big.png'), 'size', { value: 20 * 1024 * 1024 + 1 }),
    ]
    await act(async () => result.current.add(refused, 'photos'))

    expect(result.current.items.map(({ reason }) => reason)).toEqual([
      'Choose a nonempty JPEG or PNG photo, or a PDF document.',
      'Choose a nonempty JPEG or PNG photo, or a PDF document.',
      'Rename the file: its name must be 1 to 256 characters without control characters.',
      'Files can be up to 20 MiB.',
    ])
    expect(ports.upload).not.toHaveBeenCalled()
    expect(ports.onDirtyChange).not.toHaveBeenCalled()
    for (const { id } of result.current.items) {
      act(() => result.current.dismiss(id))
    }
    // A mixed drop takes the same document as one.
    await act(async () => result.current.addMixed([pdf, photo('a.png')]))
    await waitFor(() => expect(statuses()).toEqual([]))
    expect(ports.upload).toHaveBeenCalledTimes(2)
  })

  it('sends a file once more when another change moved the revision, then gives up', async () => {
    const conflict = new IntakeRequestError(409, 'revision_conflict')
    const upload = vi
      .fn<UploadQueuePorts['upload']>()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce(receipt(1))
      .mockRejectedValue(conflict)
    const { add, result, statuses } = queue({ upload })
    await add('a.png')
    await waitFor(() => expect(statuses()).toEqual([]))
    const [[, firstKey], [, secondKey]] = upload.mock.calls
    expect(secondKey).not.toBe(firstKey)

    await add('b.png')
    await waitFor(() => expect(statuses()).toEqual(['b.png not_added']))
    expect(upload).toHaveBeenCalledTimes(4)
    expect(result.current.items[0].reason).toMatch(/^Evidence kept changing/)
  })

  it('retries a lost answer as the exact request, and goes on with the rest', async () => {
    const upload = vi
      .fn<UploadQueuePorts['upload']>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(receipt(2))
      .mockResolvedValueOnce(receipt(1))
    const { add, ports, result, statuses } = queue({ upload })
    await add('a.png', 'b.png')
    await waitFor(() => expect(statuses()).toEqual(['a.png unconfirmed']))
    const [{ id }] = result.current.items

    // It may be saved, so it can't be dismissed.
    act(() => result.current.dismiss(id))
    expect(statuses()).toHaveLength(1)
    expect(ports.onDirtyChange).toHaveBeenLastCalledWith(true)
    await act(async () => result.current.retry(id))
    await waitFor(() => expect(statuses()).toEqual([]))
    expect(upload.mock.calls[2].slice(1)).toEqual(upload.mock.calls[0].slice(1))
  })

  it('reads a kept file again rather than upload it twice', async () => {
    const finish = vi
      .fn<UploadQueuePorts['finish']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(false)
    const { add, ports, result, statuses } = queue({ finish })
    await add('a.png')
    await waitFor(() => expect(statuses()).toEqual(['a.png unread']))
    const [{ evidenceId, id }] = result.current.items
    act(() => result.current.retry(id))
    act(() => result.current.resume(id))
    expect(statuses()).toEqual(['a.png unread'])
    await act(async () => result.current.readAgain(id))

    await waitFor(() => expect(statuses()).toEqual(['a.png ungrouped']))
    expect(ports.upload).toHaveBeenCalledTimes(1)
    // The notice goes once a read shows the file in a group.
    act(() => result.current.forgetPlaced([{ id: evidenceId!, group_id: null }]))
    expect(statuses()).toHaveLength(1)
    act(() => result.current.forgetPlaced([{ id: evidenceId!, group_id: GROUP }]))
    expect(statuses()).toEqual([])
  })

  it('pauses the rest when writes stop, and resumes none while they are off', async () => {
    const first = deferred<MediaReceiptDto>()
    const { add, gate, ports, result, statuses } = queue({
      upload: vi.fn<UploadQueuePorts['upload']>().mockReturnValueOnce(first.promise),
    })
    await add('a.png', 'b.png')
    act(() => gate.latch('no_database'))
    await act(async () => first.resolve(receipt(1)))

    await waitFor(() => expect(statuses()).toEqual(['b.png paused']))
    expect(ports.upload).toHaveBeenCalledTimes(1)
    const [{ id }] = result.current.items
    await act(async () => result.current.resume(id))
    expect(statuses()).toEqual(['b.png paused'])
    act(() => result.current.dismiss(id))
    expect(ports.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('refuses a file when the current revision is refused, and pauses when it can’t be read', async () => {
    const currentRevision = vi
      .fn<UploadQueuePorts['currentRevision']>()
      .mockRejectedValueOnce(new IntakeRequestError(404, 'not_found'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce('1')
    const { add, ports, result, statuses } = queue({ currentRevision })
    await add('a.png', 'b.png', 'c.png')
    await waitFor(() =>
      expect(statuses()).toEqual(['a.png not_added', 'b.png paused', 'c.png paused']),
    )

    expect(result.current.items[0].reason).toMatch(/^Current saved evidence could not be read/)
    expect(ports.upload).not.toHaveBeenCalled()
    await act(async () => result.current.resume(result.current.items[1].id))
    await waitFor(() => expect(statuses()).toEqual(['a.png not_added', 'c.png paused']))
  })

  it.each([
    ['sent to an earlier database', new HistoryChanged(200), 'unconfirmed'],
    ['answered without naming its database', new UnqualifiedHistory(200), 'unconfirmed'],
    ['held back before it was sent', new HistoryChanged(), 'paused'],
    ['held back as writes are off', new WritesBlocked('update_required'), 'paused'],
  ])('stops the queue at a file %s', async (_name, error, status) => {
    const upload = vi.fn<UploadQueuePorts['upload']>().mockRejectedValue(error)
    const { add, statuses } = queue({ upload })
    await add('a.png', 'b.png')

    await waitFor(() => expect(statuses()).toEqual([`a.png ${status}`, 'b.png paused']))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('sends nothing more once its page has gone', async () => {
    const first = deferred<MediaReceiptDto>()
    const { add, ports, unmount } = queue({
      upload: vi.fn<UploadQueuePorts['upload']>().mockReturnValueOnce(first.promise),
    })
    await add('a.png', 'b.png')
    unmount()
    await act(async () => first.resolve(receipt(1)))

    expect(ports.finish).not.toHaveBeenCalled()
    expect(ports.upload).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ports.onDirtyChange).mock.calls).toEqual([[true]])
  })
})
