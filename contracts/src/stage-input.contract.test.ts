import { assert, describe, test } from 'vitest'
import type { SealedBriefDto } from './brief.ts'
import { conforms } from './index.ts'
import { STAGE_TOOL_PROFILE } from './stage-input.ts'
import { captureLot } from './testing/capture.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const { batch, lot, source } = TEST_IDS
const digest = (digit: string) => digit.repeat(64)
const AGENT = { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5-5' }
const profile = (id: string, session_route: string, agent: object | null) => ({
  session_route,
  profile_id: id,
  instruction_version: id,
  agent,
  settings_revision: agent && '1',
})
const PROFILES = {
  synthetic: profile('synthetic-session/1', 'local', null),
  vm: profile('shared-vm-agent/4', 'bridge', AGENT),
  host: profile('native-agent/3', 'local', AGENT),
}
const SECTIONS = [
  'batch',
  'human',
  'asked',
  'evidence',
  'match',
  'identity',
  'observations',
  'vocabulary',
] as const
const LEAD = { stage: 'examine', subject_id: null, subject: null, linked_part: null }
const LOT = {
  stage: 'research',
  subject_id: lot,
  subject: captureLot(),
  linked_part: null,
  match: { outcome: null, mode: { stage: 'research', mode: 'full' } },
}

/** Whether a manifest with these fields is one a session may open. */
function opens(...fields: object[]) {
  const brief: SealedBriefDto = {
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: lot,
    revision: '1',
    sections: SECTIONS.map((name) => ({ name, count: 0 })),
    sha256: digest('b'),
    pages: [{ index: 1, sha256: digest('c'), entry_count: 0 }],
  }
  return conforms(
    'ProcessingInputV7',
    Object.assign(
      {
        schema_version: 'bench-intake-input/7',
        batch_id: batch,
        source_id: source,
        capture_revision: '2',
        defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
        notes: [],
        observations: [],
        instruction_sha256: digest('d'),
        media: { manifest: '{}', sha256: digest('e') },
        pinned_proposal_ids: [],
        web: { public_pages: false, prefer_datasheets: false },
        tool_profile_version: STAGE_TOOL_PROFILE,
        stage_instructions_sha256: digest('f'),
        brief,
      },
      ...fields,
    ),
  )
}

describe('stage-input', () => {
  test('every profile opens the batch’s Examine lead or one lot', () => {
    for (const [name, each] of Object.entries(PROFILES)) {
      assert.isTrue(opens(each, LEAD), `${name} lead`)
      assert.isTrue(opens(each, LOT), `${name} lot`)
    }
  })

  test('a profile keeps its own route, instructions and agent', () => {
    const { host, synthetic, vm } = PROFILES

    assert.isFalse(opens(vm, LOT, { session_route: 'local' }))
    assert.isFalse(opens(host, LOT, { session_route: 'bridge' }))
    assert.isFalse(opens(vm, LOT, { instruction_version: host.profile_id }))
    assert.isFalse(opens(vm, LOT, { agent: null }))
    assert.isFalse(opens(synthetic, LOT, { agent: AGENT }))
  })

  test('only a lot is matched, and only by Research or Images', () => {
    assert.isFalse(opens(PROFILES.vm, LEAD, { match: LOT.match }))
    const match = { outcome: null, mode: { stage: 'images', mode: 'full' } }

    assert.isTrue(opens(PROFILES.vm, LOT, { stage: 'images', match }))
    assert.isFalse(opens(PROFILES.vm, LOT, { stage: 'inventory' }))
    assert.isFalse(opens(PROFILES.vm, LOT, { stage: 'examine' }))
  })

  test('both web settings are sealed', () => {
    for (const web of [undefined, { prefer_datasheets: false }, { public_pages: false }]) {
      assert.isFalse(opens(PROFILES.vm, LOT, { web }), JSON.stringify(web))
    }
  })

  test('the operator’s step instructions are absent or 1 to 1,000 characters', () => {
    // An astral character is two UTF-16 units and counts once.
    const astral = '\u{1F50C}'
    const guided = (stage_instructions: unknown) => opens(PROFILES.vm, LOT, { stage_instructions })

    assert.isTrue(guided(undefined))
    assert.isTrue(guided('Group reels by label.'))
    assert.isTrue(guided(astral.repeat(1000)))
    for (const text of ['', 'x'.repeat(1001), astral.repeat(1001), 3]) {
      assert.isFalse(guided(text), String(text).slice(0, 12))
    }
  })

  test('a group seals one to twenty different lots', () => {
    const group = (lot_ids: string[], lots_per_session = 5) =>
      opens(PROFILES.vm, LOT, { group: { lot_ids, lots_per_session } })
    const lots = (count: number) => Array.from({ length: count }, (_, n) => testId('a', n + 1))

    assert.deepEqual(
      [0, 1, 20, 21].map((count) => group(lots(count))),
      [false, true, true, false],
    )
    assert.isFalse(group([lot, lot]))
    assert.isFalse(group([lot], 0))
    assert.isFalse(group([lot], 21))
  })
})
