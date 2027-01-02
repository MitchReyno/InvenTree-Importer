import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchKeyDto,
  ExamineIdentityV2Dto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'
import { validate } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  captureLot,
  captureSnapshot,
  examineIdentity,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { validatePartSpec } from '#/capture/part-spec.ts'
import { sha256 } from '#/digest.ts'
import { amendmentKind, searchKeysOf, withAmendment } from '#/processing/match/identity.service.ts'
import {
  confirmsMergedIdentity,
  correctedIdentity,
  correctionStands,
  examineSearch,
  recordIdentityCorrections,
} from '#/processing/match/correction.service.ts'
import { followCorrections, identityNow } from '#/processing/match/identity-now.service.ts'
import { operatorLot, searchable } from '#/processing/match/keys.ts'
import * as operatorIdentity from '#/processing/match/operator-identity.service.ts'
import {
  decodeIdentity,
  keysDigest,
  operatorKeysOf,
  requestSearch,
  type MatchRequest,
  type MatchRow,
  type SearchInput,
} from '#/processing/match/state.service.ts'
import { addsStockTo } from '#/processing/match/choice.service.ts'
import { examinedLotMatch, type Finds } from './examined-lot-match.ts'
import { LOT, matchRow, UNBOUND } from './match-results.ts'

type Part = CaptureSnapshotDto['parts'][number]
type Spec = Extract<Part['choice'], { mode: 'create' }>['spec']

const TARGET = testId('d', 1)
const CREATED_AT = '2026-11-02T00:00:00.000Z'
const observed = <M extends 'company' | 'category' | 'part'>(at: number, model: M, pk: string) => ({
  observation_id: testId('8', at),
  target_context_id: TARGET,
  model,
  pk,
})
/** Records of InvenTree the lot's drafts name, each as its observation in the batch has it. */
const MAKERS = ['Yageo', 'National Instruments'].map((label, at) => ({
  label,
  reference: observed(at + 1, 'company', String(61 + at)),
  mapping: { kind: 'company' as const, manufacturer: true, supplier: false },
}))
const SHOP = {
  label: 'Shop',
  reference: observed(5, 'company', '9'),
  mapping: { kind: 'company' as const, manufacturer: false, supplier: true },
}
const CATEGORY = {
  label: 'Resistors',
  reference: observed(6, 'category', '81'),
  mapping: { kind: 'category' as const },
}
/** What Examine read the lot's marking from: its identity names an active observation of the lot. */
const MARKING: CaptureSnapshotDto['evidence_observations'][number] = {
  id: examineIdentity().markings[0]!.observation_id,
  evidence_version_id: testId('7', 1),
  page: 1,
  region: {
    kind: 'pixels',
    ...{ x: 0, y: 0, width: 10, height: 10, source_width: 100, source_height: 100 },
  },
  readings: { markings: ['1N4148'], confidence: 'high' },
  visible_count: 1,
  status: 'active',
  supersedes_observation_id: null,
  origin: 'agent',
  agent_session_id: TEST_IDS.session,
  operator_edited: false,
  revision: '1',
  lot_id: LOT,
  suggested_lot_ids: [],
}
const EXAMINED_LOT = { evidence_observation_ids: [MARKING.id] }
const PART = { label: 'RES-0144', reference: observed(7, 'part', '144') }
const [source] = examineIdentity().sources
const examinedBy = examineIdentity().candidates[0]!.sources

/** What an operator's draft gives: an MPN by InvenTree's `from`, or by a maker drafted `by` name. */
export type Draft = {
  name?: string | undefined
  mpn?: string | undefined
  from?: 'Yageo' | 'National Instruments' | undefined
  by?: string | undefined
  sku?: string | undefined
}

/** What Research reads on the lot. */
export type Reading = {
  /** None when it names the maker alone. */
  mpn?: string | undefined
  maker: string
  ipn?: string | undefined
  alias?: string | undefined
}

/** How an edit says what the lot is: by starting a Part for it, or by changing its draft. */
type Said = 'started' | 'edited' | false

/** The rules a lot of the operator's follows, which a comparison can take from elsewhere. */
export type Rules = Pick<
  typeof operatorIdentity,
  'judgedFields' | 'mergedIdentityOf' | 'operatorIdentity' | 'operatorKeysNow'
> & { operatorKeysOf: typeof operatorKeysOf; requestSearch: typeof requestSearch }

/**
 * One lot the operator added, as Capture, Match's row and its requests keep it, with the real
 * rules and search requests over them. Searches find nothing here, whether InvenTree has a Part
 * being the PostgreSQL tests' part, but for a lot Examine identifies now (`examinedLotMatch`).
 */
export function operatorLotStore(
  rules: Rules = { ...operatorIdentity, operatorKeysOf, requestSearch },
  /** Whether the lot has photos Examine identifies it from, until they leave. */
  examined?: 'now',
) {
  const byExamine = examined === 'now'
  let photos = byExamine
  /** How often its photos left or came back, which each give its observations a new version. */
  let moves = 0
  /** Examine's latest identity of the lot, by proposal. */
  let stable: string | undefined
  const requests: (MatchRequest & { core_keys?: MatchKeyDto[] })[] = []
  /** Each request as it was written, which is what a read of it gives. */
  const written = new Map<MatchRequest, Buffer>()
  const proposals = new Map<string, ResearchIdentityV1Dto | ExamineIdentityV2Dto>()
  const stale = new Set<string>()
  /** Every saved value of each draft, as `capture_selection` keeps them. */
  const versions = new Map<string, Part['choice'][]>()
  const makers = new Map<string, string>()
  let parts: Part[] = []
  let part: string | null = null
  /** The identifiers each draft was confirmed with as the lot's own (`processing_match_own_part`). */
  const own = new Map<string, string>()
  let row: MatchRow | undefined
  /** What the New Part decision in force is pinned to, as `outcomePinned` compares it. */
  let decidedFor: string | undefined

  /** The latest search when the open question was asked. */
  let askedAt = 0n
  /** Whether the decision in force has Research skip the lot, as the gate then refuses it. */
  let skipsResearch = false

  const sealed = (request: MatchRequest | undefined) =>
    request ? [{ request_bytes: written.get(request)! }] : []

  const addPart = (choice: Part['choice'] = { mode: 'unset' }) => {
    skipsResearch = false
    part = testId('9', parts.length + 1)
    const label = `Part ${parts.length + 1}`
    parts = [...parts, { id: part, label, revision: '1', choice } as Part]
    versions.set(part, [choice])
  }

  const choose = (choice: Part['choice']) => {
    parts = parts.map((item) => (item.id === part ? { ...item, choice } : item))
    versions.get(part!)!.push(choice)
  }

  const build = () =>
    captureSnapshot({
      revision: '2',
      parts,
      lots: [
        captureLot({
          ...{ id: LOT, part_subject_id: part },
          ...(photos ? { ...EXAMINED_LOT, observation_set_version: `${moves + 1}` } : {}),
        }),
      ],
      evidence_observations: photos ? [MARKING] : [],
      catalogue_drafts: [...makers].map(([name, draft_id]) => ({
        draft_id,
        kind: 'manufacturer',
        value: { name },
        version: '1',
        actor_id: testId('e', 1),
        created_at: CREATED_AT,
      })) as unknown as CaptureSnapshotDto['catalogue_drafts'],
      observations: [...MAKERS, SHOP, CATEGORY, PART].map(
        ({ reference: { observation_id, ...rest }, ...shown }) => ({
          id: observation_id,
          observed_at: CREATED_AT,
          ...rest,
          ...shown,
        }),
      ),
    })

  /** Built once for each content: checking a snapshot is a large part of a step. */
  const snapshot = () => {
    const content = JSON.stringify([parts, part, [...makers], photos, moves])
    const shown = snapshots.get(content) ?? build()
    snapshots.set(content, shown)
    return shown
  }

  /** `processing_match_binding` (migration 0054). */
  const binding = (): MatchBindingDto => {
    const choice = parts.find(({ id }) => id === part)?.choice
    const spec = choice?.mode === 'create' ? choice.spec : undefined
    if (photos && part && spec && own.get(part) === identifiersOf(spec)) {
      return UNBOUND
    }
    return {
      part_subject_id: part,
      part_pk: choice?.mode === 'set' ? choice.value.pk : null,
      operator: !photos,
      draft: spec && !photos ? sha256(canonicalRecord(named(spec))).toString('hex') : null,
    }
  }

  const match = examinedLotMatch({
    row: () => row!,
    change: (fields) => {
      row = { ...row!, ...fields }
    },
    ...{ requests, binding, partPk: PART.reference.pk },
    current: () => {
      const identity = decodeIdentity(row!)
      const base = identity.kind === 'examine' ? [identity.proposal_id] : []
      return ![...base, ...(identity.amendments ?? [])].some((id) => stale.has(id))
    },
  })
  const pending = () => byExamine && row !== undefined && match.pending()

  const { pool } = fakePool([
    { match: /^select .* from "processing_match"/, reply: () => (row ? [Object.values(row)] : []) },
    {
      match: 'SELECT public.processing_match_binding($1)',
      reply: () => [{ binding: binding() }],
    },
    {
      match: /^select .* from "processing_match_outcome"/,
      reply: () => {
        const outcome = byExamine ? match.outcomeRow() : undefined
        return outcome ? [Object.values(outcome)] : []
      },
    },
    // `selectStableLotIdentity`
    {
      match: "AND j.stage='examine' AND j.batch_id=$1",
      reply: () => (stable && !stale.has(stable) ? [{ id: stable }] : []),
    },
    // `selectDraftVersions`
    {
      match: 'FROM public.capture_selection',
      reply: ([, id]) =>
        versions.get(String(id))!.flatMap((choice) => {
          if (choice.mode !== 'create') {
            return []
          }
          const { name, manufacturer, supplier } = choice.spec
          return [{ name, mpn: manufacturer?.mpn ?? null, sku: supplier?.sku ?? null }]
        }),
    },
    // `selectProposalValueBytes`, and `tellStaleAmendments`' read of what was dropped
    {
      match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
      reply: ([id]) => [{ value_bytes: Buffer.from(canonicalRecord(proposals.get(String(id))!)) }],
    },
    // `selectFailingProposals`
    {
      match: /\$1::uuid.*\$2::uuid\[\]/s,
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => stale.has(id)).map((id) => ({ root: id, id })),
    },
    // `selectReliesOnMovedOutcome`: no amendment relies on another lot's outcome
    { match: 'AS moved', reply: () => [{ moved: false }] },
    // `selectHeldLots`: no session works on the lot
    { match: 'g.lineage_id AS group_lineage', reply: () => [] },
    // `upsertMatchSearching`: the generation goes up by one, and the binding is Capture's.
    {
      match: 'INSERT INTO public.processing_match\n',
      reply: ([, , identity, revision, digest]) => {
        const searchGeneration = (row?.searchGeneration ?? 0n) + 1n
        row = matchRow(JSON.parse(String(identity)) as MatchIdentityDto, {
          binding: binding(),
          state: row?.state ?? 'searching',
          searchGeneration,
          settledGeneration: row?.settledGeneration ?? 0n,
          identityRevision: BigInt(String(revision)),
          identityContentDigest: digest as Buffer,
        })
        return [{ generation: String(searchGeneration) }]
      },
    },
    // `insertSearch`
    {
      match: /^insert into "processing_match_search"/,
      reply: (values) => {
        const bytes = values.find((value) => String(value).startsWith('{')) as Buffer
        const request = JSON.parse(String(bytes)) as MatchRequest
        requests.push(request)
        written.set(request, bytes)
        return []
      },
    },
    // `selectKeysDigest`
    {
      match: 'SELECT keys_digest FROM public.processing_match_search',
      reply: ([, generation]) =>
        requests
          .filter((item) => item.generation === String(generation))
          .map(({ keys, core_keys }) => ({ keys_digest: keysDigest(core_keys ?? keys) })),
    },
    // `selectRequestBytes`
    {
      match: 'WHERE lot_id=$1 AND generation=$2',
      reply: ([, generation]) => sealed(requests.find((item) => item.generation === generation)),
    },
    // `selectRequestOf`: the latest for this identity that says what its own keys are
    {
      match: "(request.value->'identity')-'notes'-'amendments'=$2::jsonb",
      reply: ([, wanted]) => {
        const searched = canonicalRecord(JSON.parse(String(wanted)))
        return sealed(
          requests.findLast(({ identity, operator_keys }) => {
            const { notes: _notes, amendments, ...rest } = identity
            return (
              (!amendments || operator_keys !== undefined) && canonicalRecord(rest) === searched
            )
          }),
        )
      },
    },
    // `staleReasons`
    {
      match: 'FROM public.processing_proposal_stale',
      reply: () => [...stale].map((id) => ({ id, reason: 'answer_received' })),
    },
    // `restingOnRemoved`: no evidence was deleted
    { match: 'from "media_evidence_removal"', reply: () => [] },
    // `batchRevision`
    {
      match: 'SELECT revision::text AS revision FROM public.capture_batch',
      reply: () => [{ revision: '2' }],
    },
    // `researchJobOfLot` and `leadJobOfBatch`: no session is left to tell about a dropped amendment
    { match: 'FROM public.processing_job', reply: () => [] },
  ])
  const client = pool as unknown as PoolClient

  const request = async (
    identity: MatchIdentityDto,
    keys: readonly MatchKeyDto[],
    operatorKeys?: readonly MatchKeyDto[],
    reason: MatchRequest['reason'] = 'operator',
  ) => {
    await rules.requestSearch(client, {
      batchId: testId('c', 2),
      lotId: LOT,
      identity,
      ...(await searchKeysOf(client, identity, keys)),
      operatorKeys,
      reason,
    })
  }

  /**
   * As an edit of Capture and then the sweep do for a lot Examine identified: what the operator
   * says of its identity makes Examine's stale (`tellPartChoice`, and `fieldsSuperseded` for a
   * move), the edit's hooks follow it, and the sweep searches what has drifted or gone stale.
   * Review starts a Part for a lot on none (`start_part`), which can be the lot's own.
   */
  const followExamine = async (said: Said = false) => {
    const before = row!.searchGeneration
    const capture = snapshot()
    const lot = capture.lots[0]!
    const confirms = said && (await confirmsMergedIdentity(client, capture, lot))
    if (said && stable && !confirms) {
      stale.add(stable)
    }
    // `recordOwnParts`
    const choice = parts.find(({ id }) => id === part)?.choice
    if (said === 'started' && confirms && part && choice?.mode === 'create') {
      own.set(part, identifiersOf(choice.spec))
    }
    if (operatorLot(lot)) {
      const keys = await rules.operatorKeysNow(client, capture, lot, row)
      const next = await rules.operatorIdentity(client, row, keys)
      if (next.changed) {
        const searched = await searchKeysOf(client, next.identity, keys)
        await searchNow({ ...next, ...searched }, 'operator')
      }
    }
    await recordIdentityCorrections(client, capture)
    await followCorrections(client, capture)
    await sweep()
    return row!.searchGeneration !== before
  }

  /** As `requestNow` does: a lot whose photos left keeps an add stock decision in force. */
  const searchNow = async (
    { identity, keys, coreKeys, operatorKeys }: Omit<SearchInput, 'batchId' | 'lotId' | 'reason'>,
    reason: SearchInput['reason'],
  ) => {
    const pk = photos ? null : binding().part_pk
    const chosen =
      pk !== null && decodeIdentity(row!).kind === 'examine' && addsStockTo(match.standing(), pk)
    await rules.requestSearch(client, {
      ...{ batchId: testId('c', 2), lotId: LOT, reason: chosen ? 'operator_choice' : reason },
      ...{ identity, keys, coreKeys, operatorKeys },
      ...(chosen ? { chosenPartPk: pk } : {}),
    })
    if (chosen) {
      match.choose()
    }
  }

  /** As `requestBatchSearches` does. Gives whether it searched. */
  const sweep = async () => {
    if (pending()) {
      return false
    }
    const identity = decodeIdentity(row!)
    const drifted = canonicalRecord(row!.binding) !== canonicalRecord(binding())
    if (!drifted && !(identity.amendments ?? []).some((id) => stale.has(id))) {
      return false
    }
    return searchAgain('operator')
  }

  /** Whether there is an identity to search with now, as `checkMatches` also asks. */
  const searchAgain = async (reason: 'operator' | 'check_again') => {
    const now = await identityNow(client, snapshot(), LOT, row)
    if (!now || (now.identity.kind === 'examine' && stale.has(now.identity.proposal_id))) {
      return false
    }
    await searchNow(now, reason)
    return true
  }

  /** As `afterEdit` and then the sweep do: searches again when the identity or binding changed. */
  const follow = async (said: Said = false) => {
    if (byExamine) {
      return followExamine(said)
    }
    const capture = snapshot()
    const keys = await rules.operatorKeysNow(client, capture, capture.lots[0]!, row)
    const next = await rules.operatorIdentity(client, row, keys)
    const rebound = canonicalRecord(row?.binding ?? null) !== canonicalRecord(binding())
    if (next.changed || rebound) {
      await request(next.identity, keys, next.operatorKeys)
    }
    return next.changed || rebound
  }

  /** What follows an event that is no edit of Capture: the sweep alone, for Examine's lot. */
  const after = async () => {
    await (byExamine ? sweep() : follow())
  }

  /** `bindTarget`: a lot already on that Part stays there, and the batch's Part for it is used again. */
  const ontoExisting = () => {
    const existing = parts.find(({ choice }) => choice.mode === 'set')
    if (existing) {
      part = existing.id
      skipsResearch = false
    } else {
      addPart({ mode: 'set', value: PART.reference } as Part['choice'])
    }
  }

  /** The operator decides the lot is the Part InvenTree has. Gives whether Match refused it. */
  const ontoPart = async (decision: 'add_stock' | 'fill_gaps') => {
    if (byExamine) {
      match.decideAgain()
      if (!match.offers(decision)) {
        return 'refused' as const
      }
    }
    ontoExisting()
    row = { ...row!, binding: binding(), ...(byExamine ? {} : { state: 'decided' }) }
    decidedFor = undefined
    if (byExamine) {
      match.decide(decision)
    }
    await after()
    return undefined
  }

  const latestKeys = () => {
    const { core_keys, keys } = requests.at(-1)!
    return core_keys ?? keys
  }

  const pins = () => `${row!.identityRevision} ${keysDigest(latestKeys()).toString('hex')}`

  const store = {
    follow,
    /** Match's sweep alone, with no edit. */
    sweep,
    /** Gives the draft these values, or clears it. */
    draft: async (given: Draft | undefined) => {
      const { by } = given ?? {}
      if (by && !makers.has(by)) {
        makers.set(by, testId('7', 100 + makers.size))
      }
      const maker = by
        ? { draft_id: makers.get(by)!, kind: 'manufacturer' as const }
        : MAKERS.find(({ label }) => label === (given?.from ?? 'Yageo'))!.reference
      // `start_part`: a lot on no Part gets a draft of its own.
      const starts = byExamine && part === null
      if (starts) {
        addPart()
      }
      const was = identifies(parts.find(({ id }) => id === part)!.choice)
      choose(
        given
          ? {
              mode: 'create',
              spec: {
                name: given.name ?? 'A resistor',
                category: CATEGORY.reference,
                parameters: [],
                manufacturer: given.mpn ? { company: maker, mpn: given.mpn } : null,
                supplier: given.sku ? { company: SHOP.reference, sku: given.sku } : null,
                tags: [],
              } as unknown as Spec,
            }
          : { mode: 'unset' },
      )
      // As Capture checks each edit before it saves it.
      const { parts: saved, observations, catalogue_drafts } = snapshot()
      const { choice } = saved.find(({ id }) => id === part)!
      if (choice.mode === 'create') {
        validatePartSpec(choice.spec, TARGET, observations, catalogue_drafts)
      }
      const says = starts || identifies(choice) !== was
      const how = starts ? 'started' : 'edited'
      await follow(says && how)
    },
    /** The operator moves the lot to an empty draft of their own. */
    move: async () => {
      addPart()
      if (stable) {
        stale.add(stable)
      }
      await follow()
    },
    /** The operator puts the lot back on the draft that is its own. Gives whether it has one. */
    back: async () => {
      const [draft] = own.keys()
      if (!draft || draft === part) {
        return false
      }
      part = draft
      if (stable) {
        stale.add(stable)
      }
      await follow()
      return true
    },
    /** The Part the lot is on. */
    on: () => part,
    /** The operator takes the lot off its Part. */
    unlink: async () => {
      part = null
      if (stable) {
        stale.add(stable)
      }
      await follow()
    },
    /** Its photos leave for another lot, or come back: an edit (`moveRegion`, `lotRegrouped`). */
    photos: async (here: boolean) => {
      photos = here
      moves += 1
      if (stable) {
        stale.add(stable)
      }
      await followExamine()
    },
    hasPhotos: () => photos,
    /** Whether a question of Match's own search takes an answer, and offers the Part the lot is on. */
    offersItsPart: () => match.asksOfAmendment() || !match.asks() || match.offers('add_stock'),
    /** The decision in force once its search settles, if any, with its Part and Images' work. */
    decision: () => {
      const standing = match.standing()
      const basis = standing?.outcome.basis
      return basis?.kind === 'decision'
        ? {
            ...{ decision: basis.decision, partPk: standing!.targetPartPk },
            images: standing!.outcome.images.mode,
          }
        : undefined
    },
    /** Whether a search yet to settle could find the lot's Part inactive without the operator knowing. */
    mayLearnInactive: () => match.pending() && !match.tookInactive(),
    /** As `onLeadIdentity` does: Examine identifies the lot, unless a correction of it stands. */
    examine: async (mpn: string, manufacturer = 'Yageo', alias?: string) => {
      const read = examineIdentity({
        subject_id: LOT,
        relies_on: {
          fields: ['identity'],
          sources: [source!, { kind: 'observation_set', lot_id: LOT, version: `${moves + 1}` }],
        },
        ...(alias
          ? {
              candidates: [],
              maker: {
                ...{ name: manufacturer, method: 'text' as const },
                ...{ confidence: 'high' as const, sources: examinedBy },
              },
              match_notes: [
                {
                  ...{ kind: 'alias' as const, text: 'Printed beside the maker.' },
                  key: { kind: 'mpn' as const, value: alias },
                },
              ],
            }
          : {
              candidates: [{ mpn, manufacturer, confidence: 'high' as const, sources: examinedBy }],
            }),
      })
      // `identicalIdentity`: the same words as the current identity's publish nothing.
      const current = stable && !stale.has(stable) ? proposals.get(stable) : undefined
      if (current && canonicalRecord(current) === canonicalRecord(read)) {
        return
      }
      if (stable) {
        stale.add(stable)
      }
      stable = testId('b', proposals.size + 1)
      proposals.set(stable, read)
      // `leadSearch`
      const capture = snapshot()
      const lot = capture.lots[0]!
      const identity = { kind: 'examine' as const, proposal_id: stable }
      const next = (await correctionStands(client, capture, lot, row))
        ? await correctedIdentity(client, capture, lot, row!)
        : await examineSearch(client, capture, lot, identity)
      const reason = next.identity.kind === 'examine' ? 'examine' : 'operator'
      await rules.requestSearch(client, {
        ...{ batchId: testId('c', 2), lotId: LOT, reason },
        ...{ identity: next.identity, keys: next.keys, coreKeys: next.coreKeys },
        operatorKeys: 'operatorKeys' in next ? next.operatorKeys : undefined,
      })
    },
    /** As `recordDecision` does for New Part: from an existing Part, it makes an empty draft. */
    newPart: async () => {
      if (byExamine) {
        match.decideAgain()
        if (!match.offers('new_part')) {
          return 'refused' as const
        }
      }
      if (part === null || binding().part_pk !== null) {
        addPart()
        row = { ...row!, binding: binding() }
      }
      if (byExamine) {
        match.decide('new_part')
      } else {
        row = { ...row!, state: 'decided' }
        decidedFor = pins()
      }
      await after()
      return undefined
    },
    addStock: async () => {
      const taken = await ontoPart('add_stock')
      skipsResearch = true
      return taken
    },
    /** The operator answers Already imported, which leaves the lot where it is. */
    leaveOut: async () => {
      match.decideAgain()
      if (!match.offers('already_imported')) {
        return 'refused' as const
      }
      match.decide('already_imported')
      await after()
      return undefined
    },
    leftOut: match.leftOut,
    /** InvenTree's Part lacks a datasheet, which Research then looks for. */
    fillGaps: () => ontoPart('fill_gaps'),
    /** As `applyAmendment` does: one that names another part is asked about, and never merged. */
    research: async ({ mpn, maker, ipn, alias }: Reading) => {
      // `refuseHeldLot` and `matchGate`
      if (byExamine ? !match.amends() : skipsResearch || row!.state === 'question') {
        return { outcome: 'refused' as const }
      }
      const evidence = { confidence: 'high' as const, sources: [source!] }
      const aliases = [
        ...(ipn ? [{ value: ipn, kind: 'ipn' as const, ...evidence }] : []),
        ...(alias ? [{ value: alias, kind: 'cross_reference' as const, ...evidence }] : []),
      ]
      const value: ResearchIdentityV1Dto = {
        schema_version: 'research-identity/1',
        subject_id: LOT,
        summary: 'Read the marking.',
        sources: [source!],
        // The markings alone: one that relies on the identity goes stale when the operator edits it.
        relies_on: { fields: ['markings'], sources: [source!] },
        resolution: 'resolved',
        ...(mpn ? { mpn, mpn_evidence: evidence } : {}),
        ...{ manufacturer: maker, manufacturer_evidence: evidence },
        ...(aliases.length ? { aliases } : {}),
      }
      validate('ResearchIdentityV1', value)
      const kind = amendmentKind(await rules.judgedFields(client, snapshot(), row!), value)
      if (kind === 'replacing' && byExamine) {
        const known = decodeIdentity(row!)
        const keys = await rules.operatorKeysOf(client, LOT, known)
        await request(known, keys, undefined, 'amendment_question')
        match.askOfAmendment('conflict')
        await after()
        return { outcome: 'asks' as const }
      }
      if (kind === 'replacing') {
        row = { ...row!, state: 'question' }
        askedAt = row.searchGeneration
        return { outcome: 'asks' as const }
      }
      const id = testId('b', proposals.size + 1)
      proposals.set(id, value)
      const identity = decodeIdentity(row!)
      const given = await rules.operatorKeysOf(client, LOT, identity)
      await request(withAmendment(identity, id), given, undefined, 'amendment')
      match.amended()
      return { outcome: 'merges' as const, id }
    },
    goesStale: async (id: string) => {
      stale.add(id)
      await after()
    },
    /**
     * As `nextStep` has it for a search since the question that finds nothing: it closes the
     * question, unless there was nothing to search with and no decision stands.
     */
    settle: async (finds: Finds = 'nothing') => {
      if (byExamine) {
        match.settle(finds)
      } else if (row!.state === 'question' && row!.searchGeneration > askedAt) {
        const asks = !searchable(requests.at(-1)!.keys) && decidedFor !== pins()
        row = { ...row!, state: asks ? 'question' : 'clear' }
        askedAt = row.searchGeneration
      }
      await after()
    },
    /** Check again, which an amendment's question refuses while it takes an answer. */
    check: async () => {
      if (byExamine && match.asksOfAmendment() && match.asks()) {
        return 'refused' as const
      }
      return (await searchAgain('check_again')) ? ('searched' as const) : ('nothing' as const)
    },
    /** Whether the lot has an open question that takes an answer now. */
    asks: match.asks,
    /**
     * Whether something moves the lot on: a search, its question, a decision or clear search in
     * force, or Examine, which reads again a lot whose identity an edit made stale.
     */
    goesOn: () => {
      const identity = decodeIdentity(row!)
      const examines = photos && identity.kind === 'examine' && stale.has(identity.proposal_id)
      return pending() || examines || (match.asked() ? match.asks() : match.stands())
    },
    identity: () => decodeIdentity(row!),
    keys: () => requests.at(-1)!.keys,
    onExistingPart: () => binding().part_pk !== null,
    /** What Match holds as the operator's own, but for a name. */
    own: async () =>
      (await rules.operatorKeysOf(client, LOT, decodeIdentity(row!))).flatMap((key) => {
        if (key.kind === 'sku') {
          return [key.sku]
        }
        return key.kind === 'mpn' && key.manufacturer ? [`${key.manufacturer} ${key.mpn}`] : []
      }),
    /** The MPN and maker the lot's merged identity has, whoever gave them. */
    part: async () => {
      const identity = decodeIdentity(row!)
      const own = await rules.operatorKeysOf(client, LOT, identity)
      const fields = await rules.mergedIdentityOf(client, row!, identity, own, snapshot())
      const value = (name: string) => fields.find(({ field }) => field === name)?.value
      return { mpn: value('mpn'), maker: value('manufacturer') }
    },
    amendments: () => decodeIdentity(row!).amendments ?? [],
    /** Whether one went stale during a search, which the next edit or sweep leaves out. */
    isStale: (id: string) => stale.has(id),
    hasStale: () => (decodeIdentity(row!).amendments ?? []).some((id) => stale.has(id)),
    /** Whether the New Part decision is for the lot's identity and keys now. */
    stands: () => decidedFor === pins(),
  }
  return {
    ...store,
    /** An operator's lot with this MPN, added to an existing Part, then decided as New Part. */
    start: async (mpn: string) => {
      addPart()
      await store.draft({ mpn })
      await store.addStock()
      await store.newPart()
    },
  }
}

const snapshots = new Map<string, CaptureSnapshotDto>()

/** `identifyingChoice`: what of a draft says which Part it is. Its name does only alone. */
const identifies = (choice: Part['choice']) => {
  if (choice.mode !== 'create') {
    return choice.mode
  }
  const { name, manufacturer, supplier } = choice.spec
  return canonicalRecord({
    ...{ manufacturer, supplier },
    name: manufacturer || supplier ? null : name,
  })
}

/** `processing_match_part_identifiers`: what a draft confirms, but for its name. */
const identifiersOf = (spec: Spec) => {
  const { name: _name, ...identifiers } = named(spec)
  return canonicalRecord(identifiers)
}

/** What of a draft its binding follows. */
const named = ({ name, manufacturer, supplier }: Spec) => {
  const pk = (chosen: object | undefined) => (chosen && 'pk' in chosen ? chosen.pk : null)
  return {
    name,
    mpn: manufacturer?.mpn ?? null,
    manufacturer_pk: pk(manufacturer?.company),
    sku: supplier?.sku ?? null,
    supplier_pk: pk(supplier?.company),
  }
}
