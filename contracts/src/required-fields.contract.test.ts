import { assert, test } from 'vitest'
import type { TObject } from '@sinclair/typebox'
import { AgentProviderCatalog } from './agent-model-catalog.ts'
import { AgentSessionList } from './agents.ts'
import { BatchAttention } from './attention.ts'
import { InboxWorkflow } from './capture.ts'
import { ConnectionStatus, HeaderWork } from './header.ts'
import { ManualRun } from './manual.ts'
import { MediaRemovedEvidence } from './media.ts'
import { ProcessingJob } from './processing.ts'
import { SessionFailureSummary } from './session-failures.ts'
import {
  BatchActivity,
  SessionGroupLot,
  SessionHistory,
  SessionHistoryAttempt,
  SessionHistoryDetails,
} from './sessions.ts'

/** The history details of one kind. */
function details(kind: string) {
  const found = SessionHistoryDetails.anyOf.find((item) => item.properties.kind.const === kind)
  assert.exists(found, kind)
  return found as TObject
}

// The server sends each of these in every read, so a read without one is refused, not guessed at.
const ALWAYS_SENT: readonly (readonly [string, () => TObject, readonly string[]])[] = [
  ['a provider’s catalogue', () => AgentProviderCatalog, ['read_underway']],
  ['a listed session', () => AgentSessionList.properties.sessions.items, ['continuation']],
  ['the session list', () => AgentSessionList, ['paused_batch_ids']],
  ['an inbox row’s workflow', () => InboxWorkflow, ['possible_duplicates']],
  ['attention’s counts of rounds', () => BatchAttention.properties.changes, ['to_queue']],
  ['the header’s work', () => HeaderWork, ['batch_steps']],
  ['a header batch', () => HeaderWork.properties.batch_steps.items, ['match_work']],
  ['a deleted file', () => MediaRemovedEvidence, ['removed_versions']],
  ['a run', () => ManualRun, ['approved_at', 'capability']],
  ['a run’s line', () => ManualRun.properties.operations.items, ['part_label', 'location_label']],
  ['a Processing job', () => ProcessingJob, ['can_cancel']],
  ['a failure’s summary', () => SessionFailureSummary, ['failed_at']],
  ['the connection’s target', () => ConnectionStatus.properties.target, ['kind']],
  ['a history page', () => SessionHistory, ['stream_cursor']],
  ['recent activity', () => BatchActivity, ['stream_cursor']],
  ['a history attempt', () => SessionHistoryAttempt, ['continuation']],
  ['a group’s lot', () => SessionGroupLot, ['continuation']],
  ['a proposal entry', () => details('proposal'), ['cited_observations']],
  ['a revision entry', () => details('revision'), ['revision_source', 'change_kinds']],
]

test.each(ALWAYS_SENT)('%s carries what the server always sends', (_name, schema, fields) => {
  assert.includeMembers(schema().required ?? [], [...fields])
})
