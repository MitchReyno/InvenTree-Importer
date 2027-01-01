import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchKeyDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'
import { validate } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { captureLot, captureSnapshot, examineIdentity, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import {
  amendmentKind,
  identityProposals,
  mergeIdentity,
  searchKeysOf,
  withAmendment,
} from '#/processing/match/identity.service.ts'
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
const company = (at: number, pk: string) => ({
  observation_id: testId('8', at),
  target_context_id: TARGET,
  model: 'company' as const,
  pk,
})
const [MAKER, SHOP] = [company(1, '61'), company(2, '9')]
const [source] = examineIdentity().sources

/** What an operator's draft gives: an MPN by the maker InvenTree has unless `by` drafts one. */
export type Draft = {
  name?: string | undefined
  mpn?: string | undefined
  by?: string | undefined
  sku?: string | undefined
}

/** What Research reads on the lot. */
export type Reading = {
  mpn: string
  maker: string
  ipn?: string | undefined
  alias?: string | undefined
}

/** The rules a lot of the operator's follows, which a comparison can take from elsewhere. */
export type Rules = Pick<
  typeof operatorIdentity,
  'judgedFields' | 'operatorIdentity' | 'operatorKeysNow'
> & { operatorKeysOf: typeof operatorKeysOf; requestSearch: typeof requestSearch }

/**
 * One lot the operator added, as Capture, Match's row and its requests keep it, with the real
 * rules and search requests over them. Searches find nothing here: whether InvenTree has a Part is
 * the PostgreSQL tests' part.
 */
export function operatorLotStore(
  rules: Rules = { ...operatorIdentity, operatorKeysOf, requestSearch },
) {
  const requests: (MatchRequest & { core_keys?: MatchKeyDto[] })[] = []
  const proposals = new Map<string, ResearchIdentityV1Dto>()
  const stale = new Set<string>()
  /** Every saved value of each draft, as `capture_selection` keeps them. */
  const versions = new Map<string, Part['choice'][]>()
  const makers = new Map<string, string>()
  let parts: Part[] = []
  let part = ''
  let row: MatchRow | undefined
  /** The keys the New Part decision in force was made for. */
  let decidedFor: Buffer | undefined

  const addPart = (choice: Part['choice'] = { mode: 'unset' }) => {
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
      lots: [captureLot({ id: LOT, part_subject_id: part })],
      catalogue_drafts: [...makers].map(([name, draft_id]) => ({
        draft_id,
        kind: 'manufacturer',
        value: { name },
        version: '1',
        actor_id: testId('e', 1),
        created_at: CREATED_AT,
      })) as unknown as CaptureSnapshotDto['catalogue_drafts'],
      observations: [
        { ...MAKER, label: 'Yageo' },
        { ...SHOP, label: 'Shop' },
      ].map(({ observation_id, ...rest }) => ({
        id: observation_id,
        observed_at: CREATED_AT,
        ...rest,
      })) as unknown as CaptureSnapshotDto['observations'],
    })

  /** `processing_match_binding` (migration 0054), for a lot the operator added. */
  const binding = (): MatchBindingDto => {
    const { choice } = parts.find(({ id }) => id === part)!
    const spec = choice.mode === 'create' ? choice.spec : undefined
    return {
      part_subject_id: part,
      part_pk: choice.mode === 'set' ? choice.value.pk : null,
      operator: true,
      draft: spec ? sha256(canonicalRecord(named(spec))).toString('hex') : null,
    }
  }

  const { pool } = fakePool([
    { match: /^select .* from "processing_match"/, reply: () => (row ? [Object.values(row)] : []) },
    {
      match: 'SELECT public.processing_match_binding($1)',
      reply: () => [{ binding: binding() }],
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
    { match: 'SELECT 1 FROM public.processing_match_search', reply: () => [] },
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

  const proposalsOf = (identity: MatchIdentityDto) => identityProposals(client, identity)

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

  /** As `afterEdit` and then the sweep do: searches again when the identity or binding changed. */
  const follow = async () => {
    const capture = snapshot()
    const keys = await rules.operatorKeysNow(client, capture, capture.lots[0]!, row)
    const next = await rules.operatorIdentity(client, row, keys)
    const rebound = canonicalRecord(row?.binding ?? null) !== canonicalRecord(binding())
    if (next.changed || rebound) {
      await request(next.identity, keys, next.operatorKeys)
    }
    return next.changed || rebound
  }

  const latestKeys = () => {
    const { core_keys, keys } = requests.at(-1)!
    return core_keys ?? keys
  }

  const store = {
    follow,
    /** Gives the draft these values, or clears it. */
    draft: async (given: Draft | undefined) => {
      const { by } = given ?? {}
      if (by && !makers.has(by)) {
        makers.set(by, testId('7', 100 + makers.size))
      }
      const maker = by ? { draft_id: makers.get(by)!, kind: 'manufacturer' as const } : MAKER
      choose(
        given
          ? {
              mode: 'create',
              spec: {
                name: given.name ?? 'A resistor',
                category: { ...MAKER, observation_id: testId('8', 3), model: 'category', pk: '81' },
                parameters: [],
                manufacturer: given.mpn ? { company: maker, mpn: given.mpn } : null,
                supplier: given.sku ? { company: SHOP, sku: given.sku } : null,
                tags: [],
              } as unknown as Spec,
            }
          : { mode: 'unset' },
      )
      await follow()
    },
    /** The operator moves the lot to an empty draft of their own. */
    move: async () => {
      addPart()
      await follow()
    },
    /** As `recordDecision` does for New Part: from an existing Part, it makes an empty draft. */
    newPart: async () => {
      if (binding().part_pk !== null) {
        addPart()
        row = { ...row!, binding: binding() }
      }
      decidedFor = keysDigest(latestKeys())
      await follow()
    },
    /** The operator decides the lot is the Part InvenTree has. */
    addStock: async () => {
      addPart({ mode: 'set', value: { ...MAKER, model: 'part', pk: '144' } } as Part['choice'])
      row = { ...row!, binding: binding() }
      decidedFor = undefined
      await follow()
    },
    /** As `applyAmendment` does: one that names another part is asked about, and never merged. */
    research: async ({ mpn, maker, ipn, alias }: Reading) => {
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
        relies_on: { fields: ['identity'], sources: [source!] },
        resolution: 'resolved',
        ...{ mpn, mpn_evidence: evidence, manufacturer: maker, manufacturer_evidence: evidence },
        ...(aliases.length ? { aliases } : {}),
      }
      validate('ResearchIdentityV1', value)
      if (
        amendmentKind(await rules.judgedFields(client, snapshot(), row!), value) === 'replacing'
      ) {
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
      await follow()
    },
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
      const fields = mergeIdentity(await proposalsOf(identity), undefined, own)
      const value = (name: string) => fields.find(({ field }) => field === name)?.value
      return { mpn: value('mpn'), maker: value('manufacturer') }
    },
    amendments: () => decodeIdentity(row!).amendments ?? [],
    /** Whether the New Part decision is for what the lot was last searched by. */
    stands: () => decidedFor?.equals(keysDigest(latestKeys())) ?? false,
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
