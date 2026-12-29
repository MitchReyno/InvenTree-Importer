import type {
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchCandidateDto,
  MatchKeyDto,
  MatchIdentityDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/digest.ts'
import type { MatchResult } from '#/processing/match/outcome.ts'
import { keysDigest } from '#/processing/match/state.service.ts'
import { fakeLotClaim } from './fake-lot-claim.ts'
import { BATCH, LOTS } from './fake-lot-group.ts'
import { fakeManualBatch, observation, selection } from './fake-manual-batch.ts'
import { FAKE_BINDING, FAKE_STREAM } from './fake-media-batch.ts'
import type { Row } from './fake-tables.ts'
import { matchResult, UNBOUND } from './match-results.ts'
import { MPN } from './known-parts.ts'

type PartChoice = CaptureSnapshotDto['parts'][number]['choice']
type DraftSpec = Extract<PartChoice, { mode: 'create' }>['spec']

/** The Part the lots are drafted as, and one that is an existing InvenTree Part. */
export const [DRAFTED, EXISTING] = [testId('9', 21), testId('9', 22)]
export const [PART_PK, MAKER_PK] = ['144', '7']
const SOURCE = testId('9', 30)
const [PART_READ, MAKER_READ, CATEGORY_READ] = [testId('8', 11), testId('8', 12), testId('8', 13)]
const SCOPE = {
  batch_id: BATCH,
  target_id: FAKE_BINDING.targetId,
  target_context_id: FAKE_BINDING.targetContextId,
}
const record = (observation_id: string, model: string, pk: string) => ({
  observation_id,
  target_context_id: FAKE_BINDING.targetContextId,
  model,
  pk,
})

/** A draft of a new Part with this MPN, by the maker InvenTree has. */
export const draftOf = (mpn: string) =>
  ({
    mode: 'create',
    spec: {
      name: 'Resistor',
      category: record(CATEGORY_READ, 'category', '81'),
      parameters: [],
      manufacturer: { company: record(MAKER_READ, 'company', MAKER_PK), mpn },
      supplier: null,
      tags: [],
    },
  }) as unknown as PartChoice
export const existing = {
  mode: 'set',
  value: record(PART_READ, 'part', PART_PK),
} as unknown as PartChoice

/** The keys a draft of this MPN is searched by. */
export const keysOf = (mpn: string): MatchKeyDto[] => [
  { kind: 'mpn', mpn, manufacturer: 'Yageo', manufacturer_pk: MAKER_PK },
]

/** A company InvenTree has; a drafted one has no key yet. */
const pkOf = (company?: object) => (company && 'pk' in company ? company.pk : null)

/** What of a draft its binding follows. */
const identifying = ({ name, manufacturer, supplier }: DraftSpec) => ({
  name,
  mpn: manufacturer?.mpn ?? null,
  manufacturer: pkOf(manufacturer?.company),
  sku: supplier?.sku ?? null,
  supplier: pkOf(supplier?.company),
})

/**
 * Three lots the operator added as one drafted Part, each searched by its MPN and cleared. The
 * capture is `fakeManualBatch`'s, so a decision's edits are made for real; Match, the queue and
 * the media are `fakeLotClaim`'s.
 */
export function fakeMatchBatch() {
  const subject = (id: string, kind: 'lot' | 'part', label: string) => ({
    batch_id: BATCH,
    id,
    kind,
    label,
    revision: '1',
    agent_session_id: null,
  })
  const inBatch = (rows: Row[]) => rows.map((row) => ({ ...row, ...SCOPE }))
  const manual = fakeManualBatch({
    tables: {
      capture_batch: [
        {
          ...SCOPE,
          id: BATCH,
          source_id: SOURCE,
          actor_id: FAKE_BINDING.actorId,
          title: 'Bench',
          revision: '2',
          archived: false,
          stream_id: FAKE_STREAM,
          updated_at: new Date('2026-01-01T00:00:00.000Z'),
          creation_notices: null,
        },
      ],
      capture_source: [
        {
          id: SOURCE,
          namespace_key: `native_batch:${SOURCE}`,
          created_by: FAKE_BINDING.actorId,
        },
      ],
      capture_subject: [
        subject(DRAFTED, 'part', 'Resistor'),
        subject(EXISTING, 'part', '10k resistor 0603'),
        ...LOTS.map(({ lot }, index) => subject(lot, 'lot', `Lot ${index + 1}`)),
      ],
      capture_part: [DRAFTED, EXISTING].map((id) => ({ batch_id: BATCH, id, kind: 'part' })),
      capture_lot: LOTS.map(({ lot }, index) => ({
        batch_id: BATCH,
        id: lot,
        kind: 'lot',
        source_id: SOURCE,
        contribution_key: testId('f', index + 1),
        part_subject_id: DRAFTED,
        origin: 'operator',
        agent_session_id: null,
        operator_edited: false,
        reexamine: false,
        excluded_reason: null,
        excluded_at: null,
        formed_at: new Date('2026-01-01T00:00:00.000Z'),
        estimated_quantity: null,
        quantity_basis: null,
        observation_set_version: '0',
        changed_revision: '1',
      })),
      capture_note: [],
      capture_observation: inBatch([
        observation(PART_READ, 'part', PART_PK, '10k resistor 0603'),
        observation(MAKER_READ, 'company', MAKER_PK, 'Yageo'),
        observation(CATEGORY_READ, 'category', '81', 'Resistors'),
      ]),
      capture_selection: inBatch([
        selection(1, DRAFTED, 'choice', draftOf(MPN)),
        selection(2, EXISTING, 'choice', existing),
      ]),
    },
  })
  const capture = manual.tables
  const lotRow = (lot: unknown) => capture.capture_lot!.find(({ id }) => id === lot)!
  /** `processing_match_binding` for an operator's lot. */
  const bindingOf = (lot: unknown): MatchBindingDto => {
    const { origin, part_subject_id } = lotRow(lot)
    const kept = capture
      .capture_selection!.filter((row) => row.subject_id === part_subject_id)
      .sort((a, b) => Number(b.version) - Number(a.version))[0]?.value
    const choice = (typeof kept === 'string' ? JSON.parse(kept) : kept) as PartChoice | undefined
    const operator = origin !== 'agent'
    return {
      part_subject_id: part_subject_id as string | null,
      part_pk: choice?.mode === 'set' ? choice.value.pk : null,
      operator,
      draft:
        operator && choice?.mode === 'create'
          ? sha256(canonicalRecord(identifying(choice.spec))).toString('hex')
          : null,
    }
  }
  const state = {
    /** Examine's stable identity of each lot it identified. */
    stable: new Map<unknown, string>(),
    /** The proposals that opened a question, by question. */
    opened: new Map<unknown, string[]>(),
    /** What this deployment's role may read. */
    role: { match: true },
  }
  const claim = fakeLotClaim({
    routes: [
      // `selectReliedValues`: no output names a value of the lot's
      { match: "jsonb_to_recordset(p.relies_on->'values')", reply: () => [] },
      { match: "has_table_privilege('processing_match', 'SELECT')", reply: () => [state.role] },
      // `selectBinding` and `updateMatchBinding`
      {
        match: 'SELECT public.processing_match_binding($1)',
        reply: ([lot]) => [{ binding: bindingOf(lot) }],
      },
      {
        match: 'SET binding=public.processing_match_binding($1)',
        reply: ([lot_id]) => {
          matchOf(lot_id).binding = bindingOf(lot_id)
          return []
        },
      },
      // `upsertMatchSearching`
      {
        match: 'INSERT INTO public.processing_match\n',
        reply: ([lot_id, , identity_bytes, identity_revision, digest, , next, waits]) => {
          const row = matchOf(lot_id) ?? entered(lot_id, { state: next, waits })
          const search_generation = String(Number(row.search_generation) + 1)
          Object.assign(row, {
            search_generation,
            identity_bytes,
            identity_revision,
            identity_content_digest: digest,
            binding: bindingOf(lot_id),
          })
          return [{ generation: search_generation }]
        },
      },
      // `driftedLots`, for the operator's live lots, but for the looks PostgreSQL leaves out
      {
        match: 'WITH looked AS',
        reply: ([, , , limit]) =>
          claim.tables
            .processing_match!.filter(
              (row) =>
                row.search_generation === row.settled_generation &&
                (JSON.stringify(row.binding) !== JSON.stringify(bindingOf(row.lot_id)) ||
                  claim.find('processing_match_question', {
                    id: row.question_id,
                    state: 'open',
                    kind: 'contribution',
                  }).length > 0),
            )
            .slice(0, Number(limit))
            .map(({ lot_id }) => ({ lot_id, batch_id: BATCH, stream_id: FAKE_STREAM })),
      },
      // `selectContributionApprovals`: no round has added any of these lots
      { match: 'JOIN public.executor_operation o', reply: () => [] },
      // `streamHeads`
      {
        match: 'SELECT id, head::text AS head, now()::text AS at',
        reply: () =>
          claim.tables.ui_stream!.map(({ id, head }) => ({ id, head, at: '2026-01-01 00:00:00' })),
      },
      // `selectStableLotIdentity`
      {
        match: 'JOIN public.capture_lot l ON l.id=$2',
        reply: ([, lot]) => (state.stable.has(lot) ? [{ id: state.stable.get(lot) }] : []),
      },
      // `selectRequestOf`, `selectRequestBytes`, `selectSearchResult` and `selectOpenQuestionRequest`
      {
        match: "::jsonb->'identity')-'notes'=$2::jsonb",
        reply: ([lot_id, identity]) =>
          claim
            .find('processing_match_search', { lot_id })
            .filter(({ request_bytes }) => {
              const { notes: _notes, ...searched } = (
                JSON.parse(String(request_bytes)) as { identity: MatchIdentityDto }
              ).identity
              return canonicalRecord(searched) === canonicalRecord(JSON.parse(String(identity)))
            })
            .slice(-1),
      },
      {
        match:
          /^SELECT (request_bytes|result_bytes,result_digest) FROM public\.processing_match_search/,
        reply: ([lot_id, generation]) =>
          claim
            .find('processing_match_search', { lot_id })
            .filter((row) => String(row.generation) === generation),
      },
      {
        match: 'SELECT q.binding, q.generation::text AS generation, s.request_bytes',
        reply: ([id]) =>
          claim
            .find('processing_match_question', { id, state: 'open' })
            .map(({ binding, lot_id, generation }) => ({
              binding,
              generation: String(generation),
              request_bytes: searchAt(lot_id, generation)?.request_bytes,
            })),
      },
      // `selectQuestionProposals`
      {
        match: 'FROM public.processing_identity_work_settlement WHERE question_id=$1',
        reply: ([id]) => (state.opened.get(id) ?? []).map((proposal_id) => ({ proposal_id })),
      },
      // `selectTargetContext` and `selectOutcomeSessions`: no session has started on a lot
      {
        match: /^select "current_context_id" from "target"/,
        reply: () => [[FAKE_BINDING.targetContextId]],
      },
      {
        match: "AS c(change)\n         WHERE x.session_lineage_id=j.id AND x.kind='revision'",
        reply: () => [],
      },
      // `updateQuestionClosed`
      {
        match: 'UPDATE public.processing_match_question SET state=$2, closed_at=now()',
        reply: ([id, next]) => {
          for (const row of claim.find('processing_match_question', { id, state: 'open' })) {
            Object.assign(row, { state: next, closed_at: 'now' })
          }
          return []
        },
      },
      // `updateMatchReopened`, `updateMatchDecided` and `updateMatchHeld`
      {
        match: /UPDATE public\.processing_match SET state=\$4, waits=\$5/,
        reply: ([lot_id, outcome_revision, question_id, next, waits]) => {
          Object.assign(matchOf(lot_id), { outcome_revision, question_id, state: next, waits })
          return []
        },
      },
      {
        match: /UPDATE public\.processing_match SET state=\$3, waits=\$4/,
        reply: ([lot_id, outcome_revision, next, waits]) => {
          Object.assign(matchOf(lot_id), {
            outcome_revision,
            question_id: null,
            state: next,
            waits,
          })
          return []
        },
      },
      {
        match: /UPDATE public\.processing_match SET state=\$2, waits=\$3/,
        reply: ([lot_id, next, waits]) => {
          Object.assign(matchOf(lot_id), { question_id: null, state: next, waits })
          return []
        },
      },
      { match: /^(SAVEPOINT|RELEASE SAVEPOINT) match_/, reply: () => [] },
      // The capture, kept by the manual batch
      {
        match:
          /^(?!.*\b(processing_\w+|media_\w+|agent_session_(lineage|inbox)|agent_session s|ui_\w+)\b).*\bcapture_\w+/s,
        reply: async (values, text) => (await manual.pool.query(text, [...values])).rows,
      },
    ],
  })
  /** The row of a lot Match is searching for the first time. */
  const entered = (lot: unknown, change: Row): Row => {
    const row = {
      ...matchOf(LOTS[1]!.lot),
      lot_id: lot,
      ...change,
      search_generation: '0',
      settled_generation: '0',
      outcome_revision: '0',
      question_id: null,
    }
    claim.tables.processing_match!.push(row)
    return row
  }
  const matchOf = (lot: unknown) => claim.find('processing_match', { lot_id: lot })[0]!
  const searchAt = (lot_id: unknown, generation: unknown) =>
    claim
      .find('processing_match_search', { lot_id })
      .find((row) => String(row.generation) === String(generation))
  const searchOf = (lot_id: unknown) => searchAt(lot_id, matchOf(lot_id).search_generation)!
  for (const { lot } of LOTS) {
    matchOf(lot).binding = bindingOf(lot)
    const search = searchOf(lot)
    const request = JSON.parse(String(search.request_bytes)) as object
    search.request_bytes = Buffer.from(canonicalRecord({ ...request, keys: keysOf(MPN) }))
    search.request_digest = sha256(search.request_bytes as Buffer)
    search.keys_digest = keysDigest(keysOf(MPN))
    claim.find('processing_match_outcome', { lot_id: lot })[0]!.keys_digest = search.keys_digest
  }
  /** The lot's latest search settled, finding these; what it leads to is up to the test. */
  const find = (
    lot: string,
    candidates: MatchCandidateDto[],
    change: Partial<MatchResult> = {},
  ) => {
    const row = matchOf(lot)
    const generation = String(row.search_generation)
    const bytes = Buffer.from(
      canonicalRecord(
        matchResult({
          lot_id: lot,
          generation,
          keys: keysOf(MPN),
          candidates,
          verdict: candidates.length ? 'exact' : 'none',
          ...change,
        }),
      ),
    )
    // As `settleMatch` keeps a search that could not run
    const unavailable = change.searched === 'unavailable'
    Object.assign(searchOf(lot), {
      result_bytes: bytes,
      result_digest: sha256(bytes),
      settlement: unavailable ? 'unavailable' : 'settled',
      settled_at: '2026-01-01 00:00:00+00',
    })
    row.settled_generation = generation
    if (unavailable) {
      Object.assign(row, { state: 'unavailable', waits: ['research', 'images'] })
    }
  }
  /** The operator moves the lot onto another Part, or changes what a Part is. */
  const relink = (lot: string, part: string | null) => {
    lotRow(lot).part_subject_id = part
  }
  const choose = (part: string, value: PartChoice) => {
    const rows = capture.capture_selection!
    rows.push({
      ...selection(10 + rows.length, part, 'choice', value as never, String(rows.length + 1)),
      ...SCOPE,
    })
  }
  /** What the lot's latest search was asked for. */
  const requested = (lot: string) =>
    JSON.parse(String(searchOf(lot).request_bytes)) as {
      identity: { kind: string; revision?: string; proposal_id?: string }
      keys: MatchKeyDto[]
      reason: string
      generation: string
    }
  return {
    ...claim,
    ...state,
    bindingOf,
    capture,
    choose,
    found: find,
    lotRow,
    matchOf,
    relink,
    requested,
    UNBOUND,
  }
}
