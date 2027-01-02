import { LIVE_PROTOCOL } from '@invimport/contracts'
import type { QueryClient } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { liveProgress } from '#/processing/live-progress'

/** Shows a status line as the live channel does once its window has arrived. */
export function pushLine(cache: QueryClient, attemptId: string, seq: string, text: string) {
  act(() =>
    liveProgress(cache).publish([
      {
        type: 'progress',
        protocol: LIVE_PROTOCOL,
        batch_id: 'batch',
        stream_id: 'stream',
        sequence: '2',
        session_id: attemptId,
        status: { seq, text, at: '2026-11-06T01:04:00.000Z' },
        min_sort: null,
        entries: [],
      },
    ]),
  )
}
