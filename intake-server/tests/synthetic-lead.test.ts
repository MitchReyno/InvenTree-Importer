import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionInputDto } from '@invimport/contracts'
import { scopeMediaInputs, BATCH_MEDIA_SCOPE } from '#/media/inputs.ts'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'

const batchId = randomUUID()
const evidenceId = randomUUID()
const versionId = randomUUID()
const lotId = randomUUID()

/** A `/7` Examine lead input with one photo whose note lists one item. */
function leadInput(): SessionInputDto {
  const media = scopeMediaInputs(
    {
      batch_id: batchId,
      revision: '1',
      groups: [],
      derivations: [],
      attachments: [],
      evidence: [
        {
          id: evidenceId,
          label: 'Photo 1',
          group_id: null,
          linked_subject_ids: [],
          note: {
            id: randomUUID(),
            version: '1',
            text: 'LED 0603 red ×5',
            actor_id: randomUUID(),
            created_at: '2026-12-04T00:00:00.000Z',
          },
          versions: [
            {
              id: versionId,
              evidence_id: evidenceId,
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
        },
      ],
    } as unknown as Parameters<typeof scopeMediaInputs>[0],
    BATCH_MEDIA_SCOPE,
  )
  return {
    schema_version: 'bench-intake-input/7',
    capture_revision: '1',
    media: { manifest: media.bytes.toString('utf8'), sha256: media.digest.toString('hex') },
  } as unknown as SessionInputDto
}

type Reply = Record<string, unknown>

/** The batch once the lot has formed: one lot at observation set 1. */
const LOT_PAGE: Reply = {
  ok: true,
  brief: {
    revision: '3',
    entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '1' }],
    next_page_token: null,
  },
}

const EMPTY_BATCH: Reply = {
  ok: true,
  brief: { revision: '1', entries: [], next_page_token: null },
}
const TOOL_FAILED: Reply = { ok: false, error: 'tool_failed' }

/**
 * Answers the lead's tools, and its `read_batch` calls in the order given: those before the lot
 * forms from `openingReads`, the rest from `laterBatchReads`. A read beyond either list fails the
 * test, so a retry budget is pinned.
 */
function scripted(laterBatchReads: Reply[], openingReads: Reply[] = [EMPTY_BATCH]) {
  const proposals: Record<string, unknown>[] = []
  const batchReads: Record<string, unknown>[] = []
  let formed = false
  const call = async (name: string, args: Record<string, unknown>): Promise<Reply> => {
    switch (name) {
      case 'read_batch': {
        batchReads.push(args)
        const reply = formed ? laterBatchReads.shift() : openingReads.shift()
        if (!reply) {
          throw new Error('unexpected read_batch')
        }
        return reply
      }
      case 'fetch_evidence':
        return {
          ok: true,
          pages: [{ page: 1, width: 100, height: 100 }],
          evidence_note: 'LED 0603 red ×5',
        }
      case 'record_observation':
        return { ok: true, id: randomUUID(), revision: '2' }
      case 'propose_lot':
        formed = true
        return { ok: true, id: lotId, revision: '3' }
      case 'propose':
        proposals.push(args.proposal as Record<string, unknown>)
        return { ok: true }
      default:
        throw new Error(`unexpected tool ${name}`)
    }
  }
  return { call, proposals, batchReads }
}

async function withCwd(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-'))
  try {
    await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

test('a batch read the server failed is tried again, so the identity cites its observation set', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([TOOL_FAILED, LOT_PAGE])
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    assert.equal(proposals.length, 1)
    const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
    assert.ok(
      reliesOn.sources.some(
        (source) =>
          source.kind === 'observation_set' && source.lot_id === lotId && source.version === '1',
      ),
    )
  })
})

test('a batch read that keeps failing is tried three times, then fails the turn unpublished', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, batchReads } = scripted([TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    // The turn's opening read, then three tries after the lot forms.
    assert.equal(batchReads.length, 4)
    assert.equal(proposals.length, 0)
  })
})

test('an opening batch read that keeps failing fails the turn before examining anything', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals, batchReads } = scripted([], [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    assert.equal(batchReads.length, 3)
    assert.equal(proposals.length, 0)
  })
})

test('a refused batch read fails the turn at once', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([{ ok: false, error: 'tool_not_allowed' }, LOT_PAGE])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_batch_read_failed/,
    )
    assert.equal(proposals.length, 0)
  })
})

test('a formed lot missing from the batch read fails the turn by name', async () => {
  await withCwd(async (cwd) => {
    const { call, proposals } = scripted([
      { ok: true, brief: { revision: '3', entries: [], next_page_token: null } },
    ])
    await assert.rejects(
      syntheticLeadTurn(call, leadInput(), cwd, []),
      /synthetic_lot_version_unread/,
    )
    assert.equal(proposals.length, 0)
  })
})

test('a page token for a view no longer kept starts the batch read over', async () => {
  await withCwd(async (cwd) => {
    // The first page's lot version is from the view that is gone, so it must not be kept.
    const stalePage = {
      ok: true,
      brief: {
        revision: '2',
        entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '9' }],
        next_page_token: 'next',
      },
    }
    const { call, proposals, batchReads } = scripted([
      stalePage,
      { ok: false, error: 'brief_revision_unavailable' },
      LOT_PAGE,
    ])
    await syntheticLeadTurn(call, leadInput(), cwd, [])
    // The turn's opening read, then the first page, the expired token and a fresh start.
    assert.deepEqual(batchReads, [{}, {}, { page_token: 'next' }, {}])
    assert.equal(proposals.length, 1)
    const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
    const sets = reliesOn.sources.filter((source) => source.kind === 'observation_set')
    assert.deepEqual(sets, [{ kind: 'observation_set', lot_id: lotId, version: '1' }])
  })
})
