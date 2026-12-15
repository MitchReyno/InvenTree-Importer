import { useSystemClock } from '#test/support/clocks.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { SessionBriefDto } from '@invimport/contracts'
import { groupBrief } from '#/agents/session/group-opening.ts'
import {
  briefPages,
  BRIEF_OPENING_MAX_BYTES,
  sealBrief,
} from '#/processing/brief/brief-pages.service.ts'
import { describe } from 'node:test'

useSystemClock()

describe('group-opening', () => {
  test('a full group shares the opening budget and each overflow points to its own sealed lot', () => {
    const attemptId = randomUUID()
    const lots = Array.from({ length: 20 }, () => {
      const lotId = randomUUID()
      const brief: SessionBriefDto = {
        schema_version: 'bench-intake-brief/1',
        stage: 'research',
        lot_id: lotId,
        revision: '1',
        sections: [{ name: 'human', count: 2 }],
        entries: [
          { kind: 'step_guidance', source: 'human', stage: 'research', text: 'Read the markings' },
          { kind: 'step_guidance', source: 'human', stage: 'research', text: 'Ω'.repeat(5000) },
        ],
      }
      return { lotId, brief: sealBrief(brief, briefPages(brief), 1) }
    })
    const opening = groupBrief(lots, attemptId)
    assert.ok(Buffer.byteLength(JSON.stringify(opening)) <= BRIEF_OPENING_MAX_BYTES)
    assert.deepEqual(
      opening.lots.map((section) => section.lot_id),
      lots.map((lot) => lot.lotId),
    )
    for (const section of opening.lots) {
      assert.equal(section.entries.length, 1)
      assert.equal(section.entries[0].kind, 'step_guidance')
      assert.partialDeepStrictEqual(section.rest, {
        shown: 1,
        total: 2,
        tool: 'read_lot',
        arguments: { lot_id: section.lot_id },
      })
    }
  })
})
