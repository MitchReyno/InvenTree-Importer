import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  AGENT_LOT,
  captureLot,
  captureSnapshot,
  examineIdentity,
  OPERATOR_LOT,
  testId,
} from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, PROPOSAL } from '#test/support/match-results.ts'
import { validatePartSpec } from '#/capture/part-spec.ts'
import { sha256 } from '#/digest.ts'
import { identityNow } from './identity-now.service.ts'
import { identityContent, identityProposals, searchKeysOf } from './identity.service.ts'
import type { MatchRow } from './state.service.ts'

const [STALE, CURRENT] = [testId('7', 1), testId('7', 2)]
const CREATED_AT = '2026-11-02T00:00:00.000Z'
const sources = [examineIdentity().sources[0]!]
const AMENDMENT = {
  schema_version: 'research-identity/1',
  subject_id: LOT,
  summary: 'The same part.',
  sources,
  relies_on: { fields: ['identity'], sources },
  resolution: 'resolved',
}

const snapshotOf = (...lots: Partial<CaptureSnapshotDto['lots'][number]>[]) =>
  captureSnapshot({ revision: '2', lots: lots.map((lot) => captureLot({ ...lot, id: LOT })) })

/** A database where Examine's identity of the lot is `stable`, or none is current. */
function client(stable?: string, said: Record<string, object> = {}, row?: MatchRow) {
  const values = new Map<string, object>([
    [PROPOSAL, examineIdentity({ subject_id: LOT })],
    [STALE, AMENDMENT],
    [CURRENT, AMENDMENT],
    ...Object.entries(said),
  ])
  return fakePool([
    {
      match: /^select .* from "processing_match"/,
      reply: () => (row ? [Object.values(row)] : []),
    },
    {
      match: 'SELECT public.processing_match_binding($1)',
      reply: () => [{ binding: row?.binding }],
    },
    // `selectStableLotIdentity`
    {
      match: "AND j.stage='examine' AND j.batch_id=$1",
      reply: () => (stable ? [{ id: stable }] : []),
    },
    // `notCurrent` and `selectReliesOnMovedOutcome`
    {
      match: 'WITH RECURSIVE scoped',
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
    },
    { match: 'AS moved', reply: () => [{ moved: false }] },
    // `operatorKeysOf` finds no request: the operator gave nothing
    { match: 'FROM public.processing_match_search', reply: () => [] },
    { match: 'FROM public.capture_selection', reply: () => [] },
    {
      match: 'processing_proposal',
      reply: ([id]) => [{ value_bytes: Buffer.from(canonicalRecord(values.get(String(id))!)) }],
    },
  ]).pool as unknown as PoolClient
}

describe('identity-now.service', () => {
  test('a lot is searched only once it is identified, and not once it is retired', async () => {
    const identified = client(PROPOSAL)
    assert.isUndefined(await identityNow(client(), snapshotOf(AGENT_LOT), LOT, undefined))
    const retired = snapshotOf({ ...AGENT_LOT, retired: true })
    assert.isUndefined(await identityNow(identified, retired, LOT, undefined))
    assert.isUndefined(await identityNow(identified, snapshotOf(), LOT, undefined))

    const first = await identityNow(identified, snapshotOf(AGENT_LOT), LOT, undefined)
    assert.deepEqual(first?.identity, { kind: 'examine', proposal_id: PROPOSAL })
    assert.isNotEmpty(first?.keys)
  })

  test('Research’s amendments stay with the identity they amended, but for a stale one', async () => {
    const amended = (proposal_id: string): MatchIdentityDto => ({
      kind: 'examine',
      proposal_id,
      amendments: [STALE, CURRENT],
    })
    const now = async (known: MatchIdentityDto) =>
      (await identityNow(client(PROPOSAL), snapshotOf(AGENT_LOT), LOT, matchRow(known)))?.identity
    assert.deepEqual(await now(amended(PROPOSAL)), {
      kind: 'examine',
      proposal_id: PROPOSAL,
      amendments: [CURRENT],
    })
    assert.deepEqual(await now(amended(testId('7', 3))), { kind: 'examine', proposal_id: PROPOSAL })
  })

  test('a lot the operator added is theirs, whatever it gives', async () => {
    const next = await identityNow(client(), snapshotOf(OPERATOR_LOT), LOT, undefined)
    assert.deepEqual([next?.identity.kind, next?.keys], ['operator', []])
  })

  describe('on a draft', () => {
    /** The lot on a draft that gives this MPN by a manufacturer drafted for it, or only a name. */
    const drafted = (mpn?: string, sku?: string) => {
      const [part, draft_id, target] = [testId('9', 1), testId('7', 9), testId('d', 1)]
      const reference = <M extends 'category' | 'company'>(at: number, model: M) => ({
        ...{ observation_id: testId('8', at), target_context_id: target, model },
        pk: String(at),
      })
      const [category, shop] = [reference(1, 'category'), reference(9, 'company')]
      const company = { draft_id, kind: 'manufacturer' as const }
      const spec = {
        ...{ name: 'Diode', category, parameters: [], tags: [] },
        manufacturer: mpn ? { mpn, company } : null,
        supplier: sku ? { sku, company: shop } : null,
      }
      const observed = ({ observation_id, ...rest }: typeof category | typeof shop) => ({
        ...{ id: observation_id, observed_at: CREATED_AT, ...rest },
      })
      const snapshot = captureSnapshot({
        revision: '2',
        lots: [captureLot({ ...AGENT_LOT, id: LOT, part_subject_id: part })],
        parts: [{ id: part, label: 'Diode', revision: '1', choice: { mode: 'create', spec } }],
        catalogue_drafts: [
          {
            ...company,
            ...{ value: { name: 'Diodes Incorporated' }, version: '1' },
            ...{ actor_id: testId('e', 1), created_at: CREATED_AT },
          },
        ],
        observations: [
          { ...observed(category), label: 'Diodes', mapping: { kind: 'category' } },
          {
            ...{ ...observed(shop), label: 'Shop' },
            mapping: { kind: 'company', manufacturer: false, supplier: true },
          },
        ],
      })
      validatePartSpec(spec, target, snapshot.observations, snapshot.catalogue_drafts)
      return snapshot
    }
    const examined: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }

    test('what it gives corrects an identity that says otherwise once an amendment is gone', async () => {
      const now = async (amendments: string[]) => {
        const row = matchRow({ ...examined, amendments })
        return identityNow(client(PROPOSAL), drafted('1N4148W'), LOT, row)
      }
      const alone = await now([STALE])
      assert.deepEqual(alone?.identity, { kind: 'operator', revision: '1' })
      assert.deepEqual(alone?.keys, [
        { kind: 'mpn', mpn: '1N4148W', manufacturer: 'Diodes Incorporated' },
      ])
      // What Research still says of the same part stays, and the request says whose each key is.
      const kept = await now([STALE, CURRENT])
      assert.deepEqual(kept?.identity, { ...alone!.identity, amendments: [CURRENT] })
      assert.deepEqual(kept?.operatorKeys, alone?.keys)
    })

    test('an amendment that names another part than the draft goes with the identity it amended', async () => {
      const evidence = { confidence: 'high', sources }
      const other = { ...AMENDMENT, mpn: 'BC547B', mpn_evidence: evidence }
      const row = matchRow({ ...examined, amendments: [CURRENT] })
      const database = client(PROPOSAL, { [CURRENT]: other })
      const now = await identityNow(database, drafted('1N4148W'), LOT, row)
      assert.deepEqual(now?.identity, { kind: 'operator', revision: '1' })
    })

    test('an amendment that names another part takes no other with it', async () => {
      const evidence = { confidence: 'high', sources }
      const [OTHER, IPN] = [testId('7', 5), testId('7', 6)]
      const database = client(PROPOSAL, {
        [OTHER]: { ...AMENDMENT, mpn: 'BC547B', mpn_evidence: evidence },
        [IPN]: { ...AMENDMENT, aliases: [{ value: 'IPN-9', kind: 'ipn', ...evidence }] },
      })
      // The reading the draft agreed with has gone stale.
      const row = matchRow({ ...examined, amendments: [OTHER, IPN, STALE] })
      const now = await identityNow(database, drafted('1N4148W'), LOT, row)
      assert.deepEqual(now?.identity, { kind: 'operator', revision: '1', amendments: [IPN] })
      assert.include(JSON.stringify(now?.keys), 'IPN-9')
    })

    test('it corrects an identity as an edit would: one with another part first, or no maker', async () => {
      const [candidate] = examineIdentity().candidates
      const by = (mpn: string) => ({ ...candidate!, mpn, manufacturer: 'Diodes Incorporated' })
      const kind = async (candidates: object[]) => {
        const database = client(PROPOSAL, {
          [PROPOSAL]: { ...examineIdentity({ subject_id: LOT }), candidates },
        })
        return (await identityNow(database, drafted('1N4148W'), LOT, undefined))?.identity.kind
      }
      assert.strictEqual(await kind([by('1N4148W'), by('BC547B')]), 'examine')
      assert.strictEqual(await kind([by('BC547B'), by('1N4148W')]), 'operator')
      assert.strictEqual(await kind([{ ...candidate!, mpn: '1N4148W' }]), 'operator')
    })

    test('a supplier’s SKU is still searched when Examine reads it as a house number alone', async () => {
      const note = { kind: 'alias', text: 'Bag', key: { kind: 'house_number', value: 'RH-1' } }
      const base = { ...examineIdentity({ subject_id: LOT }), candidates: [], match_notes: [note] }
      const database = client(PROPOSAL, { [PROPOSAL]: base })
      const now = await identityNow(database, drafted(undefined, 'RH-1'), LOT, undefined)
      assert.strictEqual(now?.identity.kind, 'operator')
      assert.deepInclude(now?.keys[0], { kind: 'sku', sku: 'RH-1' })
      assert.notProperty(now?.keys[0], 'house_number')
    })

    test('so is one only a match note of Research’s gives, once that note is left out', async () => {
      const NOTE = testId('7', 4)
      const evidence = { confidence: 'high', sources }
      const said = { ...AMENDMENT, mpn: '1N4148W', mpn_evidence: evidence }
      const named = {
        ...said,
        manufacturer: 'Diodes Incorporated',
        manufacturer_evidence: evidence,
      }
      const noted = {
        ...{ schema_version: 'research/1', subject_id: LOT, summary: 'Read the bag.' },
        ...{ sources, relies_on: { fields: ['markings'], sources } },
        match_notes: [{ kind: 'alias', text: 'Bag', key: { kind: 'house_number', value: 'RH-1' } }],
      }
      // Examine's own key finds a Part alone, so a house number beside it is searched too.
      const candidates = examineIdentity().candidates.map((item) => ({
        ...item,
        manufacturer: 'TI',
      }))
      const values = {
        [PROPOSAL]: examineIdentity({ subject_id: LOT, candidates }),
        [STALE]: named,
        [CURRENT]: named,
        [NOTE]: noted,
      }
      const now = async (amendments: string[]) => {
        const core: MatchIdentityDto = { ...examined, amendments }
        const database = client(PROPOSAL, values)
        const { coreKeys } = await searchKeysOf(database, core)
        const content = identityContent(core, await identityProposals(database, core), coreKeys)
        const row = matchRow(
          { ...core, notes: [NOTE] },
          { identityContentDigest: sha256(Buffer.from(content)) },
        )
        return identityNow(client(PROPOSAL, values, row), drafted(undefined, 'RH-1'), LOT, row)
      }
      assert.strictEqual((await now([CURRENT]))?.identity.kind, 'examine')
      const without = await now([STALE])
      assert.strictEqual(without?.identity.kind, 'operator')
      assert.include(JSON.stringify(without?.keys), 'RH-1')
    })

    test('a withdrawn correction goes back to Examine, or else keeps what Research finds', async () => {
      const withdrawn = { kind: 'operator' as const, revision: '3', amendments: [CURRENT] }
      const row = matchRow(withdrawn)
      const none = await identityNow(client(), drafted(), LOT, row)
      assert.deepEqual([none?.identity, none?.changed], [withdrawn, false])
      const back = await identityNow(client(PROPOSAL), drafted(), LOT, row)
      assert.deepEqual(back?.identity, examined)
      // Its photos came back to a lot on no Part: it stays as it was until Examine reads them.
      const returned = { ...row, binding: { ...row.binding, operator: true } }
      const onEmpty = snapshotOf({ ...AGENT_LOT, part_subject_id: null })
      const kept = await identityNow(client(), onEmpty, LOT, returned)
      assert.deepEqual([kept?.identity, kept?.changed], [withdrawn, false])
    })
  })
})
