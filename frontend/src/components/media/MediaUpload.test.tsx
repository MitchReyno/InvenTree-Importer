import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import type { MediaReceiptDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { WriteGateContext } from '#/context'
import { createWriteGate, HistoryChanged, UnqualifiedHistory } from '#/lifecycle/write-gate'
import { render } from '#/test/render'
import { uploadProgress, useUploadQueue, type UploadQueuePorts } from '#/media/useUploadQueue'
import { MediaUpload, type EvidenceUploadHandle } from './MediaUpload'
import { UploadTile } from './UploadTile'

afterEach(() => {
  vi.restoreAllMocks()
})

type HarnessProps = UploadQueuePorts & { disabled: boolean }

function Harness({ disabled, ...ports }: HarnessProps) {
  const queue = useUploadQueue(ports)
  return (
    <>
      <MediaUpload chooseDisabled={disabled} noteDisabled={false} queue={queue} />
      <section aria-label="Grid" tabIndex={-1}>
        {queue.items.map((item) => (
          <UploadTile key={item.id} item={item} disabled={disabled} queue={queue} />
        ))}
      </section>
    </>
  )
}

function receipt(name: string): MediaReceiptDto {
  return {
    status: 'retained',
    batch_id: '10000000-0000-4000-8000-000000000001',
    evidence_id: `evidence-${name}`,
    version: {
      id: `version-${name}`,
      evidence_id: `evidence-${name}`,
      kind: 'original',
      digest: 'a'.repeat(64),
      byte_size: '4',
      media_type: 'image/png',
      state: 'queued',
      decoder_build: null,
      recipe: null,
      pages: [],
    },
  }
}

function ports(overrides: Partial<UploadQueuePorts> = {}): UploadQueuePorts {
  let revision = 1
  return {
    currentRevision: vi.fn(async () => String(revision++)),
    upload: vi.fn(async (file: File) => receipt(file.name)),
    finish: vi.fn(async () => true),
    onDirtyChange: vi.fn(),
    ...overrides,
  }
}

function photo(name: string) {
  return new File(['data'], name, { type: 'image/png' })
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined

  let reject: (reason: unknown) => void = () => undefined

  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

// The picker returns focus, which briefly re-reads the batch; the chosen file arrives in that window.
test('a photo chosen while uploads are briefly unavailable starts uploading at once', async () => {
  const queue = ports()
  render(<Harness {...queue} disabled />)

  fireEvent.change(screen.getByLabelText('Choose photos'), {
    target: { files: [photo('bench.jpg')] },
  })

  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button', { name: /Retain/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /Discard/ })).toBeNull()
})

test('pickers accept several files', () => {
  render(<Harness {...ports()} disabled={false} />)
  expect(screen.getByLabelText('Choose photos')).toHaveAttribute('multiple')
  expect(screen.getByLabelText('Choose document')).toHaveAttribute('multiple')
})

// Without `capture` a phone may offer its own sheet; which routes it offers is checked on devices.
test('the photos picker takes several JPEG or PNG files and sets no capture', () => {
  render(<Harness {...ports()} disabled={false} />)
  const photos = screen.getByLabelText('Choose photos')
  expect(photos).not.toHaveAttribute('capture')
  expect(photos).toHaveAttribute('accept', 'image/jpeg,image/png')
})

test('several files upload one after another, each with its own key and the current revision', async () => {
  const user = userEvent.setup()
  const first = deferred<MediaReceiptDto>()
  const queue = ports({
    upload: vi.fn(async (file: File) =>
      file.name === 'a.png' ? first.promise : receipt(file.name),
    ),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [
    photo('a.png'),
    photo('b.png'),
    photo('c.png'),
  ])

  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  const tiles = screen.getAllByRole('group', { name: /^Upload of / })
  expect(tiles).toHaveLength(3)
  for (const tile of tiles) {
    expect(within(tile).getByRole('status')).toHaveTextContent('Uploading…')
  }
  expect(queue.onDirtyChange).toHaveBeenLastCalledWith(true)

  await act(async () => first.resolve(receipt('a.png')))
  await waitFor(() => expect(queue.upload).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(queue.finish).toHaveBeenCalledTimes(3))

  const calls = vi.mocked(queue.upload).mock.calls
  expect(calls.map(([file]) => file.name)).toEqual(['a.png', 'b.png', 'c.png'])
  expect(calls.map(([, , revision]) => revision)).toEqual(['1', '2', '3'])
  expect(new Set(calls.map(([, key]) => key)).size).toBe(3)
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))
  expect(screen.queryAllByRole('group', { name: /^Upload of / })).toHaveLength(0)
})

test('a refused file shows Not added with its reason and Dismiss, and later files continue', async () => {
  const user = userEvent.setup()
  const queue = ports({
    upload: vi.fn(async (file: File) => {
      if (file.name === 'a.png') {
        throw new IntakeRequestError(409, 'media_capacity')
      }
      return receipt(file.name)
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [photo('a.png'), photo('b.png')])

  const refused = await screen.findByRole('group', { name: 'Upload of a.png' })
  expect(within(refused).getByRole('alert')).toHaveTextContent(
    /Not added.*200-file limit.*Deleted files count towards it/,
  )
  await waitFor(() => expect(queue.finish).toHaveBeenCalledOnce())
  expect(vi.mocked(queue.upload).mock.calls[1][0].name).toBe('b.png')
  // A file that was not added leaves nothing to protect.
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))

  await user.click(within(refused).getByRole('button', { name: 'Dismiss a.png' }))
  expect(screen.queryByRole('group', { name: 'Upload of a.png' })).toBeNull()
})

test('an unsupported file shows Not added without sending anything', async () => {
  const user = userEvent.setup({ applyAccept: false })
  const queue = ports()
  render(<Harness {...queue} disabled={false} />)

  await user.upload(
    screen.getByLabelText('Choose photos'),
    new File(['gif'], 'packet.gif', { type: 'image/gif' }),
  )

  const refused = screen.getByRole('group', { name: 'Upload of packet.gif' })
  expect(within(refused).getByText(/Not added/)).toBeVisible()
  expect(within(refused).getByText(/JPEG or PNG/)).toBeVisible()
  expect(queue.upload).not.toHaveBeenCalled()
  expect(queue.currentRevision).not.toHaveBeenCalled()
})

test('a lost response leaves Retry, later files continue, and Retry resends the identical request', async () => {
  const user = userEvent.setup()
  let lose = true
  const queue = ports({
    upload: vi.fn(async (file: File) => {
      if (file.name === 'a.png' && lose) {
        lose = false
        throw new TypeError('network')
      }
      return receipt(file.name)
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [photo('a.png'), photo('b.png')])

  const unconfirmed = await screen.findByRole('group', { name: 'Upload of a.png' })
  expect(within(unconfirmed).getByRole('alert')).toHaveTextContent(/Upload not confirmed/)
  await waitFor(() => expect(queue.finish).toHaveBeenCalledOnce())
  expect(queue.onDirtyChange).toHaveBeenLastCalledWith(true)

  await user.click(within(unconfirmed).getByRole('button', { name: 'Retry a.png' }))

  await waitFor(() => expect(queue.upload).toHaveBeenCalledTimes(3))
  const calls = vi.mocked(queue.upload).mock.calls
  expect(calls[2]).toEqual(calls[0])
  expect(calls[2][0]).toBe(calls[0][0])
  await waitFor(() => expect(queue.finish).toHaveBeenCalledTimes(2))
  expect(vi.mocked(queue.finish).mock.calls[1][0]).toEqual(receipt('a.png'))
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))
  expect(screen.queryByRole('group', { name: 'Upload of a.png' })).toBeNull()
})

test('Retry that meets a revision refusal sends the file once more with a new key at the current revision', async () => {
  const user = userEvent.setup()
  const attempts: string[] = []
  const queue = ports({
    upload: vi.fn(async (file: File, key: string) => {
      attempts.push(key)
      if (attempts.length === 1) {
        throw new TypeError('network')
      }
      if (attempts.length === 2) {
        throw new IntakeRequestError(412, 'revision_conflict')
      }
      return receipt(file.name)
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))
  const unconfirmed = await screen.findByRole('group', { name: 'Upload of a.png' })
  await user.click(within(unconfirmed).getByRole('button', { name: 'Retry a.png' }))

  await waitFor(() => expect(queue.finish).toHaveBeenCalledOnce())
  const calls = vi.mocked(queue.upload).mock.calls
  expect(calls).toHaveLength(3)
  expect(calls[1]).toEqual(calls[0])
  expect(calls[2][1]).not.toBe(calls[0][1])
  expect(calls[2][2]).toBe('2')
  expect(calls[2][0]).toBe(calls[0][0])
})

test('a second revision refusal marks the file Not added', async () => {
  const user = userEvent.setup()
  const queue = ports({
    upload: vi.fn(async () => {
      throw new IntakeRequestError(412, 'revision_conflict')
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))

  const refused = await screen.findByRole('group', { name: 'Upload of a.png' })
  expect(within(refused).getByText(/Not added/)).toBeVisible()
  expect(queue.upload).toHaveBeenCalledTimes(2)
  expect(queue.finish).not.toHaveBeenCalled()
})

test('a retained file whose read fails stays protected and offers the read again, never a second upload', async () => {
  const user = userEvent.setup()
  const queue = ports({ finish: vi.fn().mockRejectedValueOnce(new Error('offline')) })
  vi.mocked(queue.finish).mockResolvedValue(true)
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))

  const unread = await screen.findByRole('group', { name: 'Upload of a.png' })
  expect(within(unread).getByText(/Added\. The current evidence could not be read/)).toBeVisible()
  expect(queue.onDirtyChange).toHaveBeenLastCalledWith(true)
  expect(within(unread).queryByRole('button', { name: 'Retry a.png' })).toBeNull()

  await user.click(within(unread).getByRole('button', { name: 'Read a.png again' }))
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))
  expect(queue.upload).toHaveBeenCalledOnce()
  expect(queue.finish).toHaveBeenCalledTimes(2)
})

test('a file that could not join its group says so and stays dismissible', async () => {
  const user = userEvent.setup()
  const queue = ports({ finish: vi.fn(async () => false) })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))

  const ungrouped = await screen.findByRole('group', { name: 'Upload of a.png' })
  expect(within(ungrouped).getByText(/Added to Ungrouped/)).toBeVisible()
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))
  await user.click(within(ungrouped).getByRole('button', { name: 'Dismiss a.png' }))
  expect(screen.queryByRole('group', { name: 'Upload of a.png' })).toBeNull()
})

test('Retry keeps focus on its tile while the file uploads again', async () => {
  const user = userEvent.setup()
  let lose = true
  const queue = ports({
    upload: vi.fn(async (file: File) => {
      if (lose) {
        lose = false
        throw new TypeError('network')
      }
      return receipt(file.name)
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))
  const tile = await screen.findByRole('group', { name: 'Upload of a.png' })
  vi.mocked(queue.upload).mockImplementation(() => new Promise(() => undefined))
  await user.click(within(tile).getByRole('button', { name: 'Retry a.png' }))
  expect(tile).toHaveFocus()
})

test('a focused tile that leaves once its file is added hands focus to the group region', async () => {
  const user = userEvent.setup()
  let lose = true
  const queue = ports({
    upload: vi.fn(async (file: File) => {
      if (lose) {
        lose = false
        throw new TypeError('network')
      }
      return receipt(file.name)
    }),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))
  const tile = await screen.findByRole('group', { name: 'Upload of a.png' })
  await user.click(within(tile).getByRole('button', { name: 'Retry a.png' }))

  await waitFor(() => expect(tile).not.toBeInTheDocument())
  expect(screen.getByRole('region', { name: 'Grid' })).toHaveFocus()
})

test('Dismiss moves focus to the next tile rather than losing it', async () => {
  const user = userEvent.setup({ applyAccept: false })
  render(<Harness {...ports()} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [
    new File(['gif'], 'one.gif', { type: 'image/gif' }),
    new File(['gif'], 'two.gif', { type: 'image/gif' }),
  ])
  const first = screen.getByRole('group', { name: 'Upload of one.gif' })
  await user.click(within(first).getByRole('button', { name: 'Dismiss one.gif' }))

  expect(screen.getByRole('button', { name: 'Dismiss two.gif' })).toHaveFocus()
})

test('a file whose name the server would refuse is not sent', async () => {
  const user = userEvent.setup()
  const queue = ports()
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('bad\u0007name.png'))

  const refused = screen.getByRole('group', { name: 'Upload of bad\u0007name.png' })
  expect(within(refused).getByRole('alert')).toHaveTextContent(/Not added.*Rename the file/)
  expect(queue.upload).not.toHaveBeenCalled()
})

test('a file over 20 MiB is not sent', async () => {
  const user = userEvent.setup()
  const queue = ports()
  render(<Harness {...queue} disabled={false} />)
  const large = photo('large.png')
  Object.defineProperty(large, 'size', { value: 20 * 1024 * 1024 + 1 })

  await user.upload(screen.getByLabelText('Choose photos'), large)

  const refused = screen.getByRole('group', { name: 'Upload of large.png' })
  expect(within(refused).getByRole('alert')).toHaveTextContent(/Not added.*up to 20 MiB/)
  expect(queue.upload).not.toHaveBeenCalled()
})

test('a failed revision read leaves the file unsent and Not added', async () => {
  const user = userEvent.setup()
  const queue = ports({
    currentRevision: vi.fn(async () =>
      Promise.reject(new IntakeRequestError(404, 'batch_not_found')),
    ),
  })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))

  const refused = await screen.findByRole('group', { name: 'Upload of a.png' })
  await waitFor(() =>
    expect(within(refused).getByRole('alert')).toHaveTextContent(/Not added.*was not sent/),
  )
  expect(queue.upload).not.toHaveBeenCalled()
  await waitFor(() => expect(queue.onDirtyChange).toHaveBeenLastCalledWith(false))
})

test('unmounting stops later files and the follow-up read of one in flight', async () => {
  const user = userEvent.setup()
  const first = deferred<MediaReceiptDto>()
  const queue = ports({ upload: vi.fn(() => first.promise) })
  const view = render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [photo('a.png'), photo('b.png')])
  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  view.unmount()
  await act(async () => first.resolve(receipt('a.png')))

  expect(queue.upload).toHaveBeenCalledOnce()
  expect(queue.finish).not.toHaveBeenCalled()
})

test('a refusal arriving after unmount does not report to the navigation guard', async () => {
  const user = userEvent.setup()
  const first = deferred<MediaReceiptDto>()
  const queue = ports({ upload: vi.fn(() => first.promise) })
  const view = render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))
  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  view.unmount()
  const reports = vi.mocked(queue.onDirtyChange).mock.calls.length
  await act(async () => first.reject(new IntakeRequestError(409, 'media_capacity')))

  expect(queue.onDirtyChange).toHaveBeenCalledTimes(reports)
})

test('Dismiss moves focus to the previous tile when the next has no enabled control', async () => {
  const user = userEvent.setup({ applyAccept: false })
  const queue = ports({ upload: vi.fn(() => new Promise<MediaReceiptDto>(() => undefined)) })
  render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), [
    new File(['gif'], 'one.gif', { type: 'image/gif' }),
    new File(['gif'], 'two.gif', { type: 'image/gif' }),
    photo('three.png'),
  ])
  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  const second = screen.getByRole('group', { name: 'Upload of two.gif' })
  await user.click(within(second).getByRole('button', { name: 'Dismiss two.gif' }))

  expect(screen.getByRole('button', { name: 'Dismiss one.gif' })).toHaveFocus()
})

test('unmounting after a revision refusal does not send the file again', async () => {
  const user = userEvent.setup()
  const first = deferred<MediaReceiptDto>()
  const queue = ports({ upload: vi.fn(() => first.promise) })
  const view = render(<Harness {...queue} disabled={false} />)

  await user.upload(screen.getByLabelText('Choose photos'), photo('a.png'))
  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  view.unmount()
  await act(async () => first.reject(new IntakeRequestError(412, 'revision_conflict')))

  expect(queue.upload).toHaveBeenCalledOnce()
  expect(queue.currentRevision).toHaveBeenCalledOnce()
})

test('progress counts every file picked together, including one already refused', () => {
  const pick = { pickId: 'pick', pickSize: 3, groupId: 'group' }
  expect(
    uploadProgress([
      { ...pick, id: '1', name: 'a.png', status: 'not_added' },
      { ...pick, id: '3', name: 'c.png', status: 'uploading' },
      { ...pick, id: '4', name: 'd.png', status: 'waiting' },
    ]),
  ).toEqual({ current: 2, total: 3 })
  expect(uploadProgress([{ ...pick, id: '1', name: 'a.png', status: 'not_added' }])).toBeNull()
})

test('a mixed set is typed per file and counted as one pick', async () => {
  const first = deferred<MediaReceiptDto>()
  const queue = ports({ upload: vi.fn(() => first.promise) })
  const { result } = renderHook(() => useUploadQueue(queue))

  act(() =>
    result.current.addMixed(
      [
        new File(['jpeg'], 'a.jpg', { type: 'image/jpeg' }),
        photo('b.png'),
        new File(['pdf'], 'c.pdf', { type: 'application/pdf' }),
        new File(['zip'], 'd.zip', { type: 'application/zip' }),
      ],
      'group',
    ),
  )

  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  const items = result.current.items
  expect(new Set(items.map((item) => item.pickId)).size).toBe(1)
  expect(items.every((item) => item.groupId === 'group' && item.pickSize === 4)).toBe(true)
  expect(items.map((item) => item.status)).toEqual(['uploading', 'waiting', 'waiting', 'not_added'])
  expect(items[3].reason).toMatch(/JPEG or PNG photo, or a PDF/)
  expect(uploadProgress(items)).toEqual({ current: 2, total: 4 })
})

const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

function renderPickers({ android, disabled = false }: { android: boolean; disabled?: boolean }) {
  if (android) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID_CHROME)
  }
  // A modal leaves the page behind it inert, and an inert input may not open its picker.
  const inertWhenClicked: boolean[] = []
  const clicked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
    this: HTMLInputElement,
  ) {
    inertWhenClicked.push(this.closest('[inert]') !== null)
  })
  const queue = { add: vi.fn() }
  const handle = createRef<EvidenceUploadHandle>()
  const view = render(
    <MediaUpload ref={handle} chooseDisabled={disabled} noteDisabled={false} queue={queue} />,
  )
  return { clicked, inertWhenClicked, queue, handle, view }
}

function clickedInputs(clicked: ReturnType<typeof renderPickers>['clicked']) {
  return clicked.mock.contexts
}

test('on Android, Take photos offers Camera or Photo library before opening a picker', async () => {
  const user = userEvent.setup()
  const { clicked } = renderPickers({ android: true })

  await user.click(screen.getByRole('button', { name: 'Take photos' }))

  const choice = screen.getByRole('dialog', { name: 'Take photos' })
  expect(within(choice).getByRole('button', { name: 'Camera' })).toBeEnabled()
  expect(within(choice).getByRole('button', { name: 'Photo library' })).toBeEnabled()
  expect(clicked).not.toHaveBeenCalled()
})

test('on Android, Camera opens a JPEG or PNG camera input and its photo goes to the chosen group', async () => {
  const user = userEvent.setup()
  const { clicked, inertWhenClicked, queue, handle } = renderPickers({ android: true })

  act(() => handle.current?.choose('photos', 'group-1'))
  await user.click(screen.getByRole('button', { name: 'Camera' }))

  const camera = screen.getByLabelText('Take a photo')
  expect(clickedInputs(clicked)).toEqual([camera])
  expect(inertWhenClicked).toEqual([false])
  expect(camera).toHaveAttribute('capture', 'environment')
  expect(camera).toHaveAttribute('accept', 'image/jpeg,image/png')
  expect(camera).not.toHaveAttribute('multiple')
  expect(screen.queryByRole('dialog')).toBeNull()

  const taken = photo('camera.jpg')
  fireEvent.change(camera, { target: { files: [taken] } })
  expect(queue.add).toHaveBeenCalledWith([taken], 'photos', 'group-1')
})

test('on Android, Photo library opens the several-photo input without capture', async () => {
  const user = userEvent.setup()
  const { clicked, inertWhenClicked, queue, handle } = renderPickers({ android: true })

  act(() => handle.current?.choose('photos', 'group-2'))
  await user.click(screen.getByRole('button', { name: 'Photo library' }))

  const library = screen.getByLabelText('Choose photos')
  expect(clickedInputs(clicked)).toEqual([library])
  expect(inertWhenClicked).toEqual([false])
  expect(library).toHaveAttribute('multiple')
  expect(library).not.toHaveAttribute('capture')
  expect(screen.queryByRole('dialog')).toBeNull()

  const picked = [photo('a.png'), photo('b.png')]
  fireEvent.change(library, { target: { files: picked } })
  expect(queue.add).toHaveBeenCalledWith(picked, 'photos', 'group-2')
})

test('elsewhere, Take photos opens the photos input directly, as before', async () => {
  const user = userEvent.setup()
  const { clicked } = renderPickers({ android: false })

  await user.click(screen.getByRole('button', { name: 'Take photos' }))

  expect(screen.queryByRole('dialog')).toBeNull()
  const library = screen.getByLabelText('Choose photos')
  expect(clickedInputs(clicked)).toEqual([library])
  expect(library).not.toHaveAttribute('capture')
})

test('on Android, Add document still opens the document input directly', async () => {
  const user = userEvent.setup()
  const { clicked } = renderPickers({ android: true })

  await user.click(screen.getByRole('button', { name: 'Add document' }))

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(clickedInputs(clicked)).toEqual([screen.getByLabelText('Choose document')])
})

test('while picking is disabled, Take photos opens neither the choice nor a picker', () => {
  const { clicked, handle } = renderPickers({ android: true, disabled: true })

  expect(screen.getByRole('button', { name: 'Take photos' })).toBeDisabled()
  act(() => handle.current?.choose('photos', 'group-1'))

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(clicked).not.toHaveBeenCalled()
})

test('a choice left open when picking becomes disabled opens no picker', async () => {
  const user = userEvent.setup()
  const { clicked, handle, view, queue } = renderPickers({ android: true })

  act(() => handle.current?.choose('photos'))
  view.rerender(<MediaUpload ref={handle} chooseDisabled noteDisabled={false} queue={queue} />)

  expect(screen.getByRole('button', { name: 'Camera' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Photo library' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect(clicked).not.toHaveBeenCalled()
})

test('closing the choice after picking became disabled keeps focus beside the pickers', async () => {
  const user = userEvent.setup()
  const { handle, view, queue } = renderPickers({ android: true })

  await user.click(screen.getByRole('button', { name: 'Take photos' }))
  view.rerender(<MediaUpload ref={handle} chooseDisabled noteDisabled={false} queue={queue} />)
  await user.keyboard('{Escape}')

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).not.toBe(document.body)
  expect(document.activeElement).toContainElement(
    screen.getByRole('button', { name: 'Take photos' }),
  )
})

test('a history boundary during an upload marks it unconfirmed with its key, stops remaining waiting files, and keeps dirty true', async () => {
  const onDirtyChange = vi.fn()
  const attempt = deferred<MediaReceiptDto>()
  const queue = ports({
    currentRevision: vi.fn(async () => 'rev-1'),
    upload: vi.fn(() => attempt.promise),
    onDirtyChange,
  })
  const { result } = renderHook(() => useUploadQueue(queue))

  act(() => result.current.add([photo('first.png'), photo('second.png')], 'photos'))
  await waitFor(() => expect(queue.upload).toHaveBeenCalledOnce())
  const [, firstKey] = vi.mocked(queue.upload).mock.calls[0]!
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)

  await act(async () => {
    attempt.reject(new HistoryChanged(200))
  })

  await waitFor(() =>
    expect(result.current.items.map((item) => item.status)).toEqual(['unconfirmed', 'paused']),
  )
  expect(queue.upload).toHaveBeenCalledOnce()
  expect(vi.mocked(queue.currentRevision)).toHaveBeenCalledOnce()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)

  // Retry reuses the exact earlier key if invoked directly.
  vi.mocked(queue.upload).mockImplementationOnce(async () => receipt('first'))
  act(() => result.current.retry(result.current.items[0]!.id))
  await waitFor(() => expect(queue.upload).toHaveBeenCalledTimes(2))
  expect(vi.mocked(queue.upload).mock.calls[1]![1]).toBe(firstKey)
})

test('a history boundary while reading current revision pauses queued files and keeps dirty true', async () => {
  const onDirtyChange = vi.fn()
  const queue = ports({
    currentRevision: vi.fn(async () => {
      throw new HistoryChanged()
    }),
    onDirtyChange,
  })
  const { result } = renderHook(() => useUploadQueue(queue))

  act(() => result.current.add([photo('first.png'), photo('second.png')], 'photos'))

  await waitFor(() => expect(vi.mocked(queue.currentRevision)).toHaveBeenCalledOnce())
  await waitFor(() =>
    expect(result.current.items.map((item) => item.status)).toEqual(['paused', 'paused']),
  )
  expect(queue.upload).not.toHaveBeenCalled()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test('finish returning false after a boundary keeps the upload unread and stops draining remaining files', async () => {
  const onDirtyChange = vi.fn()
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const finishResult = deferred<boolean>()
  const queue = ports({
    currentRevision: vi.fn(async () => 'rev-1'),
    upload: vi.fn(async () => receipt('first')),
    finish: vi.fn(() => finishResult.promise),
    onDirtyChange,
  })
  const { result } = renderHook(() => useUploadQueue(queue), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })

  act(() => result.current.add([photo('first.png'), photo('second.png')], 'photos', 'group-1'))
  await waitFor(() => expect(queue.finish).toHaveBeenCalledOnce())

  await act(async () => {
    gate.observeHistory('70000000-0000-4000-8000-00000000000b')
    finishResult.resolve(false)
  })

  await waitFor(() =>
    expect(result.current.items.map((item) => item.status)).toEqual(['unread', 'paused']),
  )
  expect(queue.upload).toHaveBeenCalledOnce()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
})

test('unqualified or blocked revision reads keep queued files waiting and halt draining', async () => {
  const onDirtyChange = vi.fn()
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const queue = ports({
    currentRevision: vi.fn(async () => {
      throw new UnqualifiedHistory(404)
    }),
    onDirtyChange,
  })
  const { result, unmount } = renderHook(() => useUploadQueue(queue), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })

  act(() => result.current.add([photo('first.png'), photo('second.png')], 'photos'))
  await waitFor(() => expect(vi.mocked(queue.currentRevision)).toHaveBeenCalledOnce())
  await waitFor(() =>
    expect(result.current.items.map((item) => item.status)).toEqual(['paused', 'paused']),
  )
  expect(queue.upload).not.toHaveBeenCalled()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  unmount()

  // Also halt once update_required latches.
  const latchedGate = createWriteGate()
  latchedGate.observeHistory('70000000-0000-4000-8000-00000000000a')
  latchedGate.latch('update_required')
  const blockedDirty = vi.fn()
  const blockedQueue = ports({
    currentRevision: vi.fn(async () => 'rev-1'),
    onDirtyChange: blockedDirty,
  })
  const blockedView = renderHook(() => useUploadQueue(blockedQueue), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={latchedGate}>{children}</WriteGateContext.Provider>
    ),
  })
  act(() => blockedView.result.current.add([photo('third.png'), photo('fourth.png')], 'photos'))
  await waitFor(() =>
    expect(blockedView.result.current.items.map((item) => item.status)).toEqual([
      'paused',
      'paused',
    ]),
  )
  expect(blockedQueue.currentRevision).not.toHaveBeenCalled()
  expect(blockedDirty).toHaveBeenLastCalledWith(true)
  blockedView.unmount()
})

test('UploadTile exposes Resume and Discard on paused uploads and resumes after recovery', async () => {
  const user = userEvent.setup()
  const onDirtyChange = vi.fn()
  const revisionCalls = { count: 0 }
  const uploadCalls: string[] = []
  const queuePorts = ports({
    currentRevision: vi.fn(async () => {
      revisionCalls.count += 1
      if (revisionCalls.count === 1) {
        throw new UnqualifiedHistory(502)
      }
      return 'rev-recovered'
    }),
    upload: vi.fn(async (file, key, revision) => {
      uploadCalls.push(`${file.name}:${revision}:${key}`)
      return receipt(file.name)
    }),
    onDirtyChange,
  })
  render(<Harness {...queuePorts} disabled={false} />)
  const input = screen.getByLabelText('Choose photos')
  fireEvent.change(input, { target: { files: [photo('a.png'), photo('b.png')] } })

  expect(await screen.findByRole('button', { name: 'Resume a.png' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Discard b.png' })).toBeEnabled()
  expect(uploadCalls).toEqual([])
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)

  // Discard second file; Resume first file after recovery.
  await user.click(screen.getByRole('button', { name: 'Discard b.png' }))
  expect(screen.queryByRole('button', { name: 'Resume b.png' })).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Resume a.png' }))
  await waitFor(() => expect(uploadCalls).toHaveLength(1))
  expect(uploadCalls[0]).toMatch(/^a\.png:rev-recovered:/)
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('a response-less transport failure on revision read before a boundary pauses files instead of settling not_added', async () => {
  const user = userEvent.setup()
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const onDirtyChange = vi.fn()
  let failRead = true
  const queuePorts = ports({
    currentRevision: vi.fn(async () => {
      if (failRead) {
        throw new TypeError('Failed to fetch')
      }
      return 'rev-recovered'
    }),
    onDirtyChange,
  })
  render(
    <WriteGateContext.Provider value={gate}>
      <Harness {...queuePorts} disabled={false} />
    </WriteGateContext.Provider>,
  )

  await user.upload(screen.getByLabelText('Choose photos'), [
    photo('first.png'),
    photo('second.png'),
  ])
  expect(await screen.findByRole('button', { name: 'Resume first.png' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Discard second.png' })).toBeEnabled()
  expect(screen.queryByText(/Not added/i)).toBeNull()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)

  // Recovering on the same history lets Resume upload the kept files.
  failRead = false
  await user.click(screen.getByRole('button', { name: 'Resume first.png' }))
  await waitFor(() => expect(queuePorts.upload).toHaveBeenCalledOnce())
})

test('seeded random sequence interrupts live checkpoints across phases, remounts on adopt, and syncs dirty state', async () => {
  const seed = 20261209
  let rng = seed >>> 0

  const nextInt = (max: number) => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    return (rng >>> 16) % max
  }

  let dirty = false
  const gate = createWriteGate()
  const histories = ['70000000-0000-4000-8000-00000000000a', '70000000-0000-4000-8000-00000000000b']
  let seq = 0
  type Checkpoint = {
    phase: 'rev' | 'upload' | 'finish'
    fileName?: string
    retired?: boolean
    deferred: ReturnType<typeof deferred<unknown>>
  }
  const pending: Checkpoint[] = []
  const retired: Checkpoint[] = []
  const settledPhases = new Set<string>()
  let activeEpoch = 0

  const queuePorts = ports({
    currentRevision: vi.fn(() => {
      const d = deferred<string>()
      pending.push({ phase: 'rev', deferred: d as ReturnType<typeof deferred<unknown>> })
      return d.promise
    }),
    upload: vi.fn((file) => {
      const d = deferred<MediaReceiptDto>()
      pending.push({
        phase: 'upload',
        fileName: file.name,
        deferred: d as ReturnType<typeof deferred<unknown>>,
      })
      return d.promise
    }),
    finish: vi.fn(() => {
      const d = deferred<boolean>()
      pending.push({ phase: 'finish', deferred: d as ReturnType<typeof deferred<unknown>> })
      return d.promise
    }),
    onDirtyChange: (next) => {
      dirty = next
    },
  })

  const mountQueue = () =>
    renderHook(() => useUploadQueue(queuePorts), {
      wrapper: ({ children }) => (
        <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
      ),
    })

  let view = mountQueue()
  const unsaved = new Set(['waiting', 'uploading', 'preparing', 'paused', 'unconfirmed', 'unread'])
  const log: string[] = []
  const steps = runs('frontend/media-upload')
  let reached = 0
  try {
    for (let step = 0; step < steps; step += 1) {
      reached = step + 1
      if (pending.length > 0 && nextInt(100) < 55) {
        const nextPending = pending.shift()!
        const roll = nextInt(100)
        log.push(`settle:${nextPending.phase}:${roll}`)
        await act(async () => {
          if (roll < 60) {
            settledPhases.add(nextPending.phase)
            if (nextPending.phase === 'rev') {
              nextPending.deferred.resolve(`rev-${++seq}`)
            } else if (nextPending.phase === 'upload') {
              nextPending.deferred.resolve(receipt(nextPending.fileName ?? 'file.png'))
            } else {
              nextPending.deferred.resolve(true)
            }
          } else if (roll < 75) {
            if (nextPending.phase === 'finish') {
              settledPhases.add('finish')
              nextPending.deferred.resolve(false)
            } else {
              nextPending.deferred.reject(new UnqualifiedHistory(502))
            }
          } else if (roll < 90) {
            nextPending.deferred.reject(
              nextPending.phase === 'rev' ? new TypeError('Failed to fetch') : new Error('timeout'),
            )
          } else {
            gate.observeHistory(histories[nextInt(2)]!)
            nextPending.deferred.reject(
              new HistoryChanged(nextPending.phase === 'rev' ? null : 200),
            )
          }
          await Promise.resolve()
        })
      } else {
        const roll = nextInt(100)
        if (roll < 25) {
          log.push('add')
          act(() => {
            view.result.current.add([photo(`f${step}a.png`), photo(`f${step}b.png`)], 'photos')
          })
        } else if (roll < 55) {
          const paused = view.result.current.items.find((item) => item.status === 'paused')
          const unconfirmed = view.result.current.items.find(
            (item) => item.status === 'unconfirmed',
          )
          const unread = view.result.current.items.find((item) => item.status === 'unread')
          if (paused && !gate.boundary()) {
            log.push('resume')
            act(() => view.result.current.resume(paused.id))
          } else if (unconfirmed && !gate.boundary()) {
            log.push('retry')
            act(() => view.result.current.retry(unconfirmed.id))
          } else if (unread && !gate.boundary()) {
            log.push('readAgain')
            act(() => view.result.current.readAgain(unread.id))
          } else if (retired.length > 0) {
            const stale = retired.shift()!
            log.push(`settle:retired:${stale.phase}`)
            await act(async () => {
              stale.deferred.reject(new HistoryChanged(stale.phase === 'rev' ? null : 200))
              await Promise.resolve()
            })
          }
        } else if (roll < 70) {
          log.push('boundary')
          gate.observeHistory(histories[nextInt(2)]!)
        } else if (
          roll < 85 &&
          (gate.boundary() || activeEpoch > 0 || view.result.current.items.length > 0)
        ) {
          log.push('adopt-remount')
          activeEpoch += 1
          while (pending.length > 0) {
            retired.push({ ...pending.shift()!, retired: true })
          }
          view.unmount()
          dirty = false
          gate.adoptHistory(histories[nextInt(2)]!)
          view = mountQueue()
        } else {
          const dismissible = view.result.current.items.find((item) =>
            ['paused', 'not_added', 'ungrouped'].includes(item.status),
          )
          if (dismissible) {
            log.push('dismiss')
            act(() => view.result.current.dismiss(dismissible.id))
          }
        }
      }
      await act(async () => {
        await Promise.resolve()
      })
      const items = view.result.current.items
      expect(
        items.some((item) => item.status === 'not_added'),
        `Sequence ${log.join(',')} marked valid file not_added`,
      ).toBe(false)
      if (pending.length === 0) {
        expect(
          items.some((item) => item.status === 'waiting'),
          `Sequence ${log.join(',')} left waiting item with no active request`,
        ).toBe(false)
      }
      expect(dirty, `Sequence ${log.join(',')} dirty mismatch`).toBe(
        items.some((item) => unsaved.has(item.status)),
      )
    }
    // The quick profile runs too few steps to settle every phase.
    if (fullCorpus()) {
      expect(settledPhases).toEqual(new Set(['rev', 'upload', 'finish']))
    }
  } finally {
    executedTuples('frontend/media-upload', 'default').add(seed, reached).report()
    view.unmount()
  }
})

test('a queued retry of an unconfirmed upload returns to unconfirmed when a boundary halts the active file', async () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const secondUpload = deferred<MediaReceiptDto>()
  const queuePorts = ports({
    upload: vi.fn(async (file: File) =>
      file.name === 'a.png' ? Promise.reject(new TypeError('network_lost')) : secondUpload.promise,
    ),
  })

  const { result, unmount } = renderHook(() => useUploadQueue(queuePorts), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })
  try {
    act(() => {
      result.current.add([photo('a.png'), photo('b.png')], 'photos')
    })

    await waitFor(() => {
      const a = result.current.items.find((item) => item.name === 'a.png')
      const b = result.current.items.find((item) => item.name === 'b.png')
      expect(a?.status).toBe('unconfirmed')
      expect(b?.status).toBe('uploading')
    })

    act(() => {
      const a = result.current.items.find((item) => item.name === 'a.png')!
      result.current.retry(a.id)
      result.current.add([photo('c.png')], 'photos')
    })
    expect(result.current.items.find((item) => item.name === 'a.png')?.status).toBe('waiting')
    expect(result.current.items.find((item) => item.name === 'c.png')?.status).toBe('waiting')

    act(() => {
      gate.observeHistory('80000000-0000-4000-8000-00000000000b')
    })
    await act(async () => {
      secondUpload.reject(new HistoryChanged(200))
    })

    expect(result.current.items.find((item) => item.name === 'a.png')?.status).toBe('unconfirmed')
    expect(result.current.items.find((item) => item.name === 'b.png')?.status).toBe('unconfirmed')
    expect(result.current.items.find((item) => item.name === 'c.png')?.status).toBe('paused')
  } finally {
    unmount()
  }
})

test('a queued readAgain returns to unread when a boundary halts the active file', async () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const secondUpload = deferred<MediaReceiptDto>()
  const queuePorts = ports({
    upload: vi.fn(async (file: File) =>
      file.name === 'a.png' ? receipt('a.png') : secondUpload.promise,
    ),
    finish: vi.fn(async () => Promise.reject(new Error('read_failed'))),
  })

  const { result, unmount } = renderHook(() => useUploadQueue(queuePorts), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })
  try {
    act(() => {
      result.current.add([photo('a.png'), photo('b.png')], 'photos')
    })

    await waitFor(() => {
      const a = result.current.items.find((item) => item.name === 'a.png')
      const b = result.current.items.find((item) => item.name === 'b.png')
      expect(a?.status).toBe('unread')
      expect(b?.status).toBe('uploading')
    })

    act(() => {
      const a = result.current.items.find((item) => item.name === 'a.png')!
      result.current.readAgain(a.id)
    })
    expect(result.current.items.find((item) => item.name === 'a.png')?.status).toBe('waiting')

    act(() => {
      gate.observeHistory('80000000-0000-4000-8000-00000000000b')
    })
    await act(async () => {
      secondUpload.reject(new HistoryChanged(200))
    })

    expect(result.current.items.find((item) => item.name === 'a.png')?.status).toBe('unread')
    expect(result.current.items.find((item) => item.name === 'b.png')?.status).toBe('unconfirmed')
  } finally {
    unmount()
  }
})

test.each([
  ['the upload is refused for access', 1],
  ['access is lost and returns while the revision is read', 0],
])('a file waits for the operator when %s', async (_name, uploads) => {
  const gate = createWriteGate()
  const upload = vi.fn(async (file: File) => receipt(file.name))
  const currentRevision = vi.fn(async () => '1')
  if (uploads) {
    upload.mockRejectedValueOnce(new IntakeRequestError(401, 'sign_in_required'))
  } else {
    currentRevision.mockImplementationOnce(async () => {
      gate.setAccess(false)
      gate.setAccess(true)
      return '1'
    })
  }
  const queuePorts = ports({ upload, currentRevision })
  const { result } = renderHook(() => useUploadQueue(queuePorts), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })
  act(() => result.current.add([photo('a.png')], 'photos'))
  await waitFor(() => expect(result.current.items[0]?.status).toBe('paused'))
  expect(upload).toHaveBeenCalledTimes(uploads)
})

test('the rest of a run waits for the operator when access is lost during a file’s last read', async () => {
  const gate = createWriteGate()
  const upload = vi.fn(async (file: File) => receipt(file.name))
  const finish = vi.fn<UploadQueuePorts['finish']>(async () => true)
  finish.mockImplementationOnce(async (_receipt, _group, accessHeld) => {
    expect(accessHeld()).toBe(true)
    gate.setAccess(false)
    gate.setAccess(true)
    expect(accessHeld()).toBe(false)
    return true
  })
  const queuePorts = ports({ upload, finish })
  const { result } = renderHook(() => useUploadQueue(queuePorts), {
    wrapper: ({ children }) => (
      <WriteGateContext.Provider value={gate}>{children}</WriteGateContext.Provider>
    ),
  })
  act(() => result.current.add([photo('a.png'), photo('b.png')], 'photos'))
  await waitFor(() => expect(result.current.items.map((item) => item.status)).toEqual(['paused']))
  expect(upload).toHaveBeenCalledOnce()

  act(() => result.current.resume(result.current.items[0].id))
  await waitFor(() => expect(result.current.items).toHaveLength(0))
  expect(upload).toHaveBeenCalledTimes(2)
})
