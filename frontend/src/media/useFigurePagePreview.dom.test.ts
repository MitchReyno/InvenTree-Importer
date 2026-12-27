import type { QueryClient } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaSnapshotDto, QuestionFigureDto } from '@invimport/contracts'
import type { ApiClients } from '#/context'
import { createServerQueryClient } from '#/queries/client'
import { deferred } from '#/test/deferred'
import { mediaId, photoEvidence } from '#/test/media-evidence'
import { serverState } from '#/test/server-state'
import { previewImage } from './images'
import { useFigurePagePreview } from './useFigurePagePreview'

const BATCH = mediaId(1)
const evidence = photoEvidence(2, 'a.jpg')
const [version] = evidence.versions
const SNAPSHOT: MediaSnapshotDto = {
  batch_id: BATCH,
  revision: '1',
  evidence: [evidence],
  attachments: [],
  groups: [],
  derivations: [],
}

describe('useFigurePagePreview', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => cache.clear())

  const preview = (snapshot?: () => Promise<MediaSnapshotDto>, page = 1) => {
    // The hook reads nothing else of the media client.
    const clients = (snapshot ? { media: { snapshot } } : {}) as ApiClients
    const source = {
      evidence_id: evidence.id,
      version_id: version.id,
      page,
    } as QuestionFigureDto['source']

    return renderHook(() => useFigurePagePreview(BATCH, source), {
      wrapper: serverState(cache, { clients }),
    }).result
  }

  it('finds the page the picture was cut from once the media is read', async () => {
    const read = deferred<MediaSnapshotDto>()
    const result = preview(() => read.promise)

    expect(result.current).toEqual({ state: 'loading' })
    read.resolve(SNAPSHOT)
    await waitFor(() =>
      expect(result.current).toEqual({
        state: 'ready',
        image: previewImage(BATCH, version.pages[0], 'viewer'),
      }),
    )
  })

  it('has none when the page is gone, or there is no media here', async () => {
    expect(preview().current).toEqual({ state: 'unavailable' })
    const read = vi.fn(async () => SNAPSHOT)
    const gone = preview(read, 2)
    await waitFor(() => expect(gone.current).toEqual({ state: 'unavailable' }))
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('has none when the read failed', async () => {
    const failed = preview(() => Promise.reject(new Error('offline')))
    await waitFor(() => expect(failed.current).toEqual({ state: 'unavailable' }))
  })
})
