// A guest's journalled command and failed turn ends, and the probe's and the replay's reads of
// its entry, shared by the unit and functional journal tests.
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { awaitRecordedEnd, journalTurnEnd, type JournalFiles } from '#/agents/shared-vm/journal.ts'
import { journalEnvelope, type TurnEnd } from '#/agents/shared-vm/turn-end.ts'
import { pollClock } from './detail-clock.ts'

// A guest's turn command, and the failed turn ends it records (guest-turn.ts). The memory kill is
// a tool supervisor's entry, produced on the tool route (child-lifecycle.ts:533, read only there,
// native-turn.ts:76–77); the Claude failed result's provider error is produced on either route
// (session-adapters.ts:289–296).
export const command = { turn: '1', lineage: 'lineage', text: 'opening' }

export const memoryKill: TurnEnd = { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' }

export const outcomeAlone: TurnEnd = { outcome: 'agent_turn_failed' }

// The codec's journal rules for a Claude route, as the guest passes them.
export const claude = journalEnvelope('claude')

export async function journalRoot(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'turn-detail-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, path: join(root, 'attempt-1') }
}

/** The guest's probe read (guest-turn.ts) of a complete entry, under a signal that never ends. */
export function probed(path: string, files?: JournalFiles) {
  return awaitRecordedEnd(path, command, {
    envelope: claude,
    files,
    signal: new AbortController().signal,
  })
}

/**
 * The guest's probe read of an entry that never completes: the probe reads it, arms its poll, and
 * gives up only when the test then ends its signal, as the coordinator's closed connection does.
 */
export async function probedUntilAbandoned(
  polls: ReturnType<typeof pollClock>,
  path: string,
  files?: JournalFiles,
) {
  const abandoned = new AbortController()
  const target = polls.count + 1
  const probe = awaitRecordedEnd(path, command, {
    envelope: claude,
    files,
    signal: abandoned.signal,
  })
  void probe.catch(() => {})
  try {
    await polls.armedBefore(target, probe)
  } finally {
    abandoned.abort()
  }
  return probe
}

/** The guest's read of a replayed command (guest-turn.ts), which must not run the turn again. */
export function replayed(path: string, files?: JournalFiles) {
  return journalTurnEnd(path, command, async () => assert.fail('executed twice'), {
    envelope: claude,
    files,
  })
}

/** What a probe and a replayed command each read for the entry at `path`. */
export async function recovered(path: string, files?: JournalFiles) {
  const probe = await probed(path, files)
  const replay = await replayed(path, files)
  return { probe, replay }
}

/** The files in the journal's directory, by name. */
export async function entries(root: string) {
  return (await readdir(root)).sort()
}
