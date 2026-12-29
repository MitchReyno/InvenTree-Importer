import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { valueRef, type BriefEntryDto, type ReliedField } from '@invimport/contracts'
import {
  captureLot,
  captureSnapshot,
  processingJob,
  processingSnapshot,
} from '@invimport/contracts/testing'
import App from './App'
import { snapshots } from './queries/snapshots'
import { agentSettings } from './test/agent-settings'
import { appServer, fakeSockets, identity, warmUpBatchRoute } from './test/app-feature'
import { matchLot, matchOutcome } from './test/match'
import { builtinModelCatalog } from './test/model-catalog'
import { render } from './test/render'
import {
  at,
  attemptHeader,
  briefRef,
  citedPhoto,
  H,
  history as sessionHistory,
  historyBrief,
  researchBriefEntries,
  status,
} from './test/session-history'

type Dropped = Extract<BriefEntryDto, { kind: 'dropped_amendment' }>

beforeAll(warmUpBatchRoute)

afterEach(() => {
  snapshots.clear()
  sessionStorage.clear()
  history.replaceState(null, '', location.pathname + location.search)
})

const given: Dropped = {
  kind: 'dropped_amendment',
  use: 'context_only',
  lot_id: H.lot,
  proposal_id: H.part,
  stale_reason: 'answer_received',
  fields: ['mpn'],
  proposal: {
    schema_version: 'research-identity/1',
    subject_id: H.lot,
    summary: 'Read the reel’s label',
    sources: [citedPhoto],
    relies_on: { fields: ['identity', 'research'], sources: [citedPhoto] },
    resolution: 'resolved',
    mpn: 'ATmega328P-AUR',
    mpn_evidence: { confidence: 'high', sources: [citedPhoto] },
  },
  withheld: null,
}
/** Another, whose photo was deleted. */
const withheld: Dropped = {
  ...given,
  proposal_id: '80000000-0000-4000-8000-000000000088',
  stale_reason: 'evidence_removed',
  fields: ['manufacturer'],
  proposal: null,
  withheld: 'evidence_deleted',
}

const lotMatch: BriefEntryDto = {
  kind: 'match',
  match: matchLot({
    lot_id: H.lot,
    identity: { kind: 'examine', proposal_id: H.proposal },
    // Examine's search, one as each amendment was merged, then one without both.
    identity_revision: '4',
    generation: '4',
    settled_generation: '4',
    merged: [
      { field: 'mpn', value: 'ATmega328P-AU', stage: 'examine', proposal_id: H.proposal },
      { field: 'manufacturer', value: 'Microchip', stage: 'examine', proposal_id: H.proposal },
    ],
    keys: [{ kind: 'mpn', mpn: 'ATmega328P-AU', manufacturer: 'Microchip' }],
    verdict: 'none',
    searched_at: at(3),
    outcome: matchOutcome({ lot_id: H.lot }),
  }),
}

function blank<F extends ReliedField>(field: F) {
  return {
    field,
    value: null,
    from: null,
    used: 'blank' as const,
    ref: valueRef(H.lot, field, null),
  }
}

const values: BriefEntryDto = {
  kind: 'values',
  lot_id: H.lot,
  values: [blank('quantity'), blank('packaging'), blank('date_code'), blank('condition')],
}

/** After the answer and the correction the brief holds. */
const QUEUED = 4

/** A Research brief whose lot lost both, each entry in its section and counted there. */
function briefWithDropped() {
  const entries = researchBriefEntries().flatMap((entry) =>
    entry.kind === 'identity' ? [lotMatch, given, withheld, entry, values] : [entry],
  )
  const added: Record<string, number> = { match: 3, identity: 1 }
  const read = historyBrief(entries, { minute: QUEUED })
  const sections = read.brief.sections.map(({ name, count }) => ({
    name,
    count: count + (added[name] ?? 0),
  }))
  return { ...read, brief: { ...read.brief, sections } }
}

/** A server whose lot has a Research session that started from that brief. */
function researchedServer() {
  const brief = briefWithDropped()
  const server = appServer()
  server.batch = captureSnapshot({
    id: H.batch,
    title: 'Spill',
    actor_id: identity.actor_id,
    target_context_id: identity.target_context_id,
    revision: '7',
    lots: [captureLot({ id: H.lot, label: 'Packet A' })],
  })
  server.on('GET /api/v1/batches/{id}/processing', () =>
    processingSnapshot(server.batch, {
      jobs: [
        processingJob({
          id: H.job,
          subject_id: H.lot,
          stage: 'research',
          state: 'running',
          session_state: 'running',
          attempt_id: H.attempt,
        }),
      ],
    }),
  )
  server.on('GET /api/v1/batches/{id}/processing/{jobId}/history', () =>
    sessionHistory([status(1, 5, 'Reading the brief')], {
      attempts: [attemptHeader({ queued_at: at(QUEUED) })],
      briefs: [{ ...briefRef(H.attempt, QUEUED), sections: brief.brief.sections }],
    }),
  )
  server.on('GET /api/v1/batches/{id}/processing/{jobId}/attempts/{attemptId}/brief', () => brief)
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  server.on('GET /api/v1/agent-settings', () => settings)
  server.on('GET /api/v1/agents/models', () => builtinModelCatalog(settings))
}

test('a session’s brief says what each dropped amendment gave, or that it is left out, and why', async () => {
  const user = userEvent.setup()
  researchedServer()
  fakeSockets()
  location.hash = `${H.batch}/processing/research/sessions/${H.job}`
  render(<App />)

  const conversation = await screen.findByRole('list', { name: 'Session conversation' })
  const brief = within(conversation).getByRole('group', { name: /^Brief at start/ })
  await user.click(brief.querySelector('summary')!)

  const dropped = await within(brief).findByRole('list', { name: 'No longer in the identity' })
  const [shown, leftOut, ...others] = within(dropped).getAllByRole('listitem')
  expect(others).toEqual([])
  expect(shown).toBeVisible()
  expect(shown).toHaveTextContent('Read the reel’s label (MPN ATmega328P-AUR)')
  expect(shown).toHaveTextContent('stale because an answer changed what it relied on')
  expect(leftOut).toHaveTextContent(
    'An amendment to manufacturer. What it said is left out because its evidence was deleted',
  )
  expect(leftOut).toHaveTextContent('stale because evidence it cited was deleted or left the lot')
})
