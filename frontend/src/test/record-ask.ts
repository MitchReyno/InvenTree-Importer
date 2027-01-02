import type { RecordAsk } from '#/processing/agent-requests'

/** An Ask about a record whose step has a session reading messages, and whose send is accepted. */
export function recordAsk(more: Partial<RecordAsk> = {}): RecordAsk {
  return {
    recipient: { jobId: 'research-job', attemptId: 'research-attempt' },
    source: { recordKey: 'part:1', captureRevision: '8' },
    readyNow: () => true,
    send: async () => undefined,
    ...more,
  }
}
