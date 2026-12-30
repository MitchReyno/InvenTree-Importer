import {
  valueRef,
  type ProcessingFieldDto,
  type RecordValue,
  type ReliedField,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { BATCH, fakeLotGroup, OWNER } from './fake-lot-group.ts'
import type { Row } from './fake-tables.ts'

/** The lead session, and the Research and Images sessions of the first lot and the second. */
export const LEAD = testId('2', 1)
export const [RESEARCH, IMAGES, OTHER_RESEARCH] = [testId('2', 2), testId('2', 3), testId('2', 4)]
export const [LOT, OTHER_LOT] = [testId('1', 1), testId('1', 2)]
export const EVIDENCE = { evidence_id: testId('d', 1), version_id: testId('c', 1) }

export interface FakeProposal {
  id: string
  /** The session that published it. */
  by: string
  /** What it relies on: observations, or other proposals. */
  on: readonly string[]
  fields?: readonly ProcessingFieldDto[]
  kind?: string
  /** The lot the lead's own proposal is about, which its job doesn't say. */
  about?: string
  /** The values of its lot it names. */
  names?: Partial<Record<ReliedField, RecordValue>>
}

const JOBS = [
  { id: LEAD, subject_id: null, stage: 'examine' },
  { id: RESEARCH, subject_id: LOT, stage: 'research' },
  { id: IMAGES, subject_id: LOT, stage: 'images' },
  { id: OTHER_RESEARCH, subject_id: OTHER_LOT, stage: 'research' },
]

/**
 * A batch whose sessions published `proposals`, each resting on observations or on another. The
 * statements that ask what a change leaves stale, and whom to tell, are answered from them, after
 * the test's own `routes`.
 */
export function fakeDependents(
  proposals: readonly FakeProposal[],
  { routes: own = [] }: { routes?: readonly Route[] } = {},
) {
  const state = {
    /** Whether this deployment has Processing. */
    visible: true,
    /** Sessions that have ended. */
    ended: [] as string[],
    /** The parts of its lot's identity now, by each session's job. */
    pinned: {} as Record<string, readonly string[]>,
    /** The evidence the lead has, or was told was deleted. */
    known: [] as string[],
    /** The lot each observation is in. */
    lots: {} as Record<string, string>,
    /** The lot's observation-set version. */
    version: '3',
  }
  const stale = () => fake.tables.processing_proposal_stale!
  const current = () =>
    proposals.filter(({ id }) => !stale().some(({ proposal_id }) => proposal_id === id))
  const live = (id: string) => !state.ended.includes(id)
  const resting = (ids: unknown) =>
    current()
      .filter(({ on }) => on.some((id) => (ids as unknown[]).includes(id)))
      .map(({ by, fields = [], id }) => ({ id, lineage: by, fields: [...fields] }))
  const lotOf = (job: string) => JOBS.find(({ id }) => id === job)!.subject_id
  /** `RELIED_FIELDS`: a facts record rests on its quantity only where the caller counts that. */
  const reliedFields = ({ fields = [], kind }: FakeProposal, factsQuantity: boolean) =>
    kind === 'examine-facts/1' && !factsQuantity
      ? fields.filter((field) => field !== 'quantity')
      : fields
  const routes: Route[] = [
    ...own,
    // `selectProposalsVisible`
    { match: 'has_table_privilege', reply: () => [{ visible: state.visible }] },
    // `selectLineageFacts`
    {
      match: 'SELECT b.actor_id,b.target_id,b.target_context_id',
      reply: () => [OWNER],
    },
    // `selectProposalsCitingProposals`
    { match: 'unnest($2::uuid[]) AS stale(id)', reply: ([, ids]) => resting(ids) },
    // `selectProposalsOnFields`: those on the subject's fields, and those directly on them
    {
      match: 'WITH direct AS',
      reply: ([, subject, fields], text) => {
        const factsQuantity = !text.includes("- 'quantity'")
        const direct = current().filter(
          (proposal) =>
            (lotOf(proposal.by) ?? proposal.about) === subject &&
            reliedFields(proposal, factsQuantity).some((field) =>
              (fields as unknown[]).includes(field),
            ),
        )
        const found = direct.map(({ by, id }) => ({ id, lineage: by }))
        const known = direct.map(({ id }) => id)
        return [...found, ...resting(known).filter(({ id }) => !known.includes(id))]
      },
    },
    // `selectReliedValues`
    {
      match: "jsonb_to_recordset(p.relies_on->'values')",
      reply: ([, lots]) =>
        current().flatMap(({ by, id, names = {} }) => {
          const lot = lotOf(by)
          if (lot === null || !(lots as unknown[]).includes(lot)) {
            return []
          }
          return Object.entries(names).map(([field, value]) => ({
            id,
            lineage: by,
            lot_id: lot,
            field,
            ref: valueRef(lot, field as ReliedField, value),
          }))
        }),
    },
    // `selectProposalsOnObservations`: no identity where it stands
    {
      match: 'unnest($2::text[]) AS altered(id)',
      reply: ([, ids, identityStands]) =>
        resting(ids).filter(({ id }) => {
          const { kind = '' } = proposals.find((proposal) => proposal.id === id)!
          const identity = ['examine-identity/2', 'research-identity/1'].includes(kind)
          return !(identityStands && identity)
        }),
    },
    // `selectProposalsCitingObservation` and `selectProposalsCitingEvidence`
    { match: "'evidence_observation_id',$1::text", reply: ([id]) => resting([id]) },
    { match: 'cited.source->>', reply: ([, , observations]) => resting(observations) },
    // `selectEvidenceSourceIds`: every observation is on the one photo
    {
      match: 'AS observations,',
      reply: () => [
        { versions: [EVIDENCE.version_id], observations: Object.keys(state.lots), notes: [] },
      ],
    },
    // `selectEvidenceLeadKnows`
    {
      match: 'SELECT DISTINCT v.evidence_id FROM public.media_version v',
      reply: ([, , ids]) =>
        state.known
          .filter((id) => (ids as unknown[]).includes(id))
          .map((evidence_id) => ({ evidence_id })),
    },
    // `selectObservationVersion`
    {
      match: 'SELECT v.evidence_id, o.evidence_version_id AS version_id',
      reply: ([id]) => (String(id) in state.lots ? [EVIDENCE] : []),
    },
    // `selectActiveLotsOf` and `selectActiveLotsOfObservation`
    {
      match: 'FROM public.capture_lot_evidence_observation',
      reply: ([asked]) =>
        [asked]
          .flat()
          .flatMap((id) => (String(id) in state.lots ? [{ lot_id: state.lots[String(id)] }] : [])),
    },
    // `selectProposalKinds` and `selectProposalLineages`
    {
      match: "'schema_version' AS kind",
      reply: ([ids]) =>
        proposals
          .filter(({ id }) => (ids as unknown[]).includes(id))
          .map(({ id, kind }) => ({ id, kind: kind ?? 'research/1' })),
    },
    {
      match: "='examine-facts/1' AS facts",
      reply: ([ids]) =>
        proposals
          .filter(({ id }) => (ids as unknown[]).includes(id))
          .map(({ by, id, kind }) => ({
            id,
            lineage: by,
            lead: by === LEAD,
            facts: kind === 'examine-facts/1',
          })),
    },
    // `selectLotSessionJobs` and `selectLiveLeadJob`
    {
      match: "WHERE j.subject_id=$1 AND j.stage IN ('research','images')",
      reply: ([lot]) => JOBS.filter(({ id, subject_id }) => subject_id === lot && live(id)),
    },
    {
      match: "j.stage='examine' AND j.subject_id IS NULL",
      reply: () => (live(LEAD) ? [{ id: LEAD }] : []),
    },
    // `selectLineagesPinningProposals`
    {
      match: 'parts.ids && $2::text[]',
      reply: ([, ids]) =>
        Object.entries(state.pinned)
          .filter(([, pinned]) => pinned.some((id) => (ids as unknown[]).includes(id)))
          .map(([lineage, pinned]) => ({ lineage, pinned: [...pinned] })),
    },
    // `selectHeldLots`: no group works on these lots
    { match: 'g.lineage_id AS group_lineage', reply: () => [] },
    // The stale rows, whichever repository function writes them
    {
      match: 'INSERT INTO public.processing_proposal_stale',
      reply: ([ids, reason]) => {
        for (const proposal_id of ids as string[]) {
          stale().push({ proposal_id, reason })
        }
        return []
      },
    },
    // `selectAttemptStage`, `selectBatchRevision` and `selectObservationSetVersion`
    {
      match: 'SELECT j.stage FROM public.processing_attempt a',
      reply: () => [{ stage: 'examine' }],
    },
    {
      match: 'SELECT revision::text AS revision FROM public.capture_batch',
      reply: () => [{ revision: '7' }],
    },
    {
      match: 'SELECT observation_set_version::text AS version',
      reply: () => [{ version: state.version }],
    },
  ]
  const fake = fakeLotGroup(
    {
      processing_job: JOBS.map((job) => ({ ...job, batch_id: BATCH, state: 'running' })),
      agent_session: JOBS.map(({ id }, index) => ({
        attempt_id: testId('a', index + 1),
        session_lineage_id: id,
        session_state: 'running',
      })),
    },
    routes,
  )
  /** Each stale proposal with why, by ID. */
  const staled = () =>
    Object.fromEntries(stale().map(({ proposal_id, reason }) => [proposal_id, reason]))
  /** What each session was told since: the items of its inbox, in order. */
  const items = (lineage: string): Row[] =>
    fake
      .find('agent_session_inbox', { session_lineage_id: lineage })
      .map(({ payload }) => payload as Row)
  return { ...fake, items, staled, state }
}
