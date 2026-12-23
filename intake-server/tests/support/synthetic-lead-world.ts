// The synthetic lead's scripted world: sealed photos, a scripted server and lead turns in a
// temporary directory, shared by the synthetic-lead-*.test.ts files.
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { scopeMediaInputs, BATCH_MEDIA_SCOPE } from '#/media/inputs.service.ts'
import type { Call, Reply } from './synthetic-lead-batch.ts'

export type { Reply }

const batchId = randomUUID()

export const evidenceId = randomUUID()

export const versionId = randomUUID()

export const lotId = randomUUID()

export interface Photo {
  evidenceId: string
  versionId: string
  note: string
}

export const PHOTO: Photo = { evidenceId, versionId, note: 'LED 0603 red ×5' }

/**
 * An Examine lead input sealing `photos`, each with a note listing its items: `/7` unless `/6` is
 * asked for, which differs here only in its schema version.
 */
// A sealed note keeps its id while its text is unchanged, as each attempt seals it again.
const noteIds = new Map<string, string>()

export const noteIdOf = (photo: Photo) => {
  const key = `${photo.evidenceId}:${photo.note}`
  if (!noteIds.has(key)) {
    noteIds.set(key, randomUUID())
  }
  return noteIds.get(key)!
}

// Ids that fix the manifest's photo order, so lots form and reads are taken in a known order.
export const pinned = (digit: string, note: string): Photo => ({
  evidenceId: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(11)}1`,
  versionId: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(11)}2`,
  note,
})

export function leadInput(photos: Photo[] = [PHOTO], version: 6 | 7 = 7): SessionInputDto {
  const media = scopeMediaInputs(
    {
      batch_id: batchId,
      revision: '1',
      groups: [],
      derivations: [],
      attachments: [],
      evidence: photos.map((photo, index) => ({
        id: photo.evidenceId,
        label: `Photo ${index + 1}`,
        group_id: null,
        linked_subject_ids: [],
        // An empty note is a photo the operator left unannotated.
        note: photo.note
          ? {
              id: noteIdOf(photo),
              version: '1',
              text: photo.note,
              actor_id: randomUUID(),
              created_at: '2026-12-04T00:00:00.000Z',
            }
          : null,
        versions: [
          {
            id: photo.versionId,
            evidence_id: photo.evidenceId,
            kind: 'original',
            digest: 'a'.repeat(64),
            byte_size: '10',
            media_type: 'image/png',
            state: 'ready',
            decoder_build: 'test',
            recipe: null,
            pages: [],
          },
        ],
      })),
    } as unknown as Parameters<typeof scopeMediaInputs>[0],
    BATCH_MEDIA_SCOPE,
  )
  return {
    schema_version: `bench-intake-input/${version}`,
    capture_revision: '1',
    media: { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
  } as unknown as SessionInputDto
}

/** The batch once the lot has formed: one lot at observation set 1. */
/** What the scripted server holds: each lot's members, and each observation's revision. */
export interface ServerState {
  members: Map<string, string[]>
  observations: Map<string, string>
  /** Each photo's note as `fetch_evidence` last served it, by evidence id. */
  notes: Map<string, string>
}

/**
 * A scripted read, completed as the server would: a lot entry that lists no members of its own
 * gets the members accepted propose_lot calls placed, and a brief page that lists no observations
 * gets every recorded one at its revision, as does a batch view that lists none. An `exact`
 * page is answered as scripted.
 */
function asServer(reply: Reply, state: ServerState): Reply {
  if (reply.exact) {
    const { exact: _exact, ...scripted } = reply
    return scripted
  }
  const lotIdOf = (lot: Record<string, unknown>) => String(lot.lot_id ?? lot.id)

  const fill = (lot: Record<string, unknown>) => {
    if (lot.kind === 'observation' || 'observation_ids' in lot) {
      return lot
    }
    return { ...lot, observation_ids: [...(state.members.get(lotIdOf(lot)) ?? [])] }
  }

  const brief = reply.brief as { entries: Record<string, unknown>[] } | undefined
  const batch = reply.batch as { lots: Record<string, unknown>[] } | undefined
  if (brief) {
    const listed = brief.entries.some((entry) => entry.kind === 'observation')
    const observations = listed
      ? []
      : [...state.observations].map(([id, revision]) => ({
          kind: 'observation',
          observation: { id, revision, operator_edited: false },
        }))
    // Each photo's current note, under the id a sealed note with that text has, unless listed.
    const noted = new Set(
      brief.entries.filter((entry) => entry.kind === 'note').map((entry) => entry.evidence_id),
    )
    const notes = [...state.notes]
      .filter(([evidenceId]) => !noted.has(evidenceId))
      .map(([evidenceId, text]) => ({
        kind: 'note',
        note_id: noteIdOf({ evidenceId, versionId: '', note: text }),
        evidence_id: evidenceId,
        text_sha256: createHash('sha256').update(text).digest('hex'),
      }))
    return {
      ...reply,
      brief: { ...brief, entries: [...brief.entries.map(fill), ...observations, ...notes] },
    }
  }
  if (batch) {
    const observations =
      (batch as { observations?: unknown[] }).observations ??
      [...state.observations.keys()].map((id) => ({ id, operator_edited: false }))
    return { ...reply, batch: { ...batch, lots: batch.lots.map(fill), observations } }
  }
  return reply
}

export const LOT_PAGE: Reply = {
  ok: true,
  brief: {
    revision: '3',
    entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '1' }],
    next_page_token: null,
  },
}

/** A `/6` batch view: empty, then holding the lot at a set version. */
export const batchView = (version?: string): Reply => ({
  ok: true,
  batch: {
    revision: '3',
    lots: version ? [{ id: lotId, observation_set_version: version }] : [],
  },
})

export const EMPTY_BATCH: Reply = {
  ok: true,
  brief: { revision: '1', entries: [], next_page_token: null },
}

export const TOOL_FAILED: Reply = { ok: false, error: 'tool_failed' }

/**
 * Answers the lead's tools, and its `read_batch` calls in the order given: those before the lot
 * forms from `openingReads`, the rest from `laterBatchReads`. A read beyond either list fails the
 * test, so a retry budget is pinned. `propose` answers from `proposeReplies`, then accepts, and
 * keeps what it accepted in `proposals`; a `/7` facts record answers from `factsReplies` instead
 * and is kept in `facts`, so `proposals` holds the identities and `/5` proposals;
 * `record_observation` likewise from `recordReplies`, where an empty slot accepts. A photo's note
 * comes from `notes` by version, else the default photo's; a version in `labels` has only a label.
 */
export function scripted(
  laterBatchReads: Reply[],
  openingReads: Reply[] = [EMPTY_BATCH],
  proposeReplies: Reply[] = [],
  {
    recordReplies = [],
    fetchReplies = [],
    lotReplies = [],
    factsReplies = [],
    notes = {},
    labels = {},
  }: {
    recordReplies?: (Reply | undefined)[]
    factsReplies?: Reply[]
    fetchReplies?: Reply[]
    lotReplies?: Reply[]
    notes?: Record<string, string>
    labels?: Record<string, string>
  } = {},
) {
  const proposals: Record<string, unknown>[] = []
  const facts: Record<string, unknown>[] = []
  const batchReads: Record<string, unknown>[] = []
  const tools: string[] = []
  const markings: string[] = []
  const versions: string[] = []
  const lotCalls: Record<string, unknown>[] = []
  const server: ServerState = { members: new Map(), observations: new Map(), notes: new Map() }
  let formed = false
  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    tools.push(name)
    switch (name) {
      case 'read_batch': {
        batchReads.push(args)
        const reply = formed ? laterBatchReads.shift() : openingReads.shift()
        if (!reply) {
          throw new Error('unexpected read_batch')
        }
        return asServer(reply, server)
      }
      case 'fetch_evidence':
        if (fetchReplies.length) {
          return fetchReplies.shift()!
        }
        if (String(args.version_id) in labels) {
          return {
            ok: true,
            pages: [{ page: 1, width: 100, height: 100 }],
            evidence_label: labels[String(args.version_id)],
          }
        }
        const text = notes[String(args.version_id)] ?? PHOTO.note
        server.notes.set(String(args.evidence_id), text)
        return {
          ok: true,
          pages: [{ page: 1, width: 100, height: 100 }],
          evidence_note: text.trim(),
        }
      case 'record_observation': {
        markings.push(...((args.readings as { markings: string[] }).markings ?? []))
        versions.push(String(args.evidence_version_id))
        // TODO(#768): every write returns one revision, and propose accepts stale citations.
        const recorded = recordReplies.shift() ?? { ok: true, id: randomUUID(), revision: '2' }
        if (recorded.ok) {
          server.observations.set(String(recorded.id), String(recorded.revision))
        }
        return recorded
      }
      case 'propose_lot': {
        formed = true
        lotCalls.push(args)
        const reply = lotReplies.shift() ?? { ok: true, id: lotId, revision: '3' }
        if (reply.ok && !reply.suggested) {
          const placed = server.members.get(String(reply.id)) ?? []
          server.members.set(String(reply.id), [...placed, ...(args.observation_ids as string[])])
        }
        return reply
      }
      case 'propose': {
        const proposal = args.proposal as Record<string, unknown>
        const isFacts = proposal.schema_version === 'examine-facts/1'
        const reply = (isFacts ? factsReplies : proposeReplies).shift() ?? { ok: true }
        if (reply.ok) {
          ;(isFacts ? facts : proposals).push(proposal)
        }
        return reply
      }
      default:
        throw new Error(`unexpected tool ${name}`)
    }
  }
  return { call, proposals, facts, batchReads, tools, markings, versions, lotCalls, server }
}

export async function withCwd(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-'))
  try {
    await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

/** The lead's checkpoint as it was last written. */
export async function saved(cwd: string) {
  return JSON.parse(await readFile(join(cwd, 'synthetic-lead.json'), 'utf8')) as {
    examined: string[]
    pending: string[]
    identityPublished: string[]
  }
}

/**
 * A `stale` propose_lot reply, as the server gives it: with the row that changed since the base
 * revision (`capture/evidence-observations.service.ts` `proposeLot`, `conflictsFor`).
 */
export const STALE: Reply = {
  ok: false,
  error: 'stale',
  revision: '5',
  conflicts: [
    {
      kind: 'observation',
      id: '00000000-0000-4000-8000-0000000000c5',
      reason: 'changed',
      revision: '5',
      lot_id: null,
      operator_edited: false,
    },
  ],
}

/** A brief page at `revision` listing `entries`. */
export const page = (revision: string, entries: Record<string, unknown>[] = []): Reply => ({
  ok: true,
  brief: { revision, entries, next_page_token: null },
})

export const FETCHED: Reply = {
  ok: true,
  pages: [{ page: 1, width: 100, height: 100 }],
  evidence_note: PHOTO.note,
}

export const citedIn = (proposal: Record<string, unknown>) =>
  (proposal.markings as { observation_id: string }[]).map((marking) => marking.observation_id)

/**
 * While `removed()` holds, refuses fetches of `versionId` as removed and leaves its observations
 * out of batch reads, as Review's Remove does: both check the same removal state
 * (agents/tools/evidence-scope.service.ts, refuseRemovedVersions; capture/evidence-observations.service.ts,
 * leadBatchView; agents/tools/brief-read.service.ts, withoutRemovedMedia).
 */
export function removing(
  scripts: (name: string, args: Record<string, unknown>) => Promise<Reply>,
  versionId: string,
  removed: () => boolean,
) {
  const onPhoto = new Set<string>()
  const live = (id: unknown) => !onPhoto.has(String(id))
  const withoutPhoto = (entry: Record<string, unknown>) => {
    const listed = entry.observation as { id: string } | undefined
    if (entry.kind === 'observation' && listed && !live(listed.id)) {
      return []
    }
    if ('operator_edited' in entry && !live(entry.id)) {
      return []
    }
    const ids = (key: string) =>
      Array.isArray(entry[key]) ? { [key]: (entry[key] as unknown[]).filter(live) } : {}
    return [{ ...entry, ...ids('observation_ids'), ...ids('suggested_observation_ids') }]
  }
  return async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    if (removed() && name === 'fetch_evidence' && args.version_id === versionId) {
      return { ok: false, error: 'media_evidence_removed' }
    }
    const reply = await scripts(name, args)
    if (name === 'record_observation' && reply.ok && args.evidence_version_id === versionId) {
      onPhoto.add(String(reply.id))
    }
    if (name !== 'read_batch' || !removed() || !reply.ok) {
      return reply
    }
    const batch = reply.batch as Record<string, unknown[]> | undefined
    const brief = reply.brief as Record<string, unknown[]> | undefined
    const filtered = (list: unknown) =>
      Array.isArray(list) ? (list as Record<string, unknown>[]).flatMap(withoutPhoto) : list
    return {
      ...reply,
      ...(batch && {
        batch: { ...batch, lots: filtered(batch.lots), observations: filtered(batch.observations) },
      }),
      ...(brief && { brief: { ...brief, entries: filtered(brief.entries) } }),
    }
  }
}

/** A notice delivering a photo after the input was sealed. */
export const deliveredNotice = (photo: { evidenceId: string; versionId: string }) => ({
  id: randomUUID(),
  seq: '1',
  kind: 'evidence',
  payload: { evidence_id: photo.evidenceId, version_id: photo.versionId },
})

/** Serves each read after a lot forms from `view()`, so a test need not count reads. */
export function viewing(scripts: Call, server: ServerState, view: () => Reply): Call {
  let formed = false
  return async (tool, args) => {
    formed ||= tool === 'propose_lot'
    return tool === 'read_batch' && formed ? asServer(view(), server) : scripts(tool, args)
  }
}

export const legacyNotice = () => ({
  id: randomUUID(),
  seq: '2',
  kind: 'revision',
  payload: { fields: ['identity'], reason: 'The operator deleted evidence from this batch.' },
})
