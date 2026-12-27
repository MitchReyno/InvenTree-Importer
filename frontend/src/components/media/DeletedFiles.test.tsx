import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MediaRemovedEvidenceDto } from '@invimport/contracts'
import { mediaId } from '#/test/media-evidence'
import { render } from '#/test/render'
import { DeletedFiles } from './DeletedFiles'

// The list reads only these of a deleted file.
const removed = [
  { id: mediaId(2), label: 'reel.jpg', preview_id: mediaId(3) },
  { id: mediaId(4), label: 'notes.pdf', preview_id: null },
] as MediaRemovedEvidenceDto[]

function show(restoreReason: string | null = null, restoreDisabled = false) {
  const onRestore = vi.fn()
  const { container } = render(
    <DeletedFiles
      batchId={mediaId(1)}
      removed={removed}
      names={new Map([[mediaId(2), 'reel.jpg (2)']])}
      restoreReason={restoreReason}
      restoreDisabled={restoreDisabled}
      onRestore={onRestore}
    />,
  )
  container.querySelector('details')!.open = true

  return { container, onRestore }
}

test('each file is named as its tile was, and restored on its own', async () => {
  const { container, onRestore } = show()
  expect(screen.getByText('Deleted files · 2')).toBeVisible()
  expect(screen.getByText('reel.jpg (2)')).toBeVisible()
  const images = container.querySelectorAll('img')
  expect(images).toHaveLength(1)
  expect(images[0]).toHaveAttribute('src', expect.stringContaining(mediaId(3)))

  await userEvent.click(screen.getByRole('button', { name: 'Restore notes.pdf' }))
  expect(onRestore.mock.calls).toEqual([[removed[1]]])
})

test('a wait gives its reason; a request being sent only disables', () => {
  show('Finish the upload first.', true)
  const [button] = screen.getAllByRole('button')
  expect(button).toBeDisabled()
  expect(button).toHaveAccessibleDescription('Finish the upload first.')
})

test('with nothing to wait for there is no reason', () => {
  show(null, true)
  const [button] = screen.getAllByRole('button')
  expect(button).toBeDisabled()
  expect(button).not.toHaveAttribute('aria-describedby')
})
