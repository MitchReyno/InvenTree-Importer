import { captureLot, captureNote, EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import type {
  BatchAttentionDto,
  CaptureEditDto,
  CaptureSnapshotDto,
  MediaVersionDto,
} from '@invimport/contracts'
import {
  attentionClient,
  captureClient,
  inboxClient,
  manualClient,
  mediaClient,
  operatorReviewClient,
  processingClient,
} from '@invimport/contracts/client'
import { imageSizes } from '@invimport/contracts/media'
import { GlobalStyle } from '#/components/GlobalStyle'
import { pageClient, pageData } from '#/test/page-client'
import { Masthead } from '#/components/masthead/Masthead'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { Batch } from '#/components/batches/Batch'
import { Batches } from '#/components/batches/Batches'
import { Main, PageContent } from '#/components/AppLayout'
import { useHashRoute } from '#/navigation/useHashRoute'
import { ApiClientsProvider } from '#/context'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { cancelVerified } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'

/**
 * `?reads=live-race` slows each Capture and Processing read to 600 ms and, 150 ms into the first
 * Capture read after an answer (the batch's reload), sends what a live update does: cancel every
 * read, then invalidate.
 *
 * `?reads=offline` makes those reads fail for `offline-ms` (12 s) after an answer, then work again;
 * with `offline-at` they fail from that many ms after the page loads instead, and a stand-in live
 * update reads them then.
 */
const params = new URLSearchParams(location.search)
const readMode = params.get('reads')
const OFFLINE_MS = Number(params.get('offline-ms') ?? '12000')
const RACE_READ_MS = 600
const RACE_HINT_MS = 150
let offlineUntil = 0
let raceNextCaptureRead = false
let sendLiveUpdate: (() => void) | null = null

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The fixture's network: slow or offline, as `?reads` asks. */
async function fixtureNetwork() {
  if (readMode === 'live-race') {
    await wait(RACE_READ_MS)
  }
  if (Date.now() < offlineUntil) {
    await wait(300)
    throw new Error('fixture_offline')
  }
}

const OFFLINE_AT_MS = params.get('offline-at')

/** What happens to reads once an answer is accepted. */
function afterAnswer() {
  if (readMode === 'offline') {
    offlineUntil = Date.now() + OFFLINE_MS
  }
  if (readMode === 'live-race') {
    raceNextCaptureRead = true
  }
}

/** Holds the query client, so a simulated live update reconciles as `LiveUpdates` does. */
function LiveUpdateStandIn() {
  const queryClient = useQueryClient()
  useEffect(() => {
    sendLiveUpdate = () => {
      void cancelVerified(queryClient, { queryKey: serverQueryKey(scope) }, { silent: true }).then(
        () => queryClient.invalidateQueries({ queryKey: serverQueryKey(scope) }),
      )
    }
    const goOffline =
      readMode === 'offline' && OFFLINE_AT_MS !== null
        ? setTimeout(() => {
            offlineUntil = Date.now() + OFFLINE_MS
            sendLiveUpdate?.()
          }, Number(OFFLINE_AT_MS))
        : undefined
    return () => {
      clearTimeout(goOffline)
      sendLiveUpdate = null
    }
  }, [queryClient])
  return null
}

const noSteps = {
  examine: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
  research: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
  images: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
}

/** Owned browser fixture: synthetic clients only, no API, provider or InvenTree traffic. */
const scope = {
  origin: location.origin,
  actorId: '30000000-0000-4000-8000-000000000003',
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: '40000000-0000-4000-8000-000000000004',
}

const batchId = '10000000-0000-4000-8000-000000000001'

const lotId = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const lotNames = [
  '10 kΩ resistor 0603 — packet A',
  '10 kΩ resistor 0603 — packet B',
  'ATmega328P microcontroller',
  '1N4148 diodes (loose)',
  'LM358 op-amp tube',
]

const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  title: 'Mouser 3381-22 + bench bag',
  revision: '7',
  archived: false,
  updated_at: '2026-11-06T09:00:00Z',
  defaults: { location: { mode: 'unset' } },
  parts: [],
  lots: lotNames.map((label, index) => ({
    ...OPERATOR_LOT,
    id: lotId(index + 1),
    label,
    revision: '1',
    contribution_key: `60000000-0000-4000-8000-0000000000${String(index + 1).padStart(2, '0')}`,
    part_subject_id: null,
    quantity: { mode: 'unknown' },
    location: { mode: 'inherit' },
    formed_at: new Date(Date.UTC(2026, 10, 8, 9, 4 + index * 3)).toISOString(),
  })),
  notes: [],
  observations: [],
  cursor: { stream_id: '70000000-0000-4000-8000-000000000007', sequence: '0' },
} as CaptureSnapshotDto

const groups = [
  { id: '80000000-0000-4000-8000-000000000001', label: 'Resistor packets' },
  { id: '80000000-0000-4000-8000-000000000002', label: 'Capacitors and ICs' },
  { id: '80000000-0000-4000-8000-000000000003', label: 'Paperwork' },
]

const files: { label: string; group: number | null; lots: number[]; pdf?: boolean }[] = [
  { label: 'Resistor packet A', group: 0, lots: [1] },
  { label: 'Resistor packet B', group: 0, lots: [2] },
  { label: 'Capacitor reel label', group: 1, lots: [] },
  { label: 'MCU close-up', group: 1, lots: [3] },
  { label: 'Regulator and USB-C', group: 1, lots: [3, 5] },
  { label: 'LM358 tube', group: 1, lots: [5] },
  { label: 'Packing slip 3381-22', group: 2, lots: [1, 2, 3], pdf: true },
  { label: 'Invoice page 2', group: 2, lots: [], pdf: true },
  { label: 'Bench bag spill', group: null, lots: [4] },
  { label: 'Bench bag close-up', group: null, lots: [4] },
  { label: 'IMG_2214.jpg', group: null, lots: [] },
]

function version(index: number, pdf: boolean): MediaVersionDto {
  const id = `c0000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`
  return {
    id,
    evidence_id: `a0000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`,
    kind: 'original',
    digest: 'a'.repeat(64),
    byte_size: '204800',
    media_type: pdf ? 'application/pdf' : 'image/jpeg',
    // The last file is still being prepared, to show that state.
    state: index === files.length ? 'queued' : 'ready',
    decoder_build: 'fixture/1',
    recipe: null,
    pages:
      index === files.length
        ? []
        : [
            {
              page: 1,
              width: 1200,
              height: 900,
              sizes: imageSizes(1200, 900),
              preview_id: `d0000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`,
            },
          ],
  } as MediaVersionDto
}

const media = pageData('MediaSnapshot', {
  batch_id: batchId,
  revision: '3',
  groups,
  evidence: files.map((file, index) => ({
    id: `a0000000-0000-4000-8000-0000000000${String(index + 1).padStart(2, '0')}`,
    label: file.label,
    group_id: file.group === null ? null : groups[file.group].id,
    linked_subject_ids: file.lots.map(lotId),
    ...(index === 3
      ? {
          note: {
            id: 'a1000000-0000-4000-8000-000000000004',
            version: '1',
            text: 'Taken under the magnifier. The last letter is hard to read.',
            actor_id: scope.actorId,
            created_at: '2026-11-06T09:00:00.000Z',
          },
        }
      : {}),
    versions: [version(index + 1, file.pdf ?? false)],
  })),
  attachments: [],
  derivations: [],
})

const attention: BatchAttentionDto = {
  batch_id: batchId,
  revision: '7',
  processing: { questions: 3, failed: 0, running: 0, lots: 0, paused: false, steps: noSteps },
  review: { to_check: 4, changed_after_review: 1, needs_answer: 1, to_decide: 2, records: 0 },
  changes: { ready: 1, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [
    {
      key: 'question:q1',
      group: 'question',
      tab: 'processing',
      title: 'Is the last letter of the MCU marking a P?',
      detail: 'Assuming ATmega328P',
      route: `${batchId}/processing/examine/q1`,
    },
    {
      key: 'question:q2',
      group: 'question',
      tab: 'processing',
      title: 'How many diodes are in the bag?',
      detail: 'Assuming about 200',
      route: `${batchId}/processing/examine/q2`,
    },
    {
      key: 'question:q3',
      group: 'question',
      tab: 'processing',
      title: 'Which supplier SKU is the LM358 tube?',
      detail: null,
      route: `${batchId}/processing/research/q3`,
    },
    {
      key: `changed:${lotId(2)}`,
      group: 'changed_lot',
      tab: 'review',
      title: lotNames[1],
      detail: 'Changed since it was reviewed',
      route: `${batchId}/review/lots/${lotId(2)}`,
    },
    {
      key: `decision:stock_item:${lotId(3)}`,
      group: 'decision',
      tab: 'review',
      title: 'Choose the Part for this lot.',
      detail: lotNames[2],
      route: `${batchId}/review/records/stock_item/${lotId(3)}`,
    },
  ],
  items_truncated: false,
}

const issue = (lot: number, code: string, severity: 'blocking' | 'warning', message: string) => ({
  code,
  severity,
  message,
  subject_id: lotId(lot),
  lot_id: lotId(lot),
  run_id: null,
  dependency_digest: severity === 'warning' ? 'a'.repeat(64) : null,
  disposition: null,
})

const operatorReview = {
  batch_id: batchId,
  revision: batch.revision,
  lots: lotNames.map((label, index) => ({
    lot_id: lotId(index + 1),
    label,
    part_subject_id: null,
    shared_lot_ids: [],
    review_state: index === 0 ? 'reviewed' : index === 1 ? 'changed_after_review' : 'unreviewed',
    approved: false,
    issues:
      index === 2
        ? [
            issue(3, 'part_choice_required', 'blocking', 'Choose the Part for this lot.'),
            issue(
              3,
              'quantity_required',
              'blocking',
              'Choose an exact positive quantity for this lot.',
            ),
          ]
        : index === 4
          ? [issue(5, 'no_supporting_evidence', 'warning', 'Only one photo supports this lot.')]
          : [],
    predecessor_lot_ids: [],
  })),
  retired_lots: [],
  instructions: [],
  cursor: batch.cursor,
}

const unsupported = async () => {
  throw new Error('fixture commands are disabled')
}

const manual = pageClient(manualClient, {
  workspace: async () => ({
    batch_id: batchId,
    revision: batch.revision,
    supported: true,
    capability: 'owned-fake-effects/5',
    lots: batch.lots.map((lot) => ({ lot_id: lot.id, reviewed: false, issues: [] })),
    runs: [],
    preparations: [],
    preparations_truncated: false,
    cursor: batch.cursor,
  }),
  activity: async () => ({ runs: [], truncated: false }),
  review: unsupported,
  prepare: unsupported,
  approve: unsupported,
  run: unsupported,
  start: unsupported,
  cancel: unsupported,
  recover: unsupported,
  attachRecordFiles: unsupported,
  stopRecordFiles: unsupported,
  recordByHand: unsupported,
})

/** As the server words it: issue messages hold 256 characters, so a long reason is shortened. */
function clipReason(reason: string) {
  const characters = Array.from(reason)
  return characters.length > 200 ? `${characters.slice(0, 199).join('')}…` : reason
}

const operator = pageClient(operatorReviewClient, {
  // Follows the batch, which `?agents` edits advance.
  read: async () => ({
    ...operatorReview,
    revision: batch.revision,
    lots: operatorReview.lots.map((lot) => {
      const excluded = batch.lots.find((item) => item.id === lot.lot_id)?.excluded
      // As on the server, an excluded lot's only issue is its exclusion.
      return excluded
        ? {
            ...lot,
            excluded,
            issues: [
              {
                code: 'lot_excluded',
                severity: 'blocking',
                message: `Excluded: ${clipReason(excluded.reason)}. Include it again to add it.`,
                subject_id: lot.lot_id,
                lot_id: lot.lot_id,
                run_id: null,
                dependency_digest: null,
                disposition: null,
              },
            ],
          }
        : lot
    }),
  }),
  dismiss: unsupported,
  bulkEdit: unsupported,
  restructure: unsupported,
  instruct: unsupported,
})

type Change = CaptureEditDto['change']

/** With `?agents`, region and reading edits apply, so a correction shows once saved. */
function applyEdit(change: Change) {
  if (!agents) {
    return batch
  }
  const observations = batch.evidence_observations
  const revision = String(Number(batch.revision) + 1)
  if (change.kind === 'observation') {
    const adjusted = 'observation_id' in change ? change.observation_id : undefined
    const before = observations.find((item) => item.id === adjusted)
    // What `applyOneObservationEdit` gives a new one in evidence-observations.service.ts.
    const created = {
      visible_count: null,
      status: 'active' as const,
      supersedes_observation_id: null,
      agent_session_id: null,
      suggested_lot_ids: [],
    }
    const next = {
      ...(before ?? created),
      revision,
      id:
        before?.id ??
        `e0000000-0000-4000-8000-0000000001${String(observations.length).padStart(2, '0')}`,
      evidence_version_id: change.evidence_version_id,
      page: change.page ?? 1,
      region: change.region,
      readings: change.readings ?? before?.readings ?? { markings: [] },
      // As on the server: an adjusted observation keeps its origin; a new one is the operator's.
      origin: before?.origin ?? ('operator' as const),
      operator_edited: true,
      lot_id: before?.lot_id ?? null,
    }
    batch.evidence_observations = before
      ? observations.map((item) => (item.id === before.id ? next : item))
      : [...observations, next]
    if (next.lot_id) {
      batch.lots = batch.lots.map((lot) =>
        lot.id === next.lot_id
          ? { ...lot, reexamine: true, operator_edited: lot.origin === 'agent' }
          : lot,
      )
    }
  } else if (change.kind === 'observation_move') {
    const moved = observations.find((item) => item.id === change.observation_id)
    const placed = observations.map((item) =>
      item.id === change.observation_id
        ? { ...item, lot_id: change.lot_id, operator_edited: true, revision }
        : item,
    )
    // `clearBrokenSameItems` in intake-server/src/capture/evidence-observations.repository.ts: a
    // mark ends once the two are in different lots. No photo is deleted here, so none goes along.
    const lotOf = new Map(placed.map((item) => [item.id, item.lot_id]))
    batch.evidence_observations = placed.map((item) => {
      const { same_item_as: head, ...unmarked } = item
      return head && lotOf.get(head) !== item.lot_id ? unmarked : item
    })

    // `moveByOperator`: both lots' membership follows the move, and an agent's count as edited.
    const changed = (lot: CaptureSnapshotDto['lots'][number]) => ({
      // `capture.service.ts` says it only of a lot an agent made.
      operator_edited: lot.origin === 'agent',
      observation_set_version: String(Number(lot.observation_set_version ?? 0) + 1),
    })

    batch.lots = batch.lots.map((lot) => {
      if (moved?.lot_id === change.lot_id) {
        return lot
      }
      const ids = lot.evidence_observation_ids.filter((id) => id !== change.observation_id)
      if (lot.id === change.lot_id) {
        return {
          ...lot,
          evidence_observation_ids: [...ids, change.observation_id],
          ...changed(lot),
        }
      }
      return lot.id === moved?.lot_id
        ? { ...lot, evidence_observation_ids: ids, ...changed(lot) }
        : lot
    })
  } else if (change.kind === 'observation_same_item') {
    // `markSameItem` in intake-server/src/capture/evidence-observations.service.ts: groups stay
    // flat, so the first of a group brings the group, and every mark names the other group's first.
    const target = observations.find((item) => item.id === change.same_as)
    const head = target && (target.same_item_as ?? target.id)
    const own = observations.find((item) => item.id === change.observation_id)
    const unchanged = head !== undefined && head === (own?.same_item_as ?? own?.id)
    batch.evidence_observations = observations.map((item) => {
      const marked =
        item.id === change.observation_id || (head && item.same_item_as === change.observation_id)
      if (unchanged || !(marked || item.id === target?.id)) {
        return item
      }
      const { same_item_as: _was, ...unmarked } = item
      return {
        ...(marked ? unmarked : item),
        ...(marked && head ? { same_item_as: head } : {}),
        operator_edited: true,
        revision,
      }
    })
    // The lot's count changed, so the lead looks at it again.
    batch.lots = batch.lots.map((lot) =>
      !unchanged && own?.lot_id === lot.id
        ? { ...lot, reexamine: true, operator_edited: lot.origin === 'agent' }
        : lot,
    )
  } else if (change.kind === 'lot_exclusion') {
    batch.lots = batch.lots.map((lot) => {
      if (lot.id !== change.lot_id) {
        return lot
      }
      const { excluded: _was, ...included } = lot
      return change.reason === null
        ? included
        : { ...lot, excluded: { reason: change.reason, at: new Date().toISOString() } }
    })
  } else if (change.kind === 'add_lot') {
    const index = batch.lots.length + 1
    const id = lotId(index)
    batch.lots = [
      ...batch.lots,
      captureLot({
        id,
        label: change.label,
        contribution_key: lotId(index + 10_000),
        part_subject_id: change.part_subject_id,
      }),
    ]
    batch.notes = [
      ...batch.notes,
      captureNote({
        id: lotId(index + 20_000),
        subject_id: id,
        text: change.note,
        actor_id: batch.actor_id,
      }),
    ]
  }
  batch.revision = revision
  return { ...batch }
}

const capture = pageClient(captureClient, {
  read: async () => {
    if (raceNextCaptureRead) {
      raceNextCaptureRead = false
      setTimeout(() => sendLiveUpdate?.(), RACE_HINT_MS)
    }
    await fixtureNetwork()
    return { ...batch }
  },
  edit: async (_id, request) => applyEdit(request.change),
  observe: unsupported,
  answerField: unsupported,
  list: async () => ({ batches: [], truncated: false }),
  create: async () => batch,
})

const inbox = pageClient(inboxClient, {
  list: async () => ({
    batches: [
      {
        id: batchId,
        title: batch.title,
        revision: batch.revision,
        archived: false,
        updated_at: ago(42),
        source_id: batch.source_id,
        workflow: {
          lots: 5,
          ready: 1,
          needs_review: 3,
          blocked: 1,
          approved: 0,
          open_questions: 3,
          active_jobs: 1,
          latest_round: null,
          thumbnail: null,
          steps: {
            examine: { jobs: 1, ready: 1, running: 0 },
            research: { jobs: 5, ready: 3, running: 2 },
            images: { jobs: 0, ready: 0, running: 0 },
          },
          evidence: { photos: 9, documents: 2, other: 0 },
          possible_duplicates: 1,
        },
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        title: 'Rockby order 55120',
        revision: '12',
        archived: false,
        updated_at: ago(10 * 24 * 60),
        source_id: batch.source_id,
        workflow: {
          lots: 6,
          ready: 0,
          needs_review: 0,
          blocked: 0,
          approved: 6,
          open_questions: 0,
          active_jobs: 0,
          thumbnail: null,
          evidence: { photos: 3, documents: 1, other: 0 },
          possible_duplicates: 0,
          latest_round: {
            run_id: '40000000-0000-4000-8000-000000000004',
            round_number: '1',
            state: 'settled_complete',
            confirmed_stock: 6,
          },
        },
      },
      {
        id: '10000000-0000-4000-8000-000000000003',
        title: 'Drawer cleanup — loose ICs',
        revision: '2',
        archived: false,
        updated_at: ago(3 * 24 * 60),
        source_id: batch.source_id,
        // Its saved records can't be read.
        workflow: null,
      },
    ],
    truncated: false,
  }),
})

const mediaFiles = pageClient(mediaClient, {
  snapshot: async () => media,
  removalImpact: async (_batchId, ids) => ({
    evidence_ids: [...ids],
    lot_ids: [],
    sole_evidence_lot_ids: [],
    cleared_image_lot_ids: [],
    selected_attachment_of: [],
  }),
  edit: async () => media,
  upload: async () => {
    throw new Error('fixture uploads are disabled')
  },
})

// `?agents` adds BI-006 agent data: observations, an Examine lead session and a Research session.
const agents = new URLSearchParams(location.search).has('agents')

const versionId = (index: number) =>
  `c0000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`

const region = (x: number) => ({
  kind: 'pixels',
  x,
  y: 120,
  width: 300,
  height: 220,
  source_width: 1200,
  source_height: 900,
})

if (agents) {
  Object.assign(batch, {
    evidence_observations: [
      ['e1', 3, 40, ['100nF X7R 50V'], null, 'label', 'high', null],
      ['e2', 3, 420, ['CL21B104KBCNNNC'], null, 'label', 'medium', null],
      ['e3', 9, 60, ['1N4148'], lotId(4), 'handwriting', 'low', 200],
      // The same bag again, from closer; "Same item as…" counts it once.
      ['e4', 10, 80, ['1N4148 bag, close'], lotId(4), 'handwriting', 'medium', 200],
    ].map(([id, version, x, markings, lot, sourceKind, confidence, count]) => ({
      id: `e0000000-0000-4000-8000-0000000000${String(id).slice(1).padStart(2, '0')}`,
      evidence_version_id: versionId(version as number),
      page: 1,
      region: region(x as number),
      readings: { markings, source_kind: sourceKind, confidence },
      visible_count: count as number | null,
      status: 'active',
      origin: 'agent',
      agent_session_id: '90000000-0000-4000-8000-000000000001',
      lot_id: lot,
      supersedes_observation_id: null,
      operator_edited: false,
      revision: '1',
      suggested_lot_ids: [],
    })),
    // The diode lot was formed from its photo's region.
    lots: batch.lots.map((lot) =>
      lot.id === lotId(4)
        ? {
            ...lot,
            origin: 'agent',
            evidence_observation_ids: [
              'e0000000-0000-4000-8000-000000000003',
              'e0000000-0000-4000-8000-000000000004',
            ],
          }
        : lot,
    ),
  })
}

const sessionJob = (
  id: string,
  stage: string,
  subject: string | null,
  text: string,
  at: string,
) => ({
  id,
  subject_id: subject,
  stage,
  revision: '1',
  state: 'running',
  attempt_id: id.replace(/^9/, '8'),
  input_sha256: 'a'.repeat(64),
  attempt_number: '1',
  qualification: 'native_unverified',
  can_cancel: true,
  session_state: 'running',
  latest_status: { text, at },
  proposals: [],
  questions: [],
})

const processingSnapshot = pageData('ProcessingSnapshot', {
  archived: false,
  runner_status: 'native_unverified',
  batch_id: batchId,
  capture_revision: batch.revision,
  cursor: batch.cursor,
  jobs: [
    {
      ...sessionJob(
        '90000000-0000-4000-8000-000000000001',
        'examine',
        null,
        'Grouping the reel photos',
        '2026-11-06T09:05:00.000Z',
      ),
      // Asked before packet B's count, so Needs you lists it first.
      questions: [
        {
          id: 'a0000000-0000-4000-8000-000000000002',
          job_id: '90000000-0000-4000-8000-000000000001',
          attempt_id: '80000000-0000-4000-8000-000000000001',
          input_sha256: 'a'.repeat(64),
          revision: '1',
          state: 'open',
          subject_id: null,
          schema_version: 'bench-intake-question/2',
          fields: ['identity'],
          reason: 'Both read 100nF, but only the reel shows a part number.',
          steps: [
            {
              id: 'answer',
              prompt: 'Is the capacitor reel label the same part as the loose capacitors?',
              assumption: 'Treating them as separate lots until answered.',
              answer: { kind: 'text' },
            },
          ],
          asked_at: '2026-11-06T09:02:00.000Z',
        },
      ],
    },
    sessionJob(
      '90000000-0000-4000-8000-000000000002',
      'research',
      lotId(3),
      'Checking the ATmega328P datasheet',
      '2026-11-06T09:06:00.000Z',
    ),
    {
      ...sessionJob(
        '90000000-0000-4000-8000-000000000003',
        'examine',
        lotId(2),
        'Counting Resistor packet B',
        '2026-11-06T09:07:00.000Z',
      ),
      session_state: 'waiting_input',
      questions: [
        {
          id: 'a0000000-0000-4000-8000-000000000001',
          job_id: '90000000-0000-4000-8000-000000000003',
          attempt_id: '80000000-0000-4000-8000-000000000003',
          input_sha256: 'a'.repeat(64),
          revision: '1',
          state: 'open',
          subject_id: lotId(2),
          schema_version: 'bench-intake-question/2',
          fields: ['quantity'],
          reason: 'The label is torn where the count is printed.',
          steps: [
            {
              id: 'count',
              prompt: 'How many resistors are in packet B?',
              assumption: 'Treating the packet as full.',
              answer: { kind: 'number' },
            },
          ],
          asked_at: '2026-11-06T09:07:00.000Z',
        },
      ],
    },
  ],
})

const processing = pageClient(processingClient, {
  read: async () => {
    await fixtureNetwork()
    return { ...processingSnapshot, capture_revision: batch.revision }
  },
  chat: async () => ({ item_id: 'f0000000-0000-4000-8000-000000000001', seq: '1' }),
  start: unsupported,
  cancel: unsupported,
  // An accepted answer settles its question; a quantity answer also sets the lot, as the server does.
  answer: async (_batch, questionId, input) => {
    const job = processingSnapshot.jobs.find((item) =>
      item.questions.some((question) => question.id === questionId),
    )
    if (!job) {
      throw new Error('fixture question not found')
    }
    const subject = job.questions.find((question) => question.id === questionId)!.subject_id
    job.questions = job.questions.filter((question) => question.id !== questionId)
    job.session_state = 'running'
    const value = input.steps
      .map((step) => step.value)
      .find((given) => given.kind === 'number')?.value
    if (value && subject) {
      batch.lots = batch.lots.map((lot) =>
        lot.id === subject ? { ...lot, quantity: { mode: 'set', value } } : lot,
      )
    }
    batch.revision = String(Number(batch.revision) + 1)
    afterAnswer()
    return {
      answer_id: 'a2000000-0000-4000-8000-000000000001',
      question_id: questionId,
      attempt_id: job.attempt_id!,
      capture_revision: batch.revision,
      command_id: 'a2000000-0000-4000-8000-000000000002',
    }
  },
})

/** List times are relative, so they are set from now to keep the screenshots stable. */
function ago(minutes: number) {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

export function BatchCaptureProof() {
  const route = useHashRoute()

  return (
    <ServerStateProvider scope={scope}>
      <LiveUpdateStandIn />
      <GlobalStyle />
      <Masthead breadcrumb={route ? [{ label: 'Batches', href: '#' }] : [{ label: 'Batches' }]} />
      <Main>
        {route ? (
          <ApiClientsProvider
            value={{
              media: mediaFiles,
              operator,
              attention: pageClient(attentionClient, { read: async () => attention }),
              ...(agents ? { processing } : {}),
            }}
          >
            <Batch
              key={route.split('/')[0]}
              id={batchId}
              route={route}
              client={capture}
              manual={manual}
              onDirtyChange={() => {}}
            />
          </ApiClientsProvider>
        ) : (
          <PageContent $width="content">
            <Batches client={{ ...capture, ...inbox }} onDirtyChange={() => {}} />
          </PageContent>
        )}
      </Main>
    </ServerStateProvider>
  )
}
