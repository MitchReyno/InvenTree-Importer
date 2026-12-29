import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import type {
  AgentSelectionDto,
  CaptureSnapshotDto,
  ProcessingInputV7Dto,
  SessionBriefDto,
} from '@invimport/contracts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { sha256 } from '#/db/authority.ts'
import { briefPages, sealBrief } from '#/processing/brief/brief-pages.service.ts'
import { sessionLeadInputManifest, stageInputManifest } from '#/processing/session-input.ts'
import { stagePacks } from '#/processing/stage-policy.service.ts'

/** Synthetic retained manual evidence. No inventory/provider connection is constructed. */
export function manualInputFixture(): CaptureSnapshotDto {
  const subjectId = randomUUID()
  return {
    ...EMPTY_CAPTURE,
    id: randomUUID(),
    source_id: randomUUID(),
    title: 'Two packets',
    revision: '12',
    archived: false,
    updated_at: '2026-11-01T00:00:00Z',
    actor_id: randomUUID(),
    target_context_id: randomUUID(),
    defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
    lots: [
      {
        ...OPERATOR_LOT,
        id: subjectId,
        label: 'Packet A',
        revision: '3',
        contribution_key: randomUUID(),
        part_subject_id: null,
        quantity: { mode: 'set', value: '17.000001' },
        location: { mode: 'inherit' },
      },
    ],
    parts: [],
    observations: [],
    notes: [
      {
        id: randomUUID(),
        subject_id: subjectId,
        text: 'Human counted 17.000001 units.',
        actor_id: randomUUID(),
        created_at: '2026-11-01T00:00:00Z',
        producer: 'human',
      },
    ],
    cursor: { stream_id: randomUUID(), sequence: '9' },
  }
}

/** Explicit empty owning descriptor for legacy/manual fixture currency tests. */
export function emptyProcessingMedia(snapshot: CaptureSnapshotDto, subjectId: string) {
  const bytes = Buffer.from(
    canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
      batchId: snapshot.id,
      subjectIds: [subjectId],
      evidence: [],
      attachments: [],
      versions: [],
    }),
  )
  return decodeMediaInputs(bytes, sha256(bytes))
}

/**
 * An Examine lead's input on a stage profile, the VM's by default, built in memory by the builders
 * `prepareSessionAttempt` uses (`src/processing/sessions/session-attempts.service.ts`): the lead's
 * manifest over batch-scoped media, its stage pack's digest and a brief with no entries.
 * `stageInputManifest` checks the result against `ProcessingInputV7`.
 */
export function stageLeadInputFixture(
  agent: AgentSelectionDto,
  profileId: 'shared-vm-agent/4' | 'native-agent/3' = 'shared-vm-agent/4',
  batchId?: string,
): ProcessingInputV7Dto {
  const fixture = manualInputFixture()
  const capture = { ...fixture, id: batchId ?? fixture.id }
  const media = canonicalMedia({
    version: 'media-inputs/3',
    context: { groups: [], evidenceNotes: [] },
    batchId: capture.id,
    subjectIds: [],
    evidence: [],
    attachments: [],
    versions: [],
  })
  const base = sessionLeadInputManifest(
    capture,
    { manifest: media, sha256: sha256(Buffer.from(media)).toString('hex') },
    {
      id: profileId,
      agent,
      settingsRevision: '1',
      web: { public_pages: false, prefer_datasheets: false },
    },
  )
  const brief: SessionBriefDto = {
    schema_version: 'bench-intake-brief/1',
    stage: 'examine',
    lot_id: null,
    revision: capture.revision,
    sections: [{ name: 'batch', count: 0 }],
    entries: [],
  }
  const pages = briefPages(brief)
  return stageInputManifest(
    base,
    stagePacks[profileId]!.examine,
    sealBrief(brief, pages, pages.length),
    undefined,
  )
}
