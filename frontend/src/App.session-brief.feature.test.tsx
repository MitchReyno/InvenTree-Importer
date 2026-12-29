import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test } from 'vitest'
import type { BriefEntryDto } from '@invimport/contracts'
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
import { builtinModelCatalog } from './test/model-catalog'
import { render } from './test/render'
import {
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
    mpn: '1N4148W-7-F',
    mpn_evidence: { confidence: 'high', sources: [citedPhoto] },
  },
  withheld: null,
}
/** Another, whose photo was deleted. */
const withheld: Dropped = {
  ...given,
  proposal_id: H.observation2,
  stale_reason: 'evidence_removed',
  fields: ['manufacturer'],
  proposal: null,
  withheld: 'evidence_deleted',
}

/** A Research brief with both in its Match section, which comes before the identity. */
function briefWithDropped() {
  const entries = researchBriefEntries()
  const identityAt = entries.findIndex((entry) => entry.kind === 'identity')
  const read = historyBrief(entries.toSpliced(identityAt, 0, given, withheld))
  const sections = read.brief.sections.map((section) =>
    section.name === 'match' ? { ...section, count: 2 } : section,
  )
  return { ...read, brief: { ...read.brief, sections } }
}

/** A server whose lot has a Research session that started from that brief. */
function researchedServer() {
  const brief = briefWithDropped()
  const server = appServer()
  server.batch = captureSnapshot({
    id: H.batch,
    title: 'Diodes',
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
      briefs: [{ ...briefRef(), sections: brief.brief.sections }],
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
  expect(shown).toHaveTextContent('Read the reel’s label (MPN 1N4148W-7-F)')
  expect(shown).toHaveTextContent('stale because an answer changed what it relied on')
  expect(leftOut).toHaveTextContent(
    'An amendment to manufacturer. What it said is left out because its evidence was deleted',
  )
  expect(leftOut).toHaveTextContent('stale because evidence it cited was deleted or left the lot')
})
