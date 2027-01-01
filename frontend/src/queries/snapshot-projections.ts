import type {
  BatchRecordsDto,
  CaptureSnapshotDto,
  ManualWorkspaceDto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'

/**
 * Stands in for a session message ID, which belongs to a session. A projection keeps
 * the contract's shape, and nothing shown from a snapshot can send a command, so the page never
 * needs the real one.
 */
export const WITHHELD_ID = '00000000-0000-4000-8000-000000000000'

type ProcessingJob = ProcessingSnapshotDto['jobs'][number]

/**
 * Stand-ins for a snapshot's attempt IDs, one per real attempt, so jobs that share a session still
 * share one and jobs that don't, don't.
 */
function attemptStandIns() {
  const standIns = new Map<string, string>()
  return (attemptId: string) => {
    const known = standIns.get(attemptId)
    if (known) {
      return known
    }
    const standIn = `00000000-0000-4000-8000-${String(standIns.size + 1).padStart(12, '0')}`
    standIns.set(attemptId, standIn)
    return standIn
  }
}

/** A job as Processing shows it, without its attempt and message identifiers. */
function displayJob(job: ProcessingJob, standIn: (attemptId: string) => string): ProcessingJob {
  return {
    ...job,
    // A lot waiting for a session has no attempt, and keeps none.
    // TODO(#462): rows link with this stand-in, which the history read doesn't know.
    ...(job.attempt_id === undefined ? {} : { attempt_id: standIn(job.attempt_id) }),
    // A proposal that relied on a session inbox message is left out of the display, so its
    // message ID is never stored and the rest of the snapshot stays valid.
    proposals: job.proposals
      .filter((proposal) => !reliesOnInboxItem(proposal.value))
      .map((proposal) => ({ ...proposal, message_id: WITHHELD_ID })),
    questions: job.questions.map((question) => ({
      ...question,
      attempt_id: standIn(question.attempt_id),
    })),
  }
}

/** Whether a proposal names a session inbox message anywhere among its sources. */
function reliesOnInboxItem(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => isInboxItem(item) || reliesOnInboxItem(item))
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(reliesOnInboxItem)
  }
  return false
}

function isInboxItem(value: unknown) {
  return typeof value === 'object' && value !== null && 'inbox_item_id' in value
}

/** The read each snapshot kind stores. */
export interface SnapshotData {
  processing: ProcessingSnapshotDto
  'review-workspace': ManualWorkspaceDto
  batch: CaptureSnapshotDto
  records: BatchRecordsDto
}

export type SnapshotKind = keyof SnapshotData

interface SnapshotProjection<K extends SnapshotKind> {
  /** The contract the stored projection is validated against. */
  schema: 'ProcessingSnapshot' | 'ManualWorkspace' | 'CaptureSnapshot' | 'BatchRecords'
  project: (read: SnapshotData[K]) => SnapshotData[K]
}

/**
 * The reads a reload may show at once, each through a projection of what its page renders. Each
 * projection is still a valid instance of its contract, so the contracts' validators check it on
 * write and on read. Nothing else is ever stored: not bootstrap or its CSRF token, credentials,
 * sign-in payloads, the Agents list, session identifiers, media, drafts or commands.
 */
export const SNAPSHOT_KINDS: { [K in SnapshotKind]: SnapshotProjection<K> } = {
  processing: {
    schema: 'ProcessingSnapshot',
    project: (read: ProcessingSnapshotDto): ProcessingSnapshotDto => {
      const standIn = attemptStandIns()
      return {
        runner_status: read.runner_status,
        batch_id: read.batch_id,
        capture_revision: read.capture_revision,
        archived: read.archived,
        jobs: read.jobs.map((job) => displayJob(job, standIn)),
        cursor: read.cursor,
        ...(read.paused ? { paused: read.paused } : {}),
      }
    },
  },
  // Review's own page: its lots' review state. Changes' preparations and runs stay out.
  'review-workspace': {
    schema: 'ManualWorkspace',
    project: (read: ManualWorkspaceDto): ManualWorkspaceDto => ({
      batch_id: read.batch_id,
      revision: read.revision,
      supported: read.supported,
      capability: read.capability,
      lots: read.lots,
      runs: [],
      preparations: [],
      preparations_truncated: false,
      cursor: read.cursor,
    }),
  },
  // The batch header and the lots and Parts the tabs name. Capture's settings, reference drafts,
  // context and the lots' agent session identifiers stay out.
  batch: {
    schema: 'CaptureSnapshot',
    project: (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
      id: read.id,
      source_id: read.source_id,
      title: read.title,
      revision: read.revision,
      archived: read.archived,
      updated_at: read.updated_at,
      actor_id: read.actor_id,
      target_context_id: read.target_context_id,
      defaults: read.defaults,
      parts: read.parts,
      context: [],
      settings_intent: null,
      setting_notes: [],
      reference_drafts: [],
      catalogue_drafts: [],
      creation_notices: [],
      stock: { defaults: {}, lots: [] },
      group_locations: read.group_locations,
      lots: read.lots.map((lot) => ({ ...lot, agent_session_id: null })),
      evidence_observations: read.evidence_observations.map((observation) => ({
        ...observation,
        agent_session_id: null,
      })),
      notes: read.notes,
      observations: read.observations,
      cursor: read.cursor,
    }),
  },
  records: {
    schema: 'BatchRecords',
    project: (read: BatchRecordsDto): BatchRecordsDto => ({
      batch_id: read.batch_id,
      revision: read.revision,
      counts: read.counts,
      records: read.records,
    }),
  },
}
