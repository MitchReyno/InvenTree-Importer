import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { fakeManualBatch } from './fake-manual-batch.ts'
import { BATCH } from './fake-manual-run.ts'
import type { Row, Tables } from './fake-tables.ts'

/** The version of the batch's first photo, 100 pixels wide and 80 high. */
export const PHOTO = testId('d', 1)
const EVIDENCE = testId('d', 2)
/** The batch's other photo, the same size. */
export const OTHER_PHOTO = testId('d', 3)
const PHOTOS = [
  { version: PHOTO, evidence: EVIDENCE },
  { version: OTHER_PHOTO, evidence: testId('d', 4) },
]

const text = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value))
const sorted = (rows: Row[], by: (row: Row) => unknown[]) => {
  const key = (row: Row) => by(row).map(text).join()
  return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : 1))
}
export const LEAD = testId('9', 1)

/**
 * A batch with two photos, its observations and their lots. The statements the table store cannot
 * run are answered from the same rows; no Processing job relies on the batch.
 */
export function fakePhotoBatch() {
  const removed = { photo: false }
  const kept = { corrections: [] as unknown[][], reexamined: [] as unknown[][] }
  /** The rows, with JSON a statement wrote as text read back as PostgreSQL gives it. */
  const observations = () => {
    const rows = tables.capture_evidence_observation!
    for (const row of rows) {
      for (const column of ['region', 'readings']) {
        const kept = row[column]
        row[column] = typeof kept === 'string' ? JSON.parse(kept) : kept
      }
    }
    return rows
  }
  const members = () => tables.capture_lot_evidence_observation!
  const active = (lot: unknown) =>
    members().filter((row) => row.lot_id === lot && row.status === 'active')
  const count = (rows: Row[]) => [{ count: String(rows.length) }]
  /** By creation then ID, as each read of them is ordered. */
  const visible = () =>
    sorted(observations(), (row) => [row.created_at, row.id]).filter(
      (row) => !removed.photo || row.evidence_version_id !== PHOTO,
    )
  const routes: Route[] = [
    // `selectVisibleEvidenceObservations`, in the columns' order in `schema.ts`
    {
      match: /from "capture_evidence_observation" where .* NOT EXISTS/s,
      reply: () => visible().map((row) => COLUMNS.map((column) => row[column])),
    },
    // `selectLeadObservations`
    { match: 'JOIN public.media_version v ON v.id=o.evidence_version_id', reply: visible },
    // `countEvidenceObservations`
    {
      match: 'AS count FROM public.capture_evidence_observation',
      reply: () => count(observations()),
    },
    // `countActiveMembers`
    {
      match: 'AS count FROM public.capture_lot_evidence_observation',
      reply: ([lot]) => count(active(lot)),
    },
    // `selectLeadMemberships`
    {
      match: 'SELECT lot_id,evidence_observation_id AS observation_id,status',
      reply: () =>
        sorted(members(), (row) => [row.lot_id, row.evidence_observation_id]).map((row) => ({
          ...row,
          observation_id: row.evidence_observation_id,
        })),
    },
    // `selectLeadSubjects`
    {
      match: 'FROM public.capture_subject s LEFT JOIN public.capture_lot l',
      reply: () =>
        [...tables.capture_subject!]
          .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
          .map((subject) => {
            const lot = tables.capture_lot!.find((row) => row.id === subject.id)
            const retired = tables.capture_lot_retirement!.some((row) => row.lot_id === subject.id)
            const none = {
              origin: null,
              operator_edited: null,
              reexamine: null,
              part_subject_id: null,
              estimated_quantity: null,
              observation_set_version: null,
            }
            return { ...none, ...lot, ...subject, retired }
          }),
    },
    // `selectBatchRevision`
    {
      match: 'SELECT revision::text AS revision FROM public.capture_batch',
      reply: () => tables.capture_batch!,
    },
    // `clearBrokenSameItems`
    {
      match: 'UPDATE capture_evidence_observation o SET same_item_as = NULL',
      reply: () => {
        const lotOf = (id: unknown) =>
          members().find((row) => row.evidence_observation_id === id && row.status === 'active')
            ?.lot_id
        for (const row of observations()) {
          if (row.same_item_as && (!lotOf(row.id) || lotOf(row.id) !== lotOf(row.same_item_as))) {
            row.same_item_as = null
          }
        }
        return []
      },
    },
    // `insertCorrection` and `insertReexamine`
    {
      match: 'INSERT INTO public.capture_evidence_observation_correction',
      reply: ([, id, revision, before, after]) => {
        kept.corrections.push([id, revision, JSON.parse(String(before)), JSON.parse(String(after))])
        return []
      },
    },
    {
      match: 'INSERT INTO public.capture_lot_reexamine',
      reply: ([, , lot, , event, observation]) => {
        kept.reexamined.push([lot, event, observation])
        return []
      },
    },
    // Media's reads of the version, its preview and whether it is removed.
    {
      match: 'SELECT v.id FROM public.media_version v',
      reply: () => (removed.photo ? [{ id: PHOTO }] : []),
    },
    {
      match: /from "media_evidence_removal"/,
      reply: () => (removed.photo ? [[EVIDENCE, true, '2', '2026-01-02 00:00:00+00']] : []),
    },
    {
      match: 'from "media_version"',
      reply: (values, text) => {
        const found = PHOTOS.find(({ version }) => values.includes(version))
        if (!found || !values.includes(BATCH)) {
          return []
        }
        return [[text.startsWith('select "id"') ? found.version : found.evidence]]
      },
    },
    { match: 'from "media_preview"', reply: () => [[1, 100, 80]] },
  ]
  const batch = fakeManualBatch({
    routes,
    tables: { capture_evidence_observation: [], capture_lot_evidence_observation: [] },
  })
  const tables: Tables = batch.tables
  /** An observation the lead session recorded, active in `lot` when one is given. */
  const observe = (n: number, lot: string | null = null, change: Row = {}) => {
    const id = testId('0', n)
    observations().push({
      id,
      batch_id: BATCH,
      evidence_version_id: PHOTO,
      page: 1,
      region: region(n),
      readings: { markings: [`M${n}`], confidence: 'high' },
      visible_count: 1,
      same_item_as: null,
      status: 'active',
      supersedes_observation_id: null,
      origin: 'agent',
      agent_session_id: LEAD,
      operator_edited: false,
      revision: '1',
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
      ...change,
    })
    if (lot) {
      members().push({
        batch_id: BATCH,
        lot_id: lot,
        evidence_observation_id: id,
        status: 'active',
        agent_session_id: LEAD,
        revision: '1',
      })
    }
    return id
  }
  /** The lots as the lead session formed them, and nobody has edited. */
  const byAgent = () => {
    for (const lot of tables.capture_lot!) {
      Object.assign(lot, { origin: 'agent', agent_session_id: LEAD })
    }
  }
  const find = (id: string) => observations().find((row) => row.id === id)
  const lotOf = (id: string) =>
    members().find((row) => row.evidence_observation_id === id && row.status === 'active')?.lot_id
  const suggestedFor = (lot: string) =>
    members()
      .filter((row) => row.lot_id === lot && row.status === 'suggested')
      .map((row) => row.evidence_observation_id)
  const lot = (id: string) => tables.capture_lot!.find((row) => row.id === id)!
  const writer = { config: batch.config, batchId: BATCH, sessionId: LEAD }
  return { ...batch, byAgent, find, kept, lot, lotOf, observe, removed, suggestedFor, writer }
}

/** A ten-pixel square of the photo, a different one for each `n` up to 9. */
export const region = (n: number) => ({
  kind: 'pixels' as const,
  x: 10 * n,
  y: 0,
  width: 10,
  height: 10,
  source_width: 100,
  source_height: 80,
})

const COLUMNS = [
  'id',
  'batch_id',
  'evidence_version_id',
  'page',
  'region',
  'readings',
  'visible_count',
  'same_item_as',
  'status',
  'supersedes_observation_id',
  'origin',
  'agent_session_id',
  'operator_edited',
  'revision',
  'created_at',
]
