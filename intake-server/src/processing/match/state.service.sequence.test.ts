// Random orders of the operator's edits, Examine's identities, Research's match notes, checks and
// rebindings of one lot, each asking for a search as its caller does. After every step the lot's
// revision has counted what its identity says, its notes have stood or dropped with that and the
// binding, and an operator lot's own identifiers are still known.
import type { PoolClient } from 'pg'
import type { MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { check, fc } from '@invimport/test-kit/sequence'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, UNBOUND } from '#test/support/match-results.ts'
import { searchKeysOf, withNote } from './identity.service.ts'
import { decodeIdentity, operatorKeysOf, requestSearch, type MatchRow } from './state.service.ts'

const BATCH = testId('c', 2)
const MPNS = ['LM358', 'LM324'] as const
const ALIASES = ['296-1395-5-ND', 'LM358-X'] as const
const MAKER = 'Texas Instruments'
const base = examineIdentity()

const PROPOSALS = new Map<string, unknown>([
  ...MPNS.flatMap((mpn, at) =>
    (['medium', 'high'] as const).map((confidence, level): [string, unknown] => [
      testId('b', 10 + at * 2 + level),
      examineIdentity({
        subject_id: LOT,
        candidates: [
          { mpn, manufacturer: MAKER, confidence, sources: base.candidates[0]!.sources },
        ],
      }),
    ]),
  ),
  ...ALIASES.map((value, at): [string, unknown] => [
    testId('b', 20 + at),
    {
      schema_version: 'research/1',
      subject_id: LOT,
      summary: 'Found another number.',
      sources: [base.sources[0]],
      relies_on: { fields: ['identity'], sources: [base.sources[0]] },
      match_notes: [{ kind: 'alias', text: 'Another number', key: { kind: 'sku', value } }],
    },
  ]),
])

const event = fc.oneof(
  fc.record({
    kind: fc.constant('operator' as const),
    mpn: fc.constantFrom(...MPNS),
    /** The maker picked from InvenTree, or drafted under the same name. */
    known: fc.boolean(),
    sku: fc.constantFrom(undefined, 'RH-358'),
    supplier: fc.constantFrom('61', '62'),
  }),
  fc.record({
    kind: fc.constant('examine' as const),
    mpn: fc.nat(MPNS.length - 1),
    high: fc.nat(1),
  }),
  fc.record({ kind: fc.constant('note' as const), alias: fc.nat(ALIASES.length - 1) }),
  fc.constant({ kind: 'check' as const }),
  fc.record({ kind: fc.constant('bind' as const), part: fc.constantFrom(null, '144') }),
)
type Event = typeof event extends fc.Arbitrary<infer T> ? T : never

/** One lot's Match row and requests, kept as `match.repository.ts` and `searches.repository.ts` do. */
function lotStore() {
  const requests: { identity: MatchIdentityDto }[] = []
  let row: MatchRow | undefined
  let binding = UNBOUND
  const { pool } = fakePool([
    {
      match: /^select .* from "processing_match"/,
      reply: () => (row ? [Object.values(row)] : []),
    },
    { match: 'SELECT public.processing_match_binding($1)', reply: () => [{ binding }] },
    // `selectProposalValueBytes`
    {
      match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
      reply: ([id]) => [{ value_bytes: Buffer.from(JSON.stringify(PROPOSALS.get(String(id)))) }],
    },
    // `selectHeldLots`: no session works on the lot
    { match: 'g.lineage_id AS group_lineage', reply: () => [] },
    // `upsertMatchSearching`: a known lot's generation goes up by one, and the binding is Capture's.
    {
      match: 'INSERT INTO public.processing_match',
      reply: ([, , identity, revision, digest]) => {
        const searchGeneration = (row?.searchGeneration ?? 0n) + 1n
        row = matchRow(JSON.parse(String(identity)) as MatchIdentityDto, {
          binding,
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
        const sealed = values.find(
          (value) => Buffer.isBuffer(value) && value.toString().startsWith('{'),
        )
        requests.push(JSON.parse(String(sealed)) as { identity: MatchIdentityDto })
        return []
      },
    },
    // `selectRequestOf`: the latest whose identity is this one, its notes left out.
    {
      match: 'SELECT request_bytes FROM public.processing_match_search',
      reply: ([, wanted]) => {
        const same = ({ identity }: { identity: MatchIdentityDto }) => {
          const { notes: _notes, ...rest } = identity
          return canonical(rest) === canonical(JSON.parse(String(wanted)))
        }
        const found = requests.findLast(same)
        return found ? [{ request_bytes: Buffer.from(JSON.stringify(found)) }] : []
      },
    },
  ])
  return {
    client: pool as unknown as PoolClient,
    row: () => row,
    bind: (part_pk: string | null) => {
      binding = { ...UNBOUND, part_pk }
    },
    binding: () => binding,
  }
}

const canonical = (value: object) =>
  JSON.stringify(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))

const operatorKeys = (said: Extract<Event, { kind: 'operator' }>): MatchKeyDto[] => [
  {
    kind: 'mpn',
    mpn: said.mpn,
    manufacturer: MAKER,
    ...(said.known ? { manufacturer_pk: '7' } : {}),
  },
  ...(said.sku ? [{ kind: 'sku' as const, sku: said.sku, supplier_pk: said.supplier }] : []),
]

async function run(events: readonly Event[]) {
  const store = lotStore()
  const { client } = store
  /** What the lot's identity says, its revision, its notes and the operator's own keys. */
  let says = ''
  let revision = 0n
  let notes: string[] = []
  let own: MatchKeyDto[] = []

  const search = async (identity: MatchIdentityDto, keys: readonly MatchKeyDto[]) =>
    requestSearch(client, {
      batchId: BATCH,
      lotId: LOT,
      identity,
      ...(await searchKeysOf(client, identity, keys)),
      reason: 'operator',
    })

  for (const said of events) {
    const row = store.row()
    const rebound = row !== undefined && row.binding.part_pk !== store.binding().part_pk
    if (said.kind === 'bind') {
      store.bind(said.part)
      continue
    }
    if (said.kind === 'operator' || said.kind === 'examine') {
      const mpn = said.kind === 'operator' ? said.mpn : MPNS[said.mpn]
      const now = JSON.stringify([mpn, said.kind === 'operator' ? (said.sku ?? null) : null])
      if (now !== says) {
        revision += 1n
      }
      if (now !== says || rebound) {
        notes = []
      }
      says = now
      // Each is a new identity: the operator's next revision (`correctedIdentity`), or another
      // proposal of Examine's (`onLeadIdentity`).
      if (said.kind === 'operator') {
        const known = row ? decodeIdentity(row) : undefined
        const keys = operatorKeys(said)
        const same = JSON.stringify(keys) === JSON.stringify(own)
        own = keys
        // The same identifiers keep the operator's revision; it starts again after Examine's.
        await search(
          known?.kind === 'operator' && same
            ? known
            : {
                kind: 'operator',
                revision: known?.kind === 'operator' ? String(BigInt(known.revision) + 1n) : '1',
              },
          own,
        )
      } else {
        own = []
        const proposal_id = testId('b', 10 + said.mpn! * 2 + said.high)
        await search({ kind: 'examine', proposal_id }, [])
      }
    } else {
      if (!row) {
        continue
      }
      const identity = decodeIdentity(row)
      if (rebound) {
        notes = []
      }
      // As `applyNote` and `recheckLots` ask: with the operator's keys read back from the requests.
      const known = await operatorKeysOf(client, LOT, identity)
      if (said.kind === 'note') {
        const id = testId('b', 20 + said.alias)
        await search(withNote(identity, id), known)
        notes = rebound ? [] : [...notes, id]
      } else {
        await search(identity, known)
      }
    }
    const after = store.row()!
    const identity = decodeIdentity(after)
    assert.strictEqual(after.identityRevision, revision, 'the revision counts what it says')
    assert.deepEqual(identity.notes ?? [], notes, 'the notes stand with the revision and binding')
    assert.deepEqual(
      await operatorKeysOf(client, LOT, identity),
      own,
      'the operator’s own identifiers are known',
    )
  }
}

describe('state.service', () => {
  test('a lot’s revision, notes and own identifiers hold through any order of requests', async () => {
    await check(
      'intake/match-identity',
      'requests',
      [fc.array(event, { minLength: 2, maxLength: 10 })],
      run,
    )
  })
})
