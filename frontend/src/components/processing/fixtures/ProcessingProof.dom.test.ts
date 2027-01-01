import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { validationIssues } from '@invimport/contracts'
import { examineRefusals } from '#/test/examine-server-rules'

const VARIANTS = ['', '?groups', '?images=interrupted', '?images=vm-crash', '?examined'] as const

/** Fails with the contract's own issues, so a fixture drift names its field. */
function validate(name: Parameters<typeof validationIssues>[0], value: unknown) {
  expect(validationIssues(name, value)).toEqual([])
}

/** The proof's reads under a query string; its variants are read when the module loads. */
async function proofUnder(search: string) {
  window.history.replaceState(null, '', `/${search}`)
  vi.resetModules()
  return import('./ProcessingProof')
}

afterEach(() => window.history.replaceState(null, '', '/'))

describe.each(VARIANTS)('the proof fixture%s', (search) => {
  it('serves only reads the contracts accept, agreeing on host and continuation', async () => {
    const proof = await proofUnder(search)
    const snapshot = proof.proofSnapshot()
    validate('ProcessingSnapshot', snapshot)
    validate('CaptureSnapshot', proof.proofBatch())
    const proposals = snapshot.jobs.flatMap((job) => job.proposals)
    const examineBatch = {
      ...proof.proofBatch(),
      proposals: new Map(proposals.map((item) => [item.id, item.value.schema_version])),
    }
    for (const proposal of proposals) {
      const value = proposal.value
      if (
        value.schema_version === 'examine-identity/2' ||
        value.schema_version === 'examine-facts/1'
      ) {
        expect(examineRefusals(value, examineBatch), proposal.id).toEqual([])
      }
    }
    const list = proof.proofSessions()
    validate('AgentSessionList', list)
    const history = proof.proofHistory()
    const compared: string[] = []
    for (const job of snapshot.jobs.filter((job) => job.session_state)) {
      const page = await history(snapshot.batch_id, job.id)
      validate('SessionHistory', page)
      const current = page.session.attempts.find(
        (attempt) => attempt.id === page.session.current_attempt_id,
      )!
      const row = list.sessions.find((row) => row.job_id === job.id)
      if (!row || current.id !== job.attempt_id) {
        continue
      }

      // The list, the history and the Processing read describe the same attempt alike.
      const facts = (read: { runs_on?: unknown; web?: unknown; continuation?: unknown }) => ({
        job: job.id,
        runs_on: read.runs_on,
        web: read.web,
        continuation: read.continuation,
      })

      expect(facts(row)).toEqual(facts(current))
      expect(facts({ ...current, continuation: job.continuation })).toEqual(facts(current))
      compared.push(job.stage)
    }
    // The Images session (the crash variants' host attempt) and the Examine one are compared.
    expect(compared).toEqual(expect.arrayContaining(['examine', 'images']))
  })

  it('serves every read while paused, then resumed, as Pause and Resume leave it', async () => {
    const proof = await proofUnder(search)
    for (const pause of [true, false]) {
      await proof.proofPause.pauseAll(pause)
      const snapshot = proof.proofSnapshot()
      validate('ProcessingSnapshot', snapshot)
      validate('AgentSessionList', proof.proofSessions())
      const history = proof.proofHistory()
      for (const job of snapshot.jobs.filter((job) => job.session_state)) {
        validate('SessionHistory', await history(snapshot.batch_id, job.id))
      }
      expect(snapshot.paused ?? false).toBe(pause)
    }
  })
})

/**
 * The advice every read gives the crashed Images session, written out from what the server
 * projects for an interruption (`recoveryFor`): its continuation's advice, not the stored text.
 */
const CRASH_RECOVERY = {
  '?images=interrupted': 'Send the session a message to continue it.',
  '?images=vm-crash': "This session can't continue. Start a fresh session.",
} as const

describe.each(Object.entries(CRASH_RECOVERY))('the proof fixture%s', (search, recovery) => {
  it('gives the projected recovery on the summary reads and the details read', async () => {
    const proof = await proofUnder(search)
    const list = proof.proofSessions()
    const row = list.sessions.find((item) => item.stage === 'images' && item.failure)
    expect(row?.failure?.recovery).toBe(recovery)
    const snapshot = proof.proofSnapshot()
    const images = snapshot.jobs.find((job) => job.id === row!.job_id)!
    const page = await proof.proofHistory()(snapshot.batch_id, images.id)
    const current = page.session.attempts.find(
      (attempt) => attempt.id === page.session.current_attempt_id,
    )
    expect(current?.failure?.recovery).toBe(recovery)
    expect(proof.proofFailure().recovery).toBe(recovery)
  })
})

describe('the proof page', () => {
  afterEach(() => {
    cleanup()
    window.location.hash = ''
  })

  it('shows Processing from the fixture reads', async () => {
    const proof = await proofUnder('')
    render(createElement(proof.ProcessingProof))

    expect(
      await screen.findAllByText(/Checking the LM358 datasheet/, undefined, { timeout: 5000 }),
    ).not.toHaveLength(0)
  })

  it('shows the Agents page from the fixture session list', async () => {
    const proof = await proofUnder('')
    window.location.hash = '#agents'
    render(createElement(proof.ProcessingProof))

    expect(await screen.findByRole('heading', { name: 'Agents', level: 1 })).toBeVisible()
    expect(await screen.findAllByText(/Comparing two supplier listings/)).not.toHaveLength(0)
  })
})
