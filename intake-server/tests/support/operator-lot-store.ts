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
  AGENT_LOT,
  captureLot,
  captureSnapshot,
  examineIdentity,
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
import { searchable } from '#/processing/match/keys.ts'
import * as operatorIdentity from '#/processing/match/operator-identity.service.ts'
import {
  decodeIdentity,
  keysDigest,
  operatorKeysOf,
  requestSearch,
  type MatchRequest,
  type MatchRow,
} from '#/processing/match/state.service.ts'
import { LOT, matchRow } from './match-results.ts'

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

/** The rules a lot of the operator's follows, which a comparison can take from elsewhere. */
export type Rules = Pick<
  typeof operatorIdentity,
  'judgedFields' | 'mergedIdentityOf' | 'operatorIdentity' | 'operatorKeysNow'
> & { operatorKeysOf: typeof operatorKeysOf; requestSearch: typeof requestSearch }

/**
 * One lot the operator added, as Capture, Match's row and its requests keep it, with the real
 * rules and search requests over them. Searches find nothing here: whether InvenTree has a Part is
 * the PostgreSQL tests' part.
 */
export function operatorLotStore(
  rules: Rules = { ...operatorIdentity, operatorKeysOf, requestSearch },
  /** Whether Examine ever identified the lot, or the lot is one it identifies now. */
  examined: boolean | 'now' = false,
) {
  const byExamine = examined === 'now'
  /** Examine's latest identity of the lot, by proposal. */
  let stable: string | undefined
  const requests: (MatchRequest & { core_keys?: MatchKeyDto[] })[] = []
  const proposals = new Map<string, ResearchIdentityV1Dto | ExamineIdentityV2Dto>()
  const stale = new Set<string>()
  /** Every saved value of each draft, as `capture_selection` keeps them. */
  const versions = new Map<string, Part['choice'][]>()
  const makers = new Map<string, string>()
  let parts: Part[] = []
  let part = ''
  let row: MatchRow | undefined
  /** What the New Part decision in force is pinned to, as `outcomePinned` compares it. */
  let decidedFor: string | undefined

  /** The latest search when the open question was asked. */
  let askedAt = 0n
  /** What the open question is pinned to, and whether an amendment opened it. */
  let askedFor: string | undefined
  let amendmentAsks = false
  /** What the decision in force is pinned to, onto a Part or as New Part. */
  let outcomeFor: string | undefined
  /** Whether the decision in force has Research skip the lot, as the gate then refuses it. */
  let skipsResearch = false
  /** The latest search that has settled, kept for a lot Examine identifies. */
  let settled = 0n
  const pending = () => byExamine && row !== undefined && row.searchGeneration > settled

  const addPart = (choice: Part['choice'] = { mode: 'unset' }) => {
    skipsResearch = false
    part = testId('9', parts.length + 1)
    parts.push({ id: part, label: `Part ${parts.length + 1}`, revision: '1', choice } as Part)
    versions.set(part, [choice])
  }

  const choose = (choice: Part['choice']) => {
    parts = parts.map((item) => (item.id === part ? { ...item, choice } : item))
    versions.get(part)!.push(choice)
  }

  const snapshot = () =>
    captureSnapshot({
      revision: '2',
      parts,
      lots: [
        captureLot({
          ...{ id: LOT, part_subject_id: part },
          ...(byExamine ? AGENT_LOT : {}),
        }),
      ],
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

  /** `processing_match_binding` (migration 0054). */
  const binding = (): MatchBindingDto => {
    const { choice } = parts.find(({ id }) => id === part)!
    const spec = choice.mode === 'create' ? choice.spec : undefined
    return {
      part_subject_id: part,
      part_pk: choice.mode === 'set' ? choice.value.pk : null,
      operator: !byExamine,
      draft: spec && !byExamine ? sha256(canonicalRecord(named(spec))).toString('hex') : null,
    }
  }

  const { pool } = fakePool([
    { match: /^select .* from "processing_match"/, reply: () => (row ? [Object.values(row)] : []) },
    {
      match: 'SELECT public.processing_match_binding($1)',
      reply: () => [{ binding: binding() }],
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
    // `searchedForExamine`
    {
      match: 'SELECT 1 FROM public.processing_match_search',
      reply: () => (examined ? [{}] : []),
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
        const sealed = values.find((value) => String(value).startsWith('{'))
        requests.push(JSON.parse(String(sealed)) as MatchRequest)
        return []
      },
    },
    // `selectKeysDigest`
    {
      match: 'SELECT keys_digest FROM public.processing_match_search',
      reply: ([, generation]) =>
        requests
          .filter((item) => item.generation === String(generation))
          .map(({ keys }) => ({ keys_digest: keysDigest(keys) })),
    },
    // `selectRequestBytes`
    {
      match: 'WHERE lot_id=$1 AND generation=$2',
      reply: ([, generation]) => sealed(requests.find((item) => item.generation === generation)),
    },
    // `selectRequestOf`: the latest for this identity that says what its own keys are
    {
      match: "(request.value->'identity')-'notes'-'amendments'=$2::jsonb",
      reply: ([, wanted]) =>
        sealed(
          requests.findLast(({ identity, operator_keys }) => {
            const { notes: _notes, amendments, ...rest } = identity
            return (
              (!amendments || operator_keys !== undefined) &&
              canonicalRecord(rest) === canonicalRecord(JSON.parse(String(wanted)))
            )
          }),
        ),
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
  ) => {
    await rules.requestSearch(client, {
      batchId: testId('c', 2),
      lotId: LOT,
      identity,
      ...(await searchKeysOf(client, identity, keys)),
      operatorKeys,
      reason: 'operator',
    })
  }

  /**
   * As an edit of Capture and then the sweep do for a lot Examine identified: what the operator
   * says of its identity makes Examine's stale (`tellPartChoice`, and `fieldsSuperseded` for a
   * move), the edit's hooks follow it, and the sweep searches what has drifted or gone stale.
   */
  const followExamine = async (said = false) => {
    const before = row!.searchGeneration
    const capture = snapshot()
    const lot = capture.lots[0]!
    if (said && stable && !(await confirmsMergedIdentity(client, capture, lot))) {
      stale.add(stable)
    }
    await recordIdentityCorrections(client, capture)
    await followCorrections(client, capture)
    await sweep()
    return row!.searchGeneration !== before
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
    return searchAgain()
  }

  /** Whether there is an identity to search with now, as `checkMatches` also asks. */
  const searchAgain = async () => {
    const now = await identityNow(client, snapshot(), LOT, row)
    if (!now || (now.identity.kind === 'examine' && stale.has(now.identity.proposal_id))) {
      return false
    }
    await rules.requestSearch(client, {
      ...{ batchId: testId('c', 2), lotId: LOT, reason: 'operator' },
      ...{ identity: now.identity, keys: now.keys, coreKeys: now.coreKeys },
      operatorKeys: now.operatorKeys,
    })
    return true
  }

  /** As `afterEdit` and then the sweep do: searches again when the identity or binding changed. */
  const follow = async (said = false) => {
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

  /**
   * The operator decides the lot is the Part InvenTree has. Whether a search found one is the
   * PostgreSQL tests' part, so the decision is taken at its word.
   */
  const ontoPart = async () => {
    if (refusesAnswer()) {
      return
    }
    addPart({ mode: 'set', value: PART.reference } as Part['choice'])
    row = { ...row!, binding: binding(), state: 'decided' }
    decidedFor = undefined
    outcomeFor = pins()
    await after()
  }

  const latestKeys = () => {
    const { core_keys, keys } = requests.at(-1)!
    return core_keys ?? keys
  }

  const pins = () => `${row!.identityRevision} ${keysDigest(latestKeys()).toString('hex')}`

  /** Whether no decision is taken now: during a search, or under a question that has moved on. */
  const refusesAnswer = () =>
    byExamine && row !== undefined && (pending() || (row.state === 'question' && !asks()))

  /** `answerRefusal`: a question settled, for the lot's Part, identity and keys now. */
  const asks = () => {
    const bound = canonicalRecord(row!.binding) === canonicalRecord(binding())
    return row!.state === 'question' && !pending() && bound && askedFor === pins()
  }

  /**
   * As `nextStep` settles a search of Examine's lot, which finds only the Part a decision is onto,
   * if there is one: a decision for what the lot is now stands, one with nothing to search with is asked about, and any other is clear.
   */
  const settleExamined = () => {
    if (row!.state === 'question' && row!.searchGeneration === askedAt) {
      return
    }
    const unidentified =
      decodeIdentity(row!).kind === 'operator' && !searchable(requests.at(-1)!.keys)
    const open = unidentified ? 'question' : 'clear'
    row = { ...row!, state: outcomeFor === pins() ? 'decided' : open }
    if (row.state === 'question') {
      askedAt = row.searchGeneration
      askedFor = pins()
      amendmentAsks = false
    }
  }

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
      await follow(true)
    },
    /** The operator moves the lot to an empty draft of their own. */
    move: async () => {
      addPart()
      if (stable) {
        stale.add(stable)
      }
      await follow()
    },
    /** As `onLeadIdentity` does: Examine identifies the lot, unless a correction of it stands. */
    examine: async (mpn: string, manufacturer = 'Yageo') => {
      if (stable) {
        stale.add(stable)
      } else {
        addPart()
      }
      stable = testId('b', proposals.size + 1)
      proposals.set(
        stable,
        examineIdentity({
          subject_id: LOT,
          relies_on: {
            fields: ['identity'],
            sources: [source!, { kind: 'observation_set', lot_id: LOT, version: '1' }],
          },
          candidates: [{ mpn, manufacturer, confidence: 'high', sources: examinedBy }],
        }),
      )
      // `leadSearch`
      const capture = snapshot()
      const lot = capture.lots[0]!
      const identity = { kind: 'examine' as const, proposal_id: stable }
      const next = (await correctionStands(client, capture, lot, row))
        ? await correctedIdentity(client, capture, lot, row!)
        : await examineSearch(client, capture, lot, identity)
      await rules.requestSearch(client, {
        ...{ batchId: testId('c', 2), lotId: LOT, reason: 'examine' },
        ...{ identity: next.identity, keys: next.keys, coreKeys: next.coreKeys },
        operatorKeys: 'operatorKeys' in next ? next.operatorKeys : undefined,
      })
    },
    /** As `recordDecision` does for New Part: from an existing Part, it makes an empty draft. */
    newPart: async () => {
      if (refusesAnswer()) {
        return
      }
      if (binding().part_pk !== null) {
        addPart()
        row = { ...row!, binding: binding() }
      }
      row = { ...row!, state: 'decided' }
      decidedFor = pins()
      outcomeFor = pins()
      await after()
    },
    addStock: async () => {
      await ontoPart()
      skipsResearch = true
    },
    /** InvenTree's Part lacks parameters, which Research then looks for. */
    fillGaps: () => ontoPart(),
    /** As `applyAmendment` does: one that names another part is asked about, and never merged. */
    research: async ({ mpn, maker, ipn, alias }: Reading) => {
      // `refuseHeldLot` and `matchGate`
      if (skipsResearch || row!.state === 'question' || pending()) {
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
      if (
        amendmentKind(await rules.judgedFields(client, snapshot(), row!), value) === 'replacing'
      ) {
        row = { ...row!, state: 'question' }
        askedAt = row.searchGeneration
        askedFor = pins()
        amendmentAsks = true
        return { outcome: 'asks' as const }
      }
      const id = testId('b', proposals.size + 1)
      proposals.set(id, value)
      const identity = decodeIdentity(row!)
      const own = await rules.operatorKeysOf(client, LOT, identity)
      await request(withAmendment(identity, id), own)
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
    settle: async () => {
      settled = row!.searchGeneration
      if (byExamine) {
        settleExamined()
      } else if (row!.state === 'question' && row!.searchGeneration > askedAt) {
        const asks = !searchable(requests.at(-1)!.keys) && decidedFor !== pins()
        row = { ...row!, state: asks ? 'question' : 'clear' }
        askedAt = row.searchGeneration
      }
      await after()
    },
    /** Check again, which an amendment's question refuses while it takes an answer. */
    check: async () => {
      if (byExamine && amendmentAsks && asks()) {
        return 'refused' as const
      }
      return (await searchAgain()) ? ('searched' as const) : ('nothing' as const)
    },
    /** Whether the lot has an open question that takes an answer now. */
    asks,
    /** Whether it has an open question at all. */
    asked: () => row!.state === 'question',
    refusesAnswer,
    /** Whether a decision for what the lot is now is in force. */
    decided: () => outcomeFor === pins(),
    /** Whether a search is still to settle, during which nothing is answered or read. */
    pending,
    identity: () => decodeIdentity(row!),
    keys: () => requests.at(-1)!.keys,
    /** Whether Match's search is for the lot's Part now, without which it takes no answer. */
    bound: () => canonicalRecord(row!.binding) === canonicalRecord(binding()),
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

const sealed = (request: object | undefined) =>
  request ? [{ request_bytes: Buffer.from(canonicalRecord(request)) }] : []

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
