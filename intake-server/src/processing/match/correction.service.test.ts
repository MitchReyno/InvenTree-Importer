import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  examineIdentity,
  testId,
  EMPTY_CAPTURE,
  AGENT_LOT,
  OPERATOR_LOT,
} from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { LOT, matchRow, PROPOSAL, UNBOUND } from '#test/support/match-results.ts'
import {
  confirmedIdentifiers,
  confirmsMergedIdentity,
  correctedIdentity,
  correctionStands,
} from './correction.service.ts'
import { decodeIdentity } from './state.service.ts'

const MAKER = { observation_id: 'maker', pk: '7' }
const SHOP = { observation_id: 'shop', pk: '8' }
const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }
const operator: MatchIdentityDto = { kind: 'operator', revision: '3' }
const [STALE, CURRENT, SAME] = [testId('7', 1), testId('7', 2), testId('7', 3)]
const sources = [examineIdentity().sources[0]!]
/** What Research's amendments say: nothing that adds a key. */
const AMENDMENT = {
  schema_version: 'research-identity/1',
  subject_id: LOT,
  summary: 'The same part.',
  sources,
  relies_on: { fields: ['identity'], sources },
  resolution: 'resolved',
}
/** One that reads the part of `captured`'s drafted manufacturer. */
const evidence = { confidence: 'high', sources }
const REPEATED = {
  ...AMENDMENT,
  ...{ mpn: 'LM358', mpn_evidence: evidence },
  ...{ manufacturer: 'New Maker', manufacturer_evidence: evidence },
}

/** A lot Examine made, on a draft Part with these identifiers or, given none, an existing Part. */
function captured(spec: object | null, { lot = {} }: { lot?: object } = {}) {
  const choice = spec
    ? { mode: 'create', spec: { name: 'Op-amp', ...spec } }
    : { mode: 'set', value: { observation_id: 'existing', pk: '144' } }
  const snapshot = {
    ...EMPTY_CAPTURE,
    lots: [{ ...AGENT_LOT, id: LOT, part_subject_id: 'part', ...lot }],
    parts: [{ id: 'part', choice }],
    observations: [
      { id: 'maker', label: 'Texas Instruments' },
      { id: 'shop', label: 'Mouser' },
      { id: 'existing', label: 'LM358' },
    ],
    catalogue_drafts: [{ draft_id: 'draft', kind: 'manufacturer', value: { name: 'New Maker' } }],
    reference_drafts: [{ draft_id: 'seller', kind: 'company', value: { name: 'New Shop' } }],
  } as unknown as CaptureSnapshotDto
  return [snapshot, snapshot.lots[0]!] as const
}
const ti = { manufacturer: { mpn: 'LM358', company: MAKER } }
const key: MatchKeyDto = {
  kind: 'mpn',
  mpn: 'LM358',
  manufacturer: 'Texas Instruments',
  manufacturer_pk: '7',
}

/**
 * A database whose lot was last searched with `keys` under `row`, from Examine's identity, and with
 * `latest` once its amendments were merged in. Its draft was saved with an MPN if it was `given` one.
 */
function client(
  row: ReturnType<typeof matchRow> | undefined,
  keys: MatchKeyDto[],
  { given = false, latest = keys }: { given?: boolean; latest?: MatchKeyDto[] } = {},
) {
  const proposal = examineIdentity({
    subject_id: LOT,
    candidates: [
      {
        ...examineIdentity().candidates[0]!,
        mpn: 'LM358',
        manufacturer: 'Texas Instruments Inc',
      },
    ],
  })
  const request = {
    schema_version: 'bench-intake-match-request/1',
    batch_id: testId('c', 2),
    lot_id: LOT,
    generation: '1',
    // `requestSearch` writes the row and its request with one identity (`state.service.ts`).
    identity: row ? decodeIdentity(row) : examine,
    keys,
    reason: row && decodeIdentity(row).kind === 'operator' ? 'operator' : 'examine',
  }
  return fakePool([
    {
      match: 'FROM public.capture_selection',
      reply: () => [{ name: 'Op-amp', mpn: given ? 'LM324' : null, sku: null }],
    },
    // `notCurrent` and `selectReliesOnMovedOutcome`, for the amendments
    {
      match: 'WITH RECURSIVE scoped',
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
    },
    { match: 'AS moved', reply: () => [{ moved: false }] },
    {
      match: /^select .* from "processing_match" where/,
      reply: () => (row ? [Object.values(row)] : []),
    },
    {
      match: 'processing_proposal',
      reply: ([id]) =>
        id === PROPOSAL
          ? [{ value_bytes: Buffer.from(canonicalRecord(proposal)) }]
          : [STALE, CURRENT, SAME].includes(String(id))
            ? [{ value_bytes: Buffer.from(canonicalRecord(id === SAME ? REPEATED : AMENDMENT)) }]
            : [],
    },
    // `selectRequestOf` finds a request by its identity, and the others find the latest.
    {
      match: 'SELECT request_bytes',
      reply: ([, asked]) => {
        const merged = asked === JSON.stringify(operator) ? keys : latest
        return [{ request_bytes: Buffer.from(canonicalRecord({ ...request, keys: merged })) }]
      },
    },
  ]).pool as unknown as PoolClient
}

describe('correction.service', () => {
  test('only an identifier with the company the operator chose or drafted is confirmed', () => {
    assert.deepEqual(
      confirmedIdentifiers(...captured({ ...ti, supplier: { sku: 'S1', company: SHOP } })),
      [key, { kind: 'sku', sku: 'S1', supplier: 'Mouser', supplier_pk: '8' }],
    )
    const drafted = { manufacturer: { mpn: 'LM358', company: { draft_id: 'draft' } } }
    const [fromDraft] = confirmedIdentifiers(...captured(drafted))
    assert.include(fromDraft, { kind: 'mpn', mpn: 'LM358' })
    // A new manufacturer has a name to search by and no PK yet.
    assert.isString((fromDraft as { manufacturer?: string }).manufacturer)
    assert.notProperty(fromDraft, 'manufacturer_pk')
    const supplied = { supplier: { sku: 'S1', company: { draft_id: 'seller' } } }
    assert.deepEqual(confirmedIdentifiers(...captured(supplied)), [
      { kind: 'sku', sku: 'S1', supplier: 'New Shop' },
    ])
    assert.deepEqual(confirmedIdentifiers(...captured({})), [])
  })

  test('a correction stands while the operator still confirms something', async () => {
    const row = matchRow(operator)
    const stands = (at: ReturnType<typeof captured>, known: typeof row | undefined = row) =>
      correctionStands(client(known, [key]), ...at, known)

    assert.isTrue(await stands(captured(ti)))
    assert.isFalse(await stands(captured({})))
    assert.isFalse(await stands(captured(ti), matchRow(examine)))
    assert.isFalse(await correctionStands(client(undefined, []), ...captured(ti), undefined))
    // The operator's own lot has no identity of Examine's to correct.
    assert.isFalse(await stands(captured(ti, { lot: OPERATOR_LOT })))
  })

  test('on an existing Part a correction stands on what it was searched with', async () => {
    const at = captured(null)
    const row = matchRow(operator)

    assert.isTrue(await correctionStands(client(row, [key]), ...at, row))
    assert.deepEqual(await correctedIdentity(client(row, [key]), ...at, row), {
      identity: operator,
      changed: false,
      unrevised: true,
      keys: [key],
      coreKeys: [key],
    })
    // A lapsed correction was searched with nothing, and Examine's identity corrects nothing.
    assert.isFalse(await correctionStands(client(row, []), ...at, row))
    // Last searched without evidence, so its keys corrected nothing Examine said.
    const unseen = { ...row, binding: { ...row.binding, operator: true } }
    assert.isFalse(await correctionStands(client(unseen, [key]), ...at, unseen))
    // A bare name is no identifier.
    const named: MatchKeyDto = { kind: 'mpn', mpn: 'Op-amp 2' }
    assert.isFalse(await correctionStands(client(row, [named]), ...at, row))
    const examined = matchRow(examine)
    assert.isFalse(await correctionStands(client(examined, [key]), ...at, examined))
  })

  test('on the empty draft a New Part decision made a correction stands, but never on a bare name', async () => {
    const row = matchRow(operator, { binding: { ...UNBOUND, part_subject_id: 'part' } })
    const stands = (keys: MatchKeyDto[], given = false) =>
      correctionStands(client(row, keys, { given }), ...captured({}), row)

    assert.isTrue(await stands([key]))
    assert.isFalse(await stands([{ kind: 'mpn', mpn: 'Op-amp 2' }]))
    // The draft gave an identifier, and the operator cleared it.
    assert.isFalse(await stands([key], true))
  })

  test("a draft that says what Examine's identity says corrects nothing", async () => {
    const confirms = (spec: object, keys: MatchKeyDto[] = [key], row = matchRow(examine)) =>
      confirmsMergedIdentity(client(row, keys), ...captured(spec))

    assert.isTrue(await confirms(ti))
    assert.isTrue(await confirms({}))
    assert.isFalse(await confirms({ manufacturer: { mpn: 'LM324', company: MAKER } }))
    // The same number from another maker, though Match already searched for it.
    const other = { manufacturer: { mpn: 'LM358', company: SHOP } }
    assert.isFalse(await confirms(other, confirmedIdentifiers(...captured(other))))
    // The identity names no SKU, so confirming one says something new.
    assert.isFalse(await confirms({ supplier: { sku: 'S1', company: SHOP } }))
    assert.isFalse(await confirms(ti, [key], matchRow(operator)))
    const [snapshot, lot] = captured(null)
    assert.isFalse(await confirmsMergedIdentity(client(matchRow(examine), [key]), snapshot, lot))
    assert.isFalse(await confirmsMergedIdentity(client(undefined, []), ...captured(ti)))
  })

  test('a correction’s revision moves only when what is confirmed changes', async () => {
    const corrected = (identity: MatchIdentityDto, searched: MatchKeyDto[]) => {
      const row = matchRow(identity)
      return correctedIdentity(client(row, searched), ...captured(ti), row)
    }

    assert.deepEqual(await corrected(examine, [key]), {
      identity: { kind: 'operator', revision: '1' },
      changed: true,
      unrevised: false,
      keys: [key],
      coreKeys: [key],
    })
    const standing = await corrected(operator, [key])
    assert.deepEqual([standing.identity, standing.changed], [operator, false])
    assert.isTrue(standing.unrevised)
    // A stale amendment leaves it, at the same revision; a current one stays.
    const amended = await corrected({ ...operator, amendments: [STALE, CURRENT] }, [key])
    assert.deepEqual(
      [amended.identity, amended.changed, amended.unrevised],
      [{ ...operator, amendments: [CURRENT] }, true, true],
    )
    // An identifier taken back isn't theirs because an amendment gives the same key.
    const draft = { company: { draft_id: 'draft' }, mpn: 'LM358' }
    const supplier = { sku: 'S1', company: SHOP }
    const both = confirmedIdentifiers(...captured({ manufacturer: draft, supplier }))
    const row = matchRow({ ...operator, amendments: [SAME] })
    const less = captured({ supplier })
    const withdrawn = await correctedIdentity(
      client(row, both, { latest: [...both, { kind: 'mpn', mpn: 'LM358-ALIAS' }] }),
      ...less,
      row,
    )
    // Nor is one they still give new because the latest search had Research's too.
    const same = captured({ manufacturer: draft, supplier })
    const merged = [...both, { kind: 'mpn', mpn: 'LM358-ALIAS' } as const]
    const kept = await correctedIdentity(client(row, both, { latest: merged }), ...same, row)
    assert.isTrue(kept.unrevised)
    assert.deepEqual(withdrawn.identity, { kind: 'operator', revision: '4' })
    assert.deepEqual(withdrawn.keys, confirmedIdentifiers(...less))
    const moved = await corrected(operator, [{ ...key, mpn: 'LM324' }])
    assert.deepEqual(
      [moved.identity, moved.changed, moved.unrevised],
      [{ kind: 'operator', revision: '4' }, true, false],
    )
  })
})
