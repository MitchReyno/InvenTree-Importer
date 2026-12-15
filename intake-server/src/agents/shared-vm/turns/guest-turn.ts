// One paired session turn on an established TLS connection: greeting, command validation,
// the journaled turn and its terminal outcome. The entrypoint owns the transport.
import { systemClock } from '#/time/clock.ts'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { TLSSocket } from 'node:tls'
import { vmAgentProfile, vmToolProfile } from '#/processing/session-policy.ts'
import { sessionManifest } from '#/agents/shared-vm/session-manifest.ts'
import { syntheticTurn, type SyntheticResult } from '#/agents/session/synthetic-turn.ts'
import { evidenceRequest } from '#/agents/shared-vm/evidence/evidence-request.ts'
import { guestEvidenceReplyLimit, Frames, protocol } from '#/agents/shared-vm/frames.ts'
import {
  commandDigest,
  journalTurn,
  recordedOutcome,
  writeNewDurably,
  type TurnOutcome,
} from '#/agents/shared-vm/journal.ts'
import { nativeTurnOutcome } from './native-outcome.ts'
import { finalFrame, probeAnswer, type TurnEnd } from './turn-end.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import {
  RAW_OUTPUT_FIELD,
  receivedCutoff,
  trailerBytes,
} from '#/agents/shared-vm/raw-output-trailer.ts'
import { nativeTurn } from './native-turn.ts'
import { providerRoute } from '#/agents/shared-vm/lane-binding.ts'
import { isolatedToolTurnAt, TOOL_WORKER_SOCKET } from '#/agents/shared-vm/tool-client.ts'
import { discardLog, type EventLog } from '#/events/log.ts'
import { turnPolicy, writeTurnPolicy } from './turn-policy.ts'
import {
  commandCredential,
  sameCredential,
  turnCredential,
  type LaneBinding,
  type TurnCredential,
} from '#/agents/shared-vm/lane-binding.ts'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

export interface GuestTurnOptions {
  /** The provider this peer serves, if any. */
  provider: 'claude' | 'codex' | undefined
  /** True for the paired supervisor of a tool worker. */
  isolated: boolean
  /** True when the VM-side launcher confirms worker removal through `reapPath`. */
  reapProof: boolean
  /** Parent of each lineage's private session directory and journal. */
  sessionsRoot: string
  /** Receipt the VM-side launcher reads to confirm worker removal. */
  reapPath: string
  /** The turn's egress policy file. */
  policyPath: string
  /** Replaces the provider runner; the default follows `isolated`. */
  runNative?: typeof nativeTurn
  /** Replaces the synthetic runner. */
  runSynthetic?: typeof syntheticTurn
  /** Told once the coordinator has claimed this connection with its first packet. */
  onClaimed?: () => void
  /** The VM's total memory, which the coordinator sizes concurrent turns by; absent if unread. */
  memoryBytes?: number
  /** The lane the keeper started this guest for, and what it mounted. */
  lane: LaneBinding
  /** On a probe lane, the keeper's removal records, read-only and opened by run. */
  removalRecords?: string
  /** Where the turn's records go; none are kept by default. */
  log?: EventLog
}

/** How long a reap probe waits for its proof to appear. */
const REAP_PROOF_WAIT_MS = 12_000

/**
 * The command's credential, checked against this guest's lane. A turn runs only the command
 * naming exactly what this guest mounted, on a lane started for a turn. A probe mounts nothing and
 * serves a command of its route whatever version it names; a command recorded before commands
 * named their run has none.
 */
function laneCredential(
  command: Record<string, unknown>,
  lane: LaneBinding,
  probe: boolean,
): TurnCredential | undefined {
  const credential = commandCredential(command.credential)
  if (probe) {
    if (command.credential !== undefined && credential?.route !== lane.route) {
      throw new Error('credential_mismatch')
    }
    return credential
  }
  if (lane.selector === 'probe' || lane.credential_missing) {
    throw new Error('credential_mismatch')
  }
  if (!credential || !sameCredential(credential, turnCredential(lane))) {
    throw new Error('credential_mismatch')
  }
  return credential
}

/** The removal record of the command's run, when this probe guest can read the keeper's. */
function removalRecord(directory: string | undefined, credential: TurnCredential | undefined) {
  if (!directory || !credential) {
    return undefined
  }
  return join(directory, credential.run_id + '.removed')
}

/** Whether a file exists; anything else than its absence, such as an unreadable one, rejects. */
async function recordExists(path: string) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** Whether the run's removal record, or the tool supervisor's digest-bound receipt, is there. */
async function workerRemoved(
  record: string | undefined,
  receipt: string | undefined,
  digest: string,
) {
  if (record && (await recordExists(record).catch(() => false))) {
    return true
  }
  if (!receipt) {
    return false
  }
  return (await readFile(receipt, 'utf8').catch(() => undefined)) === digest + '\n'
}

/** The provider's opening from a native turn command, or `invalid_opening`. */
function nativeOpening(command: Record<string, unknown>) {
  if (
    typeof command.text !== 'string' ||
    typeof command.instructions !== 'string' ||
    !Array.isArray(command.tools) ||
    command.tools.some((tool) => typeof tool !== 'string') ||
    // Absent means a fresh conversation; anything else present must name one to resume.
    (command.resume !== undefined &&
      (typeof command.resume !== 'string' || command.resume.length === 0))
  ) {
    throw new Error('invalid_opening')
  }
  return {
    text: command.text,
    instructions: command.instructions,
    tools: command.tools as string[],
    resume: command.resume as string | undefined,
  }
}

/** Serves exactly one turn or terminal probe on `socket`, then ends it. */
export async function serveGuestTurn(socket: TLSSocket, options: GuestTurnOptions) {
  const { provider, isolated, reapProof, lane } = options
  const frames = new Frames(socket)
  // The cutoff counts from here, so transit and any wait before dispatch only shorten it.
  const greetedAt = performance.now()
  await frames.send({
    reapProof,
    ready: protocol,
    terminalProbe: true,
    builtinTools: isolated,
    evidenceFiles: isolated,
    evidenceRelease: isolated ? 1 : undefined,
    // This supervisor publishes each tool turn's egress policy from the command.
    turnPolicy: isolated,
    claudeSubscription: lane.route === 'claude',
    apiKeyProvider: lane.route.endsWith('-key') ? provider : undefined,
    codexSubscription: lane.route === 'codex',
    // This image's credential services answer the read-only provider status.
    providerStatus: true,
    // And they read each provider's model list on a catalogue connection.
    modelCatalog: true,
    // And they take credential commands from the paired worker on a command connection.
    credentialCommands: true,
    // And send a turn's raw output record after its final frame when the command asks.
    [RAW_OUTPUT_FIELD]: true,
    memoryBytes: options.memoryBytes,
    // The offer this guest was started for and the version it mounted; the coordinator admits
    // it only on that offer, for the waiter it was started for.
    lane,
  })
  const received = await frames.read()
  // The cutoff travels beside the command, so the journal digests the command the coordinator
  // recorded, and a recovery probe, which never carries it, still matches.
  const { [RAW_OUTPUT_FIELD]: rawOutputField, ...packet } = received
  options.onClaimed?.()
  const probe = 'inspectTerminal' in packet
  if (
    probe &&
    (!packet.inspectTerminal ||
      typeof packet.inspectTerminal !== 'object' ||
      Array.isArray(packet.inspectTerminal))
  ) {
    throw new Error('invalid_probe')
  }
  const command = probe ? (packet.inspectTerminal as Record<string, unknown>) : packet
  if (
    command.protocol !== protocol ||
    typeof command.attemptId !== 'string' ||
    !uuid.test(command.attemptId) ||
    typeof command.lineage !== 'string' ||
    !uuid.test(command.lineage) ||
    typeof command.turn !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(command.turn)
  ) {
    throw new Error('invalid_turn')
  }
  const manifest = sessionManifest(command.manifest)
  if (
    isolated
      ? !vmToolProfile(manifest.profile_id)
      : !['synthetic-session/1', 'shared-vm-agent/1'].includes(manifest.profile_id)
  ) {
    throw new Error('invalid_profile')
  }
  if (
    vmAgentProfile(manifest.profile_id)
      ? !manifest.agent ||
        manifest.agent.provider !== provider ||
        providerRoute(manifest.agent.provider, manifest.agent.authentication) !== lane.route
      : provider !== undefined || lane.route !== 'none'
  ) {
    throw new Error('wrong_guest_route')
  }
  // Validated before any effect; probes inspect a finished turn and change no policy.
  if (isolated && !probe && command.evidenceRelease !== 1) {
    throw new Error('runner_evidence_release_unsupported')
  }
  const policy = isolated && !probe ? turnPolicy(manifest, command.protected_hosts) : undefined
  const identity = { lineage: command.lineage, attemptId: command.attemptId, turn: command.turn }
  const cwd = join(options.sessionsRoot, identity.lineage)
  const path = join(cwd, command.attemptId + '-' + command.turn)
  if (probe) {
    const removed = removalRecord(options.removalRecords, laneCredential(command, lane, true))
    if (packet.requireReap === true) {
      const receipt = reapProof ? path + '.reaped' : undefined
      if (!removed && !receipt) {
        throw new Error('reap_proof_unavailable')
      }
      const digest = commandDigest(command)
      const deadline = Date.now() + REAP_PROOF_WAIT_MS
      // The keeper writes the record, and the receipt, only once the run's containers are gone;
      // a probe can arrive before that.
      while (!(await workerRemoved(removed, receipt, digest))) {
        if (Date.now() >= deadline || socket.destroyed) {
          throw new Error('unconfirmed_worker_removal')
        }
        await delay(100)
      }
      await frames.send({ terminalOutcome: 'worker_removed' })
      socket.end()
      return
    }
    // The record first: once the run's containers are gone, its journal can't change, so a
    // journal read after it is final.
    const runRemoved = removed !== undefined && (await recordExists(removed))
    const outcome = await recordedOutcome(path, command).catch((error: unknown) => {
      // Removal settles a missing or incomplete outcome. A failed read could hide a
      // terminal result, so leave that attempt pending reconciliation.
      const absent = (error as NodeJS.ErrnoException).code === 'ENOENT'
      const incomplete = error instanceof Error && error.message === 'turn_requires_reconciliation'
      if (runRemoved && (absent || incomplete)) {
        return undefined
      }
      throw error
    })
    await frames.send(outcome ? probeAnswer(outcome) : { terminalOutcome: 'worker_removed' })
    socket.end()
    return
  }
  // Decoded before the session directory, reap receipt or journal exists.
  const opening = manifest.profile_id === 'synthetic-session/1' ? undefined : nativeOpening(command)
  laneCredential(command, lane, false)
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  const abort = new AbortController()
  // Set only when this turn ran; a journaled replay has only the recorded outcome.
  let ran: TurnEnd | undefined
  // Only a native turn whose coordinator asked for it keeps a record.
  const cutoff = opening ? receivedCutoff(rawOutputField, () => greetedAt) : undefined
  const rawOutput = cutoff === undefined ? undefined : new RawOutputSink(cutoff)
  // A closed connection drops the record; the outcome it can no longer send is journaled.
  abort.signal.addEventListener('abort', () => rawOutput?.discard(), { once: true })
  socket.once('close', () => abort.abort())

  const execute = async (): Promise<TurnOutcome> => {
    if (reapProof) {
      // This directory is visible only to the paired supervisor and the VM-side launcher. The
      // claim is on disk before the worker acts, so a receipt still due survives a guest crash.
      await writeNewDurably(
        options.reapPath,
        commandDigest(command) +
          ' ' +
          identity.lineage +
          '/' +
          identity.attemptId +
          '-' +
          identity.turn +
          '\n',
      )
    }
    if (opening) {
      let pending = Promise.resolve()

      const request = (body: Record<string, unknown>) => {
        const result = pending.then(async () => {
          try {
            await frames.send(body)
            return await frames.read(
              isolated && evidenceRequest(body.mcp) ? guestEvidenceReplyLimit : undefined,
            )
          } catch (error) {
            abort.abort()
            throw error
          }
        })
        pending = result.then(
          () => {},
          () => {},
        )
        return result
      }

      ran = await nativeTurnOutcome({
        // The egress proxy allows only provider hosts until this file exists.
        publishPolicy: policy ? () => writeTurnPolicy(options.policyPath, policy) : undefined,
        run: async () => {
          const runNative =
            options.runNative ??
            (isolated
              ? isolatedToolTurnAt(
                  TOOL_WORKER_SOCKET,
                  turnCredential(lane),
                  options.log ?? discardLog(systemClock),
                )
              : nativeTurn)
          await runNative(
            {
              manifest,
              cwd,
              signal: abort.signal,
              identity,
              ...(rawOutput ? { rawOutput } : {}),
            },
            opening,
            request,
          )
        },
      })
      return ran.outcome
    } else {
      await frames.send({ started: true })
      if ((await frames.read()).ok !== true) {
        throw new Error('start_refused')
      }
      const resume = typeof command.resume === 'string' ? command.resume : undefined
      // A synthetic turn that fails, like a provider turn, ends as a journaled outcome, so the
      // coordinator settles it instead of waiting on a turn that will never report.
      const end = await nativeTurnOutcome({
        run: () =>
          (options.runSynthetic ?? syntheticTurn)(
            { resume },
            { cwd, manifest },
            async (tool, args) => {
              await frames.send({ tool, args })
              const reply = await frames.read()
              if (!reply.result || typeof reply.result !== 'object') {
                throw new Error('invalid_tool_reply')
              }
              return reply.result as SyntheticResult
            },
          ),
      })
      // A synthetic turn has no provider, so it reports no provider error.
      const { providerError: _none, ...synthetic } = end
      ran = synthetic
      return ran.outcome
    }
  }

  const outcome = await journalTurn(path, command, execute, abort.signal)
  // A replayed turn has no record. Otherwise it is finalized only once the final frame is sent,
  // so nothing the record needs, the tool worker's trailer included, runs ahead of the outcome.
  if (!ran) {
    rawOutput?.discard()
  }
  try {
    await frames.send(finalFrame(ran ?? { outcome }))
  } catch (error) {
    rawOutput?.discard()
    throw error
  }
  const record = ran && rawOutput ? await rawOutput.take() : undefined
  const bytes = record && trailerBytes(record, 'final')
  if (bytes) {
    await frames.sendBytes(bytes).catch(() => {})
  }
  socket.end()
}
