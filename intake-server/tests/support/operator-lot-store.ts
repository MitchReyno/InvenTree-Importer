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
import { validatePartSpec } from '#/capture/part-spec.ts'
import { sha256 } from '#/digest.ts'
import { amendmentKind, searchKeysOf, withAmendment } from '#/processing/match/identity.service.ts'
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
  /** Whether Examine ever identified the lot. */
  examined = false,
) {
  const requests: (MatchRequest & { core_keys?: MatchKeyDto[] })[] = []
  /** Each request as it was written, which is what a read of it gives. */
  const written = new Map<MatchRequest, Buffer>()
  const proposals = new Map<string, ResearchIdentityV1Dto>()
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
    versions.get(part)!.push(choice)
  }

  const build = () =>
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
    const content = JSON.stringify([parts, part, [...makers]])
    const shown = snapshots.get(content) ?? build()
    snapshots.set(content, shown)
    return shown
  }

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
        const bytes = values.find((value) => String(value).startsWith('{')) as Buffer
        const request = JSON.parse(String(bytes)) as MatchRequest
        requests.push(request)
        written.set(request, bytes)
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

  /** The operator decides the lot is the Part InvenTree has. */
  // TODO(#1899): adds a Part each time, where the server uses the batch's Part for it again.
  const ontoPart = async () => {
    addPart({ mode: 'set', value: PART.reference } as Part['choice'])
    row = { ...row!, binding: binding(), state: 'decided' }
    decidedFor = undefined
    await follow()
  }

  const latestKeys = () => {
    const { core_keys, keys } = requests.at(-1)!
    return core_keys ?? keys
  }

  const pins = () => `${row!.identityRevision} ${keysDigest(latestKeys()).toString('hex')}`

  const store = {
    follow,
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
      row = { ...row!, state: 'decided' }
      decidedFor = pins()
      await follow()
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
      if (skipsResearch || row!.state === 'question') {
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
    /** As `settleInTransaction` does: one requested since a question, finding nothing, closes it. */
    settle: async () => {
      if (row!.state === 'question' && row!.searchGeneration > askedAt) {
        row = { ...row!, state: 'clear' }
      }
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
      const fields = await rules.mergedIdentityOf(client, LOT, identity, own)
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

const snapshots = new Map<string, CaptureSnapshotDto>()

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
