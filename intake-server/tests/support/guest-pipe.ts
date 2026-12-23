// One guest turn handler over an in-memory pipe, with the test as its coordinator: no TLS, relay or
// child process, so a unit test can send it any packet and read what it answers.
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { duplexPair } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert } from 'vitest'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import type { LaneBinding } from '#/agents/shared-vm/lane-binding.ts'
import { serveGuestTurn, type GuestTurnOptions } from '#/agents/shared-vm/turns/guest-turn.ts'
import { sessionLeadInputManifest } from '#/processing/session-input.ts'
import { notedMedia } from './noted-media.ts'

export const pipeLane: LaneBinding = {
  selector: 'default',
  route: 'claude',
  version_id: 'f'.repeat(32),
  run_id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  credential_missing: false,
}

export const pipeAgent = {
  provider: 'claude',
  authentication: 'subscription',
  model: 'claude-test',
} as const

/** What a coordinator that takes refusals and failed inbox reads adds to its packet. */
export const asksFaults = { turn_faults: 1 }

/** A command the piped guest accepts: a plain turn, unless `profile` names another. */
export function pipeCommand(
  profile: Parameters<typeof sessionLeadInputManifest>[2] = {
    id: 'shared-vm-agent/1',
    web: { public_pages: false, prefer_datasheets: false },
    agent: pipeAgent,
    settingsRevision: '1',
  },
) {
  const { capture, descriptor } = notedMedia()
  return {
    protocol,
    attemptId: randomUUID(),
    lineage: randomUUID(),
    turn: '1',
    manifest: sessionLeadInputManifest(capture, descriptor, profile),
    text: 'Opening',
    instructions: 'Rules',
    tools: [],
    credential: {
      route: pipeLane.route,
      version_id: pipeLane.version_id,
      run_id: pipeLane.run_id,
    },
  }
}

/** A guest on one end of a pipe, greeted, with the test as its coordinator on the other. */
export async function greetedGuest(t: TestHooks, options: Partial<GuestTurnOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'guest-turn-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const [guest, coordinator] = duplexPair()
  testCleanup(t).after(() => {
    guest.destroy()
    coordinator.destroy()
  })
  const frames = new Frames(coordinator)
  const served = serveGuestTurn(guest as unknown as TLSSocket, {
    provider: 'claude',
    isolated: false,
    reapProof: false,
    sessionsRoot: join(root, 'sessions'),
    reapPath: join(root, 'reap'),
    policyPath: join(root, 'policy.json'),
    lane: pipeLane,
    runNative: () => assert.fail('a provider was started'),
    ...options,
  }).then(
    () => 'served',
    (error: Error) => {
      // guest-main.ts closes the connection of a guest that rejects.
      guest.destroy()
      return error.message
    },
  )
  const greeting = await frames.read()
  return { root, frames, coordinator, served, greeting }
}
