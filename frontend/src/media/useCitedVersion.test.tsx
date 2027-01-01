import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import type { MediaClient } from './types'
import { useCitedVersion } from './useCitedVersion'

const version = (id: string, kind: 'original' | 'derived') => ({
  id,
  kind,
  media_type: 'image/jpeg',
})

const snapshot = {
  batch_id: 'b',
  revision: '4',
  evidence: [
    { id: 'e1', label: 'lid.jpg', versions: [version('v1', 'original'), version('v2', 'derived')] },
  ],
  removed: [
    { id: 'e2', label: 'lid.jpg', position: 0, removed_versions: [version('v3', 'original')] },
    { id: 'e3', label: 'old.jpg', position: 2, removed_versions: [version('v5', 'original')] },
  ],
} as unknown as MediaSnapshotDto

function Named({ versionId }: { versionId: string }) {
  const cited = useCitedVersion('b', versionId)

  return <p>{cited ? `${cited.name}${cited.deleted ? ', deleted' : ''}` : 'unnamed'}</p>
}

const reading = (read: () => Promise<MediaSnapshotDto>) => ({
  media: { snapshot: vi.fn(read) } as unknown as MediaClient,
})

describe('useCitedVersion', () => {
  it('names a photo’s original and its crop apart', async () => {
    const clients = reading(async () => snapshot)
    render(
      <>
        <Named versionId="v1" />
        <Named versionId="v2" />
      </>,
      { clients },
    )

    expect(await screen.findByText('lid.jpg (2) · original')).toBeInTheDocument()
    expect(screen.getByText('lid.jpg (2) · crop 1')).toBeInTheDocument()
  })

  it('names a deleted file’s version, and says it is deleted', async () => {
    render(<Named versionId="v3" />, { clients: reading(async () => snapshot) })

    expect(await screen.findByText('lid.jpg (1) · original, deleted')).toBeInTheDocument()
  })

  it('gives no name for a version the batch never had, a failed read or no media', async () => {
    const failed = vi.fn(async () => {
      throw new Error('offline')
    })
    const view = render(<Named versionId="v9" />, { clients: reading(async () => snapshot) })
    expect(await screen.findByText('unnamed')).toBeInTheDocument()
    view.unmount()

    const offline = render(<Named versionId="v1" />, { clients: reading(failed) })
    await vi.waitFor(() => expect(failed).toHaveBeenCalled())
    expect(screen.getByText('unnamed')).toBeInTheDocument()
    offline.unmount()

    render(<Named versionId="v1" />)
    expect(screen.getByText('unnamed')).toBeInTheDocument()
  })
})
