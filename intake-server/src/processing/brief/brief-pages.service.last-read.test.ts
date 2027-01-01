import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import type { SessionBriefDto } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sealed } from '#/processing/model.ts'
import { briefScope, sessionLeadInputManifest } from '#/processing/session-input.ts'
import { NOTED_INSTRUCTION, notedMedia } from '#test/support/noted-media.ts'
import { briefPages, lastReadEntries, sealBrief } from './brief-pages.service.ts'
import { projectBrief } from './brief.service.ts'

/** The brief of a batch with this instruction, too long to share a page with another entry. */
function briefWith(instruction: { id: string; text: string }): SessionBriefDto {
  const { capture, media, descriptor } = notedMedia()
  const input = sessionLeadInputManifest(capture, descriptor, {
    id: 'synthetic-session/1',
    web: { public_pages: false, prefer_datasheets: false },
  })
  return projectBrief(capture, briefScope(input), {
    instructions: [
      { id: instruction.id, groupId: null, text: `${instruction.text} ${'𝄞'.repeat(8170)}` },
      NOTED_INSTRUCTION,
    ],
    questions: [],
    answers: new Map(),
    corrections: [],
    unkeptCorrections: new Set(),
    reexamineReasons: [],
    labels: new Map(media.evidence.map((item) => [item.id, item.label])),
    identities: [],
    matches: [],
    dropped: [],
    targetContextId: capture.target_context_id,
  })
}

const SEALED = briefWith({ id: '00000000-0000-4000-8000-0000000000f1', text: 'As sealed' })
const PAGES = briefPages(SEALED)

/** An attempt whose input keeps every page but the first in its page store. */
function attempt(kept: SessionBriefDto | null) {
  const { pool } = fakePool([
    {
      match: 'FROM public.processing_brief_view',
      reply: () => {
        const view = kept && sealed(kept)
        return view ? [{ brief_bytes: view.bytes, brief_digest: view.digest }] : []
      },
    },
    {
      match: 'FROM public.processing_input_page',
      reply: (values) =>
        PAGES.filter((stored) => stored.page.index === values[1]).map((stored) => ({
          page_bytes: stored.bytes,
          page_digest: stored.digest,
        })),
    },
  ])
  const read = sealBrief(SEALED, PAGES, 1)
  return lastReadEntries(pool as unknown as PoolClient, 'attempt', 'input', read)
}

describe('brief-pages.service: the brief an attempt read last', () => {
  test('is its kept current view when it has read one', async () => {
    const current = briefWith({ id: '00000000-0000-4000-8000-0000000000f2', text: 'As corrected' })

    assert.deepEqual(await attempt(current), current.entries)
  })

  test('is every page of its sealed brief, in order, when it has read no other', async () => {
    assert.isAbove(PAGES.length, 1, 'the brief must keep a page outside the manifest')
    assert.deepEqual(await attempt(null), SEALED.entries)
  })
})
