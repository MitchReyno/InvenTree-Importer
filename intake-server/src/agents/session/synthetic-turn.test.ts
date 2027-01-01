import {
  conforms,
  type MatchLotDto,
  type ProcessingMediaSourceDto,
  type ProcessingInputV7Dto,
  type ResearchIdentityV1Dto,
  type StageModeDto,
  type TagLookupDto,
  valueReason,
  valueRef,
} from '@invimport/contracts'
import { checked, examineIdentity, nextCapture, testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { automationRequested } from '#/capture/context-input.ts'
import { sha256 } from '#/digest.ts'
import { briefDigest, briefPages } from '#/processing/brief/brief-pages.service.ts'
import type { BriefValuesEntry } from '#/processing/brief/brief-values.service.ts'
import { projectBrief } from '#/processing/brief/brief.service.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from '#/processing/match/outcome.ts'
import { briefScope, decodeSessionInput } from '#/processing/session-input.ts'
import { autoTagsIntent } from '#test/support/auto-tags.ts'
import { BATCH } from '#test/support/fake-lot-group.ts'
import { lotInput } from '#test/support/fake-lot-work.ts'
import { UNBOUND } from '#test/support/match-results.ts'
import { mediaInputs, originalVersion } from '#test/support/media-inputs.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import type { SessionDriverContext } from './session-runner.service.ts'
import { syntheticTurn, type SyntheticResult } from './synthetic-turn.ts'

const [LOT, OTHER] = [testId('1', 1), testId('1', 2)]
/** Examine's identity of the lot, which names nothing to search by, and Research's amendment. */
const EXAMINED = testId('6', 1)
const PIN = testId('8', 1)
const PHOTO = originalVersion(1)
const PAGE = { page: 1, width: 400, height: 200 }
/** The citation a fetch gives once its image was delivered. */
const CITED: ProcessingMediaSourceDto = {
  kind: 'media_version',
  evidence_id: PHOTO.evidenceId,
  version_id: PHOTO.versionId,
  sha256: PHOTO.digest,
}

/** The contract each proposal is checked against, as the tools do. */
const SHAPES: Record<string, Parameters<typeof conforms>[0]> = {
  'research/1': 'ResearchV1',
  'research-identity/1': 'ResearchIdentityV1',
  'images/1': 'ImagesV1',
}

type Items = NonNullable<SyntheticResult['items']>
type Reply = SyntheticResult | undefined

/**
 * Match's outcome for a lot Research is to identify first, or for one it cleared after Research's
 * amendment named it, which is why that one is the second.
 */
const outcomeOf = (identify: boolean) =>
  identify
    ? outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)
    : outcomeRecord(LOT, 2n, { kind: 'clear' }, decisionModes('new_part', undefined))

/** What Examine read in the lot's photo. */
const SEEN = {
  id: testId('5', 1),
  evidence_version_id: PHOTO.versionId,
  page: 1,
  region: {
    kind: 'pixels' as const,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    source_width: PAGE.width,
    source_height: PAGE.height,
  },
  readings: { markings: ['LOT 7'] },
  visible_count: null,
  supersedes_observation_id: null,
  origin: 'agent' as const,
  agent_session_id: null,
  operator_edited: false,
  lot_id: LOT,
  suggested_lot_ids: [],
  status: 'active' as const,
  revision: '1',
}

/** The batch every input here is sealed from and every brief is read from. */
const CAPTURED = manualInputFixture()
CAPTURED.id = BATCH
CAPTURED.lots[0]!.id = LOT
CAPTURED.updated_at = '2026-11-01T00:00:00.000Z'
Object.assign(CAPTURED.notes[0]!, {
  subject_id: LOT,
  actor_id: CAPTURED.actor_id,
  created_at: CAPTURED.updated_at,
})

/** That batch, with the lot's photo read or Auto tags on when the test has them. */
function capturedWith({ photo = false, autoTags = false }) {
  const capture = structuredClone(CAPTURED)
  if (photo) {
    capture.evidence_observations = [SEEN]
    Object.assign(capture.lots[0]!, {
      evidence_observation_ids: [SEEN.id],
      observation_set_version: '1',
    })
  }
  return autoTags ? { ...capture, settings_intent: autoTagsIntent() } : capture
}

/** A lot's sealed Research input, with what the test changes: its note, mode, stage or photo. */
function manifest({
  lot = LOT,
  mode = 'full',
  note,
  photo = false,
  stage = 'research',
  autoTags = false,
}: {
  lot?: string
  mode?: string
  note?: string | null
  photo?: boolean
  stage?: string
  autoTags?: boolean
} = {}) {
  const identify = mode === 'identify'
  const { bytes, digest } = lotInput(
    lot,
    undefined,
    undefined,
    identify ? [EXAMINED] : [EXAMINED, PIN],
    capturedWith({ photo, autoTags }),
  )
  const input = decodeSessionInput(bytes, digest) as Extract<
    ProcessingInputV7Dto,
    { match: unknown }
  >
  const media = mediaInputs(lot, photo ? [PHOTO] : [], [], input.batch_id)
  return {
    ...input,
    stage,
    notes: note === null ? [] : note ? [{ ...input.notes[0]!, text: note }] : input.notes,
    match: {
      ...sealedMatchFor(outcomeOf(identify), 'research', UNBOUND),
      mode: { stage: 'research', mode } as StageModeDto,
      identity_revision: outcomeOf(identify).revision,
    },
    media: { manifest: String(media.bytes), sha256: sha256(media.bytes).toString('hex') },
  } as unknown as SessionDriverContext['manifest']
}

/** What the tools answer, unless the test says otherwise; `inbox` is what one read gives. */
function tools(
  replies: Record<string, (args: Record<string, unknown>) => Reply> = {},
  inbox: Items = [],
) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const answers: Record<string, () => SyntheticResult> = {
    read_lot: () => ({ ok: true, brief: { revision: '7', entries: [{}], next_page_token: null } }),
    read_inbox: () => ({ ok: true, items: inbox }),
    fetch_evidence: () => ({ ok: true, pages: [PAGE], delivered: { page: 1 }, source: CITED }),
    preview_images: () => ({ ok: true, crops: [{ state: 'rendered' }] }),
  }
  const call = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args })
    const shape = SHAPES[(args.proposal as { schema_version?: string })?.schema_version ?? '']
    assert.isTrue(!shape || conforms(shape, args.proposal), `${shape} conforms`)
    return replies[name]?.(args) ?? answers[name]?.() ?? { ok: true }
  }
  const given = (name: string) => calls.filter((each) => each.name === name).map(({ args }) => args)
  const names = () => calls.map(({ name }) => name)
  const proposal = () => given('propose')[0]!.proposal as Record<string, unknown>
  return { call, calls, given, names, proposal }
}

const turn = (
  input: ReturnType<typeof manifest>,
  call: ReturnType<typeof tools>['call'],
  { resume, lots }: { resume?: string; lots?: SessionDriverContext['lots'] } = {},
) =>
  syntheticTurn({ resume }, { manifest: input, cwd: '/nowhere', ...(lots ? { lots } : {}) }, call)

const chat = (n: number, lot_id?: string): Items[number] => ({
  id: testId('7', n),
  seq: String(n),
  kind: 'chat',
  payload: { text: 'Look again.' },
  ...(lot_id ? { lot_id } : {}),
})
/** A `match` item, which gives the lot's mode from then on. */
const matched = (n: number, mode: string, lot_id = LOT): Items[number] => ({
  id: testId('7', n),
  seq: String(n),
  kind: 'revision',
  payload: { changes: [{ kind: 'match', lot_id, mode: { mode } }] },
  lot_id,
})

describe('synthetic-turn', () => {
  describe('a lot’s first turn', () => {
    test('reads its brief to the end, publishes, asks, and acknowledges what it read', async () => {
      const pages = [
        { revision: '7', entries: [{}, {}], next_page_token: 'next' },
        { revision: '7', entries: [{}], next_page_token: null },
      ]
      const { call, given, names, proposal } = tools(
        { read_lot: () => ({ ok: true, brief: pages.shift()! }) },
        [chat(1), chat(2)],
      )

      await turn(manifest(), call)

      assert.deepEqual(names(), [
        'read_lot',
        'read_lot',
        'status',
        'read_inbox',
        'propose',
        'reply',
        'reply',
        'ask',
        'read_inbox',
      ])
      assert.deepEqual(given('read_lot'), [{ lot_id: LOT }, { lot_id: LOT, page_token: 'next' }])
      assert.deepEqual(given('status'), [{ text: 'Read the brief at revision 7: 3 entries' }])
      assert.deepEqual(given('read_inbox'), [{ after_seq: '0' }, { after_seq: '2' }])
      assert.deepEqual(
        given('reply').map(({ inbox_item_id }) => inbox_item_id),
        [testId('7', 1), testId('7', 2)],
      )
      assert.deepInclude(proposal(), { schema_version: 'research/1', subject_id: LOT })
      assert.isTrue(conforms('SessionAskArgsV2', given('ask')[0]))
    })

    test('says when the brief could not be read, and still goes on', async () => {
      const { call, given, names } = tools({ read_lot: () => ({ ok: false, error: 'stale' }) })

      await turn(manifest(), call)

      assert.deepEqual(given('status'), [{ text: 'Could not read the brief' }])
      assert.include(names(), 'propose')
    })

    test('a later turn, or one given an answer, asks nothing', async () => {
      const later = tools()
      await turn(manifest(), later.call, { resume: 'provider-1' })
      const answered = tools({}, [{ id: testId('7', 1), seq: '1', kind: 'answer' }])
      await turn(manifest(), answered.call)

      for (const { names } of [later, answered]) {
        assert.include(names(), 'propose')
        assert.notInclude(names(), 'ask')
      }
    })

    // TODO(#1692): a lot input needs a note with text or retained media.
    test('a lot with no note publishes nothing', async () => {
      const { call, names } = tools()

      await turn(manifest({ note: null }), call)

      assert.deepEqual(names(), ['read_lot', 'status', 'read_inbox', 'ask'])
    })
  })

  describe('Research', () => {
    /** The quantity `lotInput` seals. */
    const SEALED = '17.000001'

    const quantityRef = (quantity: string) => valueRef(LOT, 'quantity', quantity)

    /** What a tool answers, as the tool server sends it. */
    const answer = <T extends SyntheticResult>(reply: T) => {
      const sent = { pending_inbox: 0, ...reply }
      assert.isTrue(conforms('SessionToolResult', sent))
      return sent
    }

    const refusal = (error: string, issues?: { path: string; rule: string; reason: string }[]) =>
      answer({ ok: false, error, message: 'Refused.', ...(issues ? { issues } : {}) })

    const NAMED = { mpn: '1N4148', manufacturer: 'onsemi' }

    const identifies = (sealed: ReturnType<typeof manifest>) =>
      (sealed as unknown as { match: { mode: StageModeDto } }).match.mode.mode === 'identify'

    /** The lot as Match has it, which `lotOf` in match/read.service.ts gives. */
    const matchOf = (identify: boolean) => {
      const outcome = outcomeOf(identify)
      const { revision } = outcome
      const lot = {
        lot_id: LOT,
        identity_revision: revision,
        generation: revision,
        settled_generation: revision,
        candidates: [],
        outcome,
        verdict: 'none' as const,
        searched_at: '2026-11-01T00:00:00.000Z',
      }
      return checked<MatchLotDto>('MatchLot', {
        ...lot,
        ...(identify
          ? {
              identity: { kind: 'examine', proposal_id: EXAMINED },
              state: 'identifying',
              keys: [],
              searchable: false,
              waits: ['images'],
            }
          : {
              identity: { kind: 'examine', proposal_id: EXAMINED, amendments: [PIN] },
              state: 'clear',
              keys: [{ kind: 'mpn', ...NAMED }],
              searchable: true,
              waits: [],
              merged: (['mpn', 'manufacturer'] as const).map((field) => ({
                field,
                value: NAMED[field],
                stage: 'research' as const,
                proposal_id: PIN,
              })),
            }),
      })
    }

    const examined = examineIdentity({
      subject_id: LOT,
      summary: 'A bag with no part number on it.',
      sources: [CITED],
      relies_on: {
        fields: ['identity'],
        sources: [CITED, { kind: 'observation_set', lot_id: LOT, version: '1' }],
      },
      markings: [{ observation_id: SEEN.id, text: ['LOT 7'] }],
      candidates: [],
    })

    /** Research's amendment that named the lot, from its note. */
    const amendment = (sealed: ReturnType<typeof manifest>) => {
      const { id: note_id, text } = sealed.notes[0]!
      const note = { kind: 'note' as const, note_id, text_sha256: sha256(text).toString('hex') }
      const evidence = { confidence: 'medium' as const, sources: [note] }
      return checked<ResearchIdentityV1Dto>('ResearchIdentityV1', {
        schema_version: 'research-identity/1',
        subject_id: LOT,
        sources: [note],
        relies_on: { fields: ['identity'], sources: [note] },
        summary: 'The note identifies the item.',
        resolution: 'resolved',
        ...NAMED,
        mpn_evidence: evidence,
        manufacturer_evidence: evidence,
      })
    }

    /** `read_lot` for the lot as sealed, or once the operator changed its quantity. */
    const brief = (sealed: ReturnType<typeof manifest>, quantity: string) => {
      const fields = ['quantity', 'packaging', 'date_code', 'condition'] as const
      const values = fields.map((field) => {
        const value = field === 'quantity' ? quantity : null
        const given =
          value === null
            ? { from: null, used: 'blank' }
            : { from: { kind: 'operator' }, used: 'accepted' }
        return { field, value, ...given, ref: valueRef(LOT, field, value) }
      })
      const identify = identifies(sealed)
      const before = capturedWith({
        photo: sealed.media.manifest.includes(PHOTO.versionId),
        autoTags: automationRequested(sealed),
      })
      const capture =
        quantity === SEALED
          ? before
          : nextCapture(before, { events: 1, batch: 1, lots: { [LOT]: 1 } }, (read) => ({
              ...read,
              lots: read.lots.map((lot) => ({
                ...lot,
                quantity: { mode: 'set', value: quantity },
              })),
            }))
      const whole = projectBrief(capture, briefScope(sealed), {
        instructions: [],
        questions: [],
        answers: new Map(),
        corrections: [],
        unkeptCorrections: new Set(),
        reexamineReasons: [],
        labels: new Map(),
        identities: [
          { proposalId: EXAMINED, stale: false, proposal: examined },
          ...(identify ? [] : [{ proposalId: PIN, stale: false, proposal: amendment(sealed) }]),
        ],
        values: { kind: 'values', lot_id: LOT, values } as BriefValuesEntry,
        matches: [matchOf(identify)],
        dropped: [],
        targetContextId: capture.target_context_id,
      })
      const [{ page }] = briefPages(whole)
      const { stage, lot_id, revision, sections } = whole
      return answer({
        ok: true,
        brief: {
          view: 'current',
          stage,
          lot_id,
          revision,
          sha256: briefDigest(whole),
          sections,
          page: page.index,
          page_count: 1,
          entries: page.entries,
          next_page_token: null,
          newer: null,
        },
      })
    }

    test('suggests one tag when the batch asked for some, as InvenTree spells it', async () => {
      const input = manifest({ photo: true })
      const asked = manifest({ photo: true, autoTags: true })
      const replied = {
        status: () => answer({ ok: true }),
        read_inbox: () => answer({ ok: true, items: [] }),
        ask: () => answer({ ok: true, id: testId('9', 2) }),
      }
      const suggested = async (tags: SyntheticResult, given = asked) => {
        const { call, proposal } = tools({
          ...replied,
          read_lot: () => brief(given, SEALED),
          read_tags: () => tags,
          propose: () => answer({ ok: true, id: testId('9', 1) }),
        })
        await turn(given, call)
        return (proposal().tags as { name: string }[] | undefined)?.map(({ name }) => name)
      }
      const known: TagLookupDto = {
        state: 'searched',
        names: ['Not synthetic', 'SYNTHETIC'],
        total: 2,
      }
      assert.deepEqual(await suggested(answer({ ok: true, tags: known })), ['SYNTHETIC'])
      const unread = { state: 'not_searched', reason: 'unavailable' } as const
      assert.deepEqual(await suggested(answer({ ok: true, tags: unread })), ['Synthetic'])
      assert.isUndefined(await suggested(refusal('tool_not_allowed')))
      assert.isUndefined(await suggested(answer({ ok: true, tags: known }), input))

      // Auto turned off and the quantity changed since: the rest is still published, once each.
      // The fake checks the tags before the values relied on, as `publish` does in
      // agents/tools/handlers.service.ts, so Auto turned off later is the other order.
      for (const autoOffAt of [1, 2]) {
        let proposed = 0
        let quantity = SEALED
        const { call, given } = tools({
          ...replied,
          read_lot: () => brief(asked, quantity),
          read_tags: () => {
            const read = answer({ ok: true, tags: known })
            quantity = '25'
            return read
          },
          propose: ({ proposal }) => {
            proposed += 1
            const { tags, relies_on } = proposal as {
              tags?: unknown
              relies_on: { values: { ref: string }[] }
            }
            if (tags && proposed >= autoOffAt) {
              // The issue `suggestedTagsRefusal` gives in agents/tools/stage-outputs.ts.
              return refusal('validation_failed', [
                { path: '/proposal/tags', rule: 'not_allowed', reason: 'Leave tags out.' },
              ])
            }
            return relies_on.values[0]!.ref === quantityRef(quantity)
              ? answer({ ok: true, id: testId('9', 1) })
              : refusal('stale')
          },
        })
        await turn(asked, call)
        const proposals = given('propose').map(({ proposal }) => proposal as object)
        assert.lengthOf(proposals, 3)
        assert.deepEqual(
          proposals.map((proposal) => 'tags' in proposal),
          autoOffAt === 1 ? [true, false, false] : [true, true, false],
        )
        assert.deepNestedInclude(proposals[2], {
          'relies_on.values': [{ lot_id: LOT, field: 'quantity', ref: quantityRef('25') }],
        })
        assert.property(proposals[2], 'category')
      }
    })

    test('rests on the note, the photo it was shown, its identity and what it was told', async () => {
      const { call, proposal } = tools({}, [chat(1)])
      const input = manifest({ note: 'Reel of 100n capacitors', photo: true })

      await turn(input, call)

      const note = {
        kind: 'note',
        note_id: input.notes[0]!.id,
        text_sha256: sha256(Buffer.from('Reel of 100n capacitors')).toString('hex'),
      }
      assert.deepInclude(proposal(), {
        sources: [note, CITED],
        relies_on: {
          fields: ['identity'],
          sources: [
            note,
            CITED,
            { kind: 'proposal', proposal_id: EXAMINED },
            { kind: 'proposal', proposal_id: PIN },
            { kind: 'inbox_item', inbox_item_id: testId('7', 1) },
          ],
        },
      })
      assert.deepInclude(proposal().description, { text: 'Reel of 100n capacitors' })
    })

    describe('the lot’s quantity', () => {
      const named = (proposal: unknown) =>
        (
          proposal as {
            relies_on: { fields: string[]; values?: Record<'lot_id' | 'field' | 'ref', string>[] }
          }
        ).relies_on

      test('is named by the reference its brief gives, and the new one once it has changed', async () => {
        const input = manifest({ photo: true })
        const published = testId('9', 1)
        const first = tools({
          read_lot: () => brief(input, SEALED),
          propose: () => answer({ ok: true, id: published }),
        })
        await turn(input, first.call)
        assert.deepInclude(named(first.proposal()), {
          fields: ['identity', 'quantity'],
          values: [{ lot_id: LOT, field: 'quantity', ref: quantityRef(SEALED) }],
        })

        // The notice `staleBrokenReliance` sends in processing/value-reliance.service.ts.
        const to = '25'
        const told = {
          id: testId('7', 1),
          seq: '1',
          kind: 'revision',
          payload: checked('SessionRevisionV2', {
            schema_version: 'bench-intake-revision/2',
            fields: ['quantity'],
            reason: valueReason([{ lot: 'Packet A', field: 'quantity', to }]),
            changes: [
              { kind: 'value', lot_id: LOT, field: 'quantity', to, ref: quantityRef(to) },
              {
                kind: 'proposal',
                proposal_id: published,
                proposal_kind: 'research/1',
                state: 'stale',
                reason: 'operator_correction',
              },
            ],
            source: { kind: 'operator', actor_id: input.notes[0]!.actor_id },
            brief_revision: '13',
          }),
        }
        const later = tools({ read_lot: () => brief(input, to) }, [told])
        await turn(input, later.call, { resume: 'provider-1' })
        assert.strictEqual(named(later.proposal()).values?.[0].ref, quantityRef(to))
      })

      test('that changed since the read is read again once', async () => {
        const input = manifest({ photo: true })
        const quantities = [SEALED, '25']
        const replies = [{ ok: false, error: 'stale' }, { ok: true }]
        const { call, given } = tools({
          read_lot: () => brief(input, quantities.shift()!),
          propose: () => replies.shift(),
        })
        await turn(input, call)
        assert.deepEqual(
          given('propose').map(({ proposal }) => named(proposal).values?.[0].ref),
          [quantityRef(SEALED), quantityRef('25')],
        )
      })

      test('is left out where the brief gives no values, and of an amendment', async () => {
        const without = tools()
        await turn(manifest(), without.call)
        const amended = manifest({ mode: 'identify', photo: true })
        const identify = tools({ read_lot: () => brief(amended, SEALED) })
        await turn(amended, identify.call)
        for (const { proposal } of [without, identify]) {
          assert.deepEqual(named(proposal()).fields, ['identity'])
          assert.notProperty(named(proposal()), 'values')
        }
      })
    })

    test('does not cite a photo whose image it was not given', async () => {
      const { call, proposal } = tools({
        fetch_evidence: () => ({ ok: true, pages: [PAGE], source: CITED }),
      })

      await turn(manifest({ photo: true }), call)

      assert.lengthOf(proposal().sources as unknown[], 1)
    })

    test('gives values in full mode, and only notes in gaps mode', async () => {
      const full = tools()
      await turn(manifest({ note: '😀'.repeat(70) }), full.call)
      assert.deepInclude(full.proposal().category, { name: '😀'.repeat(64) })

      const gaps = tools()
      await turn(manifest({ mode: 'gaps' }), gaps.call)
      assert.notProperty(gaps.proposal(), 'category')
      assert.notProperty(gaps.proposal(), 'description')
      assert.property(gaps.proposal(), 'notes')
    })

    test('identifies the item from what the note scripts, or says it could not', async () => {
      const identify = async (note: string) => {
        const { call, proposal } = tools()
        await turn(manifest({ mode: 'identify', note }), call)
        assert.strictEqual(proposal().schema_version, 'research-identity/1')
        return proposal()
      }

      const resolved = await identify('MPN=LM358N MAKER=Texas_Instruments ALIAS=H-12')
      assert.deepInclude(resolved, {
        resolution: 'resolved',
        mpn: 'LM358N',
        manufacturer: 'Texas Instruments',
      })
      assert.deepNestedInclude(resolved, {
        'aliases[0].value': 'H-12',
        'aliases[0].kind': 'house_number',
      })
      const bare = await identify('MPN=LM358N')
      assert.notProperty(bare, 'manufacturer')
      assert.notProperty(bare, 'aliases')
      const unresolved = await identify('A bag of chips')
      assert.deepInclude(unresolved, { resolution: 'unresolved' })
      assert.notProperty(unresolved, 'mpn')
    })

    test('works in the mode of the newest match item, once it has acknowledged it', async () => {
      const { call, calls, proposal } = tools({}, [
        matched(1, 'identify'),
        matched(2, 'gaps'),
        chat(3),
      ])

      await turn(manifest({ mode: 'full' }), call)

      assert.notProperty(proposal(), 'category')
      assert.strictEqual(proposal().schema_version, 'research/1')
      const acknowledged = calls.findIndex(({ args }) => args.after_seq === '2')
      assert.isBelow(
        acknowledged,
        calls.findIndex(({ name }) => name === 'propose'),
      )
      assert.isAtLeast(acknowledged, 0)
    })

    test('a later turn works in the mode its brief gives, not the one the session began in', async () => {
      const deciding = (mode: string) => ({
        ok: true,
        brief: {
          revision: '7',
          entries: [
            { kind: 'match', match: { outcome: { research: { stage: 'research', mode } } } },
          ],
          next_page_token: null,
        },
      })
      const later = tools({ read_lot: () => deciding('full') }, [chat(1)])
      await turn(manifest({ mode: 'identify' }), later.call, { resume: 'provider-1' })
      assert.strictEqual(later.proposal().schema_version, 'research/1')

      // While Match waits it gives none, so the session's own stands.
      const waiting = tools({ read_lot: () => deciding('waiting') }, [chat(1)])
      await turn(manifest({ mode: 'identify' }), waiting.call, { resume: 'provider-1' })
      assert.strictEqual(waiting.proposal().schema_version, 'research-identity/1')
    })

    test('a refused publication fails the turn', async () => {
      for (const mode of ['full', 'identify']) {
        const { call, names } = tools({ propose: () => ({ ok: false, error: 'stale' }) })

        await expect(turn(manifest({ mode }), call), mode).rejects.toMatchObject({
          code: 'synthetic_research_refused',
          toolError: 'stale',
        })
        assert.notInclude(names(), 'ask')
      }
    })
  })

  describe('Images', () => {
    const images = (photo = true) => manifest({ photo, stage: 'images' })

    test('proposes the whole first photo, as it was previewed', async () => {
      const { call, given, names } = tools()

      await turn(images(), call)

      const [{ crops }] = given('preview_images') as [{ crops: { recipe: unknown }[] }]
      const proposal = given('propose_images')[0]!.proposal as { images: unknown; sources: unknown }
      assert.deepEqual(proposal.images, [{ role: 'stock_image', recipe: crops[0]!.recipe }])
      assert.deepEqual(proposal.sources, [CITED])
      assert.deepNestedInclude(crops[0], {
        'recipe.source_digest': PHOTO.digest,
        'recipe.view.region': { x: 0, y: 0, width: 400, height: 200 },
      })
      assert.notInclude(names(), 'propose')
    })

    test('publishes nothing without a delivered photo, or without image tools', async () => {
      const none = tools()
      await turn(images(false), none.call)
      const unseen = tools({ fetch_evidence: () => ({ ok: true, pages: [PAGE], source: CITED }) })
      await turn(images(), unseen.call)
      const toolless = tools({ preview_images: () => ({ ok: false, error: 'tool_unavailable' }) })
      await turn(images(), toolless.call)

      for (const { names } of [none, unseen, toolless]) {
        assert.notInclude(names(), 'propose_images')
        assert.include(names(), 'ask', 'the turn goes on')
      }
    })

    test('a refused preview or publication fails the turn', async () => {
      const refused = () => ({ ok: false, error: 'validation_failed' })
      for (const [replies, code] of [
        [{ preview_images: refused }, 'synthetic_images_preview_refused'],
        [
          { preview_images: () => ({ ok: true, crops: [{ state: 'refused' }] }) },
          'synthetic_images_preview_refused',
        ],
        [{ propose_images: refused }, 'synthetic_images_refused'],
      ] as const) {
        await expect(turn(images(), tools(replies).call)).rejects.toMatchObject({ code })
      }
    })
  })

  describe('its question', () => {
    test('shows the middle of the photo it was given', async () => {
      const { call, given } = tools()

      await turn(manifest({ photo: true }), call)

      const question = given('ask')[0]!
      assert.isTrue(conforms('SessionAskArgsV2', question))
      assert.deepNestedInclude(question, {
        'figures[0].source.version_id': PHOTO.versionId,
        'figures[0].view.region': { x: 100, y: 50, width: 200, height: 100 },
      })
    })

    test('has no picture where the photo was refused or not delivered', async () => {
      for (const reply of [
        { ok: false, error: 'not_found' },
        { ok: true, pages: [PAGE], source: CITED },
      ]) {
        const { call, given } = tools({ fetch_evidence: () => reply })

        await turn(manifest({ photo: true }), call)

        assert.notProperty(given('ask')[0], 'figures')
      }
    })
  })

  describe('a lot group’s turn', () => {
    const lots = () =>
      [LOT, OTHER].map((lotId, index) => ({
        lotId,
        jobId: testId('2', index + 1),
        manifest: manifest({ lot: lotId, photo: true }),
      })) as unknown as NonNullable<SessionDriverContext['lots']>
    /** The tools of a group's session, whose every read gives a token to acknowledge it with. */
    const groupTools = (replies: Parameters<typeof tools>[0] = {}, inbox: Items = []) =>
      tools({
        read_inbox: ({ read_token }) => ({
          ok: true,
          items: read_token ? [] : inbox,
          read_token: 'token',
        }),
        ...replies,
      })
    const group = (call: ReturnType<typeof tools>['call'], resume?: string) =>
      turn(manifest(), call, { lots: lots(), resume })
    const proposals = (given: ReturnType<typeof tools>['given']) =>
      given('propose').map(({ proposal }) => proposal as Record<string, never>)

    test('works on each lot with only its own items, then acknowledges them all', async () => {
      const items = [chat(1, LOT), chat(1, OTHER), { ...chat(2), id: testId('7', 9) }]
      items[1]!.id = testId('7', 5)
      let read = 0
      const { call, given } = tools({
        read_inbox: () => ({ ok: true, items: read++ ? [] : items, read_token: `token ${read}` }),
      })

      await group(call)

      assert.deepEqual(given('status'), [
        { text: '2 lots: Read the brief at revision 7: 1 entries' },
      ])
      assert.deepEqual(
        proposals(given).map(({ relies_on, subject_id }) => [
          subject_id,
          (relies_on as { sources: { inbox_item_id?: string }[] }).sources.flatMap(
            ({ inbox_item_id }) => inbox_item_id ?? [],
          ),
        ]),
        [
          [LOT, [testId('7', 1)]],
          [OTHER, [testId('7', 5)]],
        ],
      )
      assert.sameMembers(
        given('fetch_evidence').map(({ lot_id }) => lot_id),
        [LOT, LOT, OTHER, OTHER],
      )
      assert.lengthOf(given('reply'), 3)
      assert.lengthOf(given('ask'), 2)
      assert.deepEqual(given('read_inbox'), [
        { after_seq: '0' },
        { after_seq: '0', read_token: 'token 1' },
      ])
    })

    test('reads every full page of its inbox before it works', async () => {
      const page = (from: number, count: number) =>
        Array.from({ length: count }, (_, index) => chat(from + index, LOT))
      const pages = [page(1, 20), page(21, 3), []]
      const { call, given } = tools({
        read_inbox: () => ({ ok: true, items: pages.shift()!, read_token: `left ${pages.length}` }),
      })

      await group(call)

      assert.lengthOf(given('reply'), 23)
      assert.deepEqual(
        given('read_inbox').map(({ read_token }) => read_token),
        [undefined, 'left 2', 'left 1'],
      )
    })

    test('a match item sets its own lot’s mode alone, once acknowledged', async () => {
      let read = 0
      const { call, calls, given } = tools({
        read_inbox: () => ({
          ok: true,
          items: read++ ? [] : [matched(1, 'gaps', OTHER)],
          read_token: `token ${read}`,
        }),
      })

      await group(call)

      const [first, second] = proposals(given)
      assert.property(first, 'category')
      assert.notProperty(second, 'category')
      assert.isBelow(
        calls.findIndex(({ args }) => args.read_token === 'token 1'),
        calls.findIndex(({ name }) => name === 'propose'),
      )
    })

    test('a lot that has left gets no more work', async () => {
      const left = {
        id: testId('7', 1),
        seq: '1',
        kind: 'revision',
        payload: { changes: [{ kind: 'lot_left', lot_id: LOT, why: 'released' }] },
      }
      const { call, given } = groupTools({}, [left])

      await group(call)

      assert.deepEqual(given('read_inbox').at(-1), { after_seq: '0', read_token: 'token' })

      assert.deepEqual(
        proposals(given).map(({ subject_id }) => subject_id),
        [OTHER],
      )
    })

    describe('whose lot’s identity changed', () => {
      const told = (n: number, lot_id: string | undefined, changes: object[]) => ({
        id: testId('7', n),
        seq: String(n),
        kind: 'revision',
        payload: { changes },
        ...(lot_id ? { lot_id } : {}),
      })
      const hold = told(1, undefined, [{ kind: 'identity_hold', lot_id: LOT }])

      test('does nothing more for a held lot, and works on the other', async () => {
        const { call, given } = groupTools({}, [hold])

        await group(call)

        for (const calls of [proposals(given), given('ask')]) {
          assert.deepEqual(
            calls.map(({ subject_id }) => subject_id),
            [OTHER],
          )
        }
      })

      test('publishes again once told what the lot is now, and closes one question it is asked about', async () => {
        const questions = [5, 6].map((n) => ({
          kind: 'open_question',
          lot_id: LOT,
          question_id: testId('5', n),
        }))
        const decision = told(2, LOT, [
          { kind: 'identity', lot_id: LOT, from: '1', to: '2', fields: ['mpn'] },
          ...questions,
        ])
        const { call, given } = groupTools({}, [hold, decision])

        await group(call)

        assert.sameMembers(
          proposals(given).map(({ subject_id }) => subject_id),
          [LOT, OTHER],
        )
        assert.deepEqual(given('close_question'), [
          { question_id: testId('5', 5), reason: 'redundant' },
        ])
      })
    })

    describe('told what its lot’s identity is now, with an output to decide on', () => {
      const decided = (proposal_kind: string): Items => [
        {
          id: testId('7', 1),
          seq: '1',
          kind: 'revision',
          payload: {
            changes: [
              { kind: 'identity', lot_id: LOT, from: '1', to: '2', fields: ['mpn'] },
              { kind: 'proposal', proposal_id: testId('b', 1), proposal_kind, state: 'stale' },
            ],
          },
        },
      ]
      const resumed = { resume: 'provider-1' }

      test('Images keeps it whole, and draws nothing', async () => {
        const { call, given, names } = tools({}, decided('images/1'))
        await turn(manifest({ stage: 'images', photo: true }), call, resumed)
        assert.deepEqual(given('keep_output'), [{ proposal_id: testId('b', 1) }])
        assert.notInclude(names(), 'propose_images')
      })

      test('Research keeps it with one field patched', async () => {
        const { call, given, names } = tools({}, decided('research/1'))
        await turn(manifest(), call, resumed)
        const [kept] = given('keep_output')
        assert.isTrue(conforms('SessionKeepOutputArgs', kept))
        assert.deepNestedInclude(kept, { 'patch[0].path': ['summary'] })
        assert.notInclude(names(), 'propose')
      })

      test('it publishes anew in another mode, or when something else changed', async () => {
        const stale = tools(
          { keep_output: () => ({ ok: false, error: 'stale' }) },
          decided('research/1'),
        )
        await turn(manifest(), stale.call, resumed)
        const gaps = tools({}, decided('research/1'))
        await turn(manifest({ mode: 'gaps' }), gaps.call, resumed)
        for (const { given } of [stale, gaps]) {
          assert.lengthOf(given('propose'), 1)
        }
        assert.isEmpty(gaps.given('keep_output'))
      })

      test('any other refusal of a keep fails the turn', async () => {
        const { call } = tools(
          { keep_output: () => ({ ok: false, error: 'validation_failed' }) },
          decided('research/1'),
        )
        await expect(turn(manifest(), call, resumed)).rejects.toMatchObject({
          code: 'synthetic_keep_refused',
        })
      })
    })

    // TODO(#1692): a real brief gives the quantity, so `stale` is retried once first.
    test('a lot now held, or gone since the read, is passed over; other refusals fail', async () => {
      const refuse = (error: string, scope: SyntheticResult) => {
        let published = false
        return groupTools({
          propose: ({ proposal }) => {
            published = true
            return (proposal as { subject_id: string }).subject_id === LOT
              ? { ok: false, error }
              : undefined
          },
          read_lot: () => (published ? scope : undefined),
        })
      }
      const gone = { ok: false, error: 'tool_not_allowed' }
      const here = { ok: true, brief: { revision: '7', entries: [], next_page_token: null } }

      for (const [error, scope] of [
        ['stale', here],
        ['validation_failed', gone],
        ['capability_refused', gone],
      ] as const) {
        const { call, given } = refuse(error, scope)
        await group(call)
        assert.lengthOf(proposals(given), 2, error)
      }
      for (const [error, scope] of [
        ['validation_failed', here],
        ['capability_refused', { ok: false, error: 'stale' }],
        ['processing_failed', gone],
      ] as const) {
        const { call, given } = refuse(error, scope)
        await expect(group(call), error).rejects.toMatchObject({ toolError: error })
        assert.lengthOf(proposals(given), 1, error)
      }
    })

    test('a later turn says so, and asks nothing', async () => {
      const { call, given, names } = groupTools()

      await group(call, 'provider-1')

      assert.deepEqual(given('status'), [{ text: 'Reading new inbox items' }])
      assert.notInclude(names(), 'ask')
    })
  })
})
