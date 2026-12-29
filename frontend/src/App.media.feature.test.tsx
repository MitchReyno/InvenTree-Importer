import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
  HISTORY_HEADER,
  type CaptureSnapshotDto,
  type MediaSnapshotDto,
} from '@invimport/contracts'
import App from './App'
import { fixtureHistory, render } from './test/render'

const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: '30000000-0000-4000-8000-000000000003',
  target_context_id: '40000000-0000-4000-8000-000000000004',
  title: 'Explicit media startup',
  revision: '1',
  updated_at: '2026-11-02T00:00:00Z',
  archived: false,
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '0' },
}
const media: MediaSnapshotDto = {
  batch_id: batch.id,
  revision: '1',
  evidence: [],
  attachments: [],
  groups: [],
  derivations: [],
}

function json(value: unknown) {
  return new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json', [HISTORY_HEADER]: fixtureHistory },
  })
}

function mediaServer(
  enabled: boolean | undefined,
  mediaReads: () => void,
  snapshot: MediaSnapshotDto = media,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/bootstrap')) {
      return json({
        mode: 'development-key',
        banner: 'Single-operator development mode — not a verified human session',
        status: 'configured',
        actor_id: batch.actor_id,
        target_id: '60000000-0000-4000-8000-000000000006',
        target_context_id: batch.target_context_id,
        mutation_enabled: false,
        media_enabled: enabled,
        permission_gate: 'not_checked',
        csrf_token: 'a'.repeat(64),
        history_id: fixtureHistory,
      })
    }
    if (path.endsWith('/activity')) {
      return json({ runs: [], truncated: false })
    }
    if (path.endsWith('/media')) {
      mediaReads()
      return json(snapshot)
    }
    return json(batch)
  })
}

// The file's first App mount compiles contract validators and injects component styles; paying
// that here keeps it out of the first test's time.
beforeAll(async () => {
  location.hash = batch.id
  const transport = mediaServer(true, () => {})
  try {
    render(<App />)
    await screen.findByLabelText('Choose photos', undefined, { timeout: 15_000 })
  } finally {
    cleanup()
    transport.mockRestore()
    sessionStorage.clear()
    history.replaceState(null, '', location.pathname)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  history.replaceState(null, '', location.pathname)
})

test.each([true, false, undefined])(
  'media requests require an explicit enabled bootstrap flag: %s',
  async (enabled) => {
    location.hash = batch.id
    const mediaReads = vi.fn()
    mediaServer(enabled, mediaReads)
    render(<App />)
    await screen.findByRole('heading', { name: batch.title }, { timeout: 5000 })
    if (enabled) {
      await waitFor(() => expect(screen.getByLabelText('Choose photos')).toBeEnabled(), {
        timeout: 3000,
      })
      // The header reads Capture's media cache for the Map's count, sending no request of its own.
      expect(mediaReads).toHaveBeenCalledTimes(1)
      // Capture carries no count.
      expect(screen.getByRole('link', { name: 'Capture' })).toBeInTheDocument()
    } else {
      expect(screen.queryByLabelText('Choose photos')).not.toBeInTheDocument()
      expect(mediaReads).not.toHaveBeenCalled()
    }
  },
)

test('an address naming a photo’s version opens the photo in Capture at that version', async () => {
  const photo = '70000000-0000-4000-8000-000000000007'

  const versionOf = (id: string, kind: 'original' | 'derived') => ({
    id,
    evidence_id: photo,
    kind,
    digest: 'a'.repeat(64),
    byte_size: '100',
    media_type: 'image/jpeg' as const,
    state: 'ready' as const,
    decoder_build: null,
    recipe: null,
    pages: [],
  })

  const crop = versionOf('90000000-0000-4000-8000-000000000009', 'derived')
  const original = versionOf('80000000-0000-4000-8000-000000000008', 'original')
  mediaServer(true, () => {}, {
    ...media,
    evidence: [
      {
        id: photo,
        label: 'packet.jpg',
        group_id: null,
        linked_subject_ids: [],
        versions: [original, crop],
      },
    ],
  })
  location.hash = `${batch.id}/capture/${photo}/${crop.id}`
  render(<App />)

  expect(
    await screen.findByText('Linked version: packet.jpg · crop 1', undefined, { timeout: 5000 }),
  ).toBeInTheDocument()
})
