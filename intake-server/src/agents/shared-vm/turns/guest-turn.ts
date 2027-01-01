// One paired session turn on an established TLS connection: greeting, command validation,
// the journaled turn and its terminal outcome. The entrypoint owns the transport.
import { clock, sleep } from '#/time/clock.ts'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { sessionManifest } from '#/agents/shared-vm/session-manifest.ts'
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
import { recordDetail, withRecordedDetail } from './journal-detail.ts'
import { finalFrame, probeAnswer, type TurnEnd } from './turn-end.ts'
import { RawOutputSink } from '#/agents/raw-output/raw-output.ts'
import {
  RAW_OUTPUT_FIELD,
  receivedCutoff,
  trailerBytes,
} from '#/agents/shared-vm/raw-output-trailer.ts'
import type { nativeTurn } from './native-turn.ts'
import {
  GuestTurnRefusal,
  sendRefusal,
  speaksTurnFaults,
  TURN_FAULTS_FIELD,
  TURN_FAULTS_VERSION,
} from './turn-faults.ts'
import { providerRoute } from '#/agents/shared-vm/lane-binding.ts'
import { isolatedToolTurnAt, TOOL_WORKER_SOCKET } from '#/agents/shared-vm/tool-client.ts'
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
  /** The provider this peer serves. */
  provider: 'claude' | 'codex'
  /** True when the VM-side launcher confirms worker removal through `reapPath`. */
  reapProof: boolean
  /** Parent of each lineage's private session directory and journal. */
  sessionsRoot: string
  /** Receipt the VM-side launcher reads to confirm worker removal. */
  reapPath: string
  /** The turn's egress policy file. */
  policyPath: string
  /** Replaces the provider runner; the default is the tool worker's. */
  runNative?: typeof nativeTurn
  /** Told once the coordinator has claimed this connection with its first packet. */
  onClaimed?: () => void
  /** The VM's total memory, which the coordinator sizes concurrent turns by; absent if unread. */
  memoryBytes?: number
  /** The lane the keeper started this guest for, and what it mounted. */
  lane: LaneBinding
  /** On a probe lane, the keeper's removal records, read-only and opened by run. */
  removalRecords?: string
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
      throw new GuestTurnRefusal('credential_mismatch')
    }
    return credential
  }
  if (lane.selector === 'probe' || lane.credential_missing) {
    throw new GuestTurnRefusal('credential_mismatch')
  }
  if (!credential || !sameCredential(credential, turnCredential(lane))) {
    throw new GuestTurnRefusal('credential_mismatch')
  }
  return credential
}

/** The command's sealed manifest, refused when this build can't read it. */
function guestManifest(value: unknown) {
  try {
    return sessionManifest(value)
  } catch (error) {
    throw new GuestTurnRefusal('invalid_manifest', { cause: error })
  }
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
    throw new GuestTurnRefusal('invalid_opening')
  }
  return {
    text: command.text,
    instructions: command.instructions,
    tools: command.tools as string[],
    resume: command.resume as string | undefined,
  }
}

/** What the turn learns about its coordinator's connection, for the refusal it may end with. */
interface CoordinatorLink {
  /** The coordinator asked to be told why its turn or probe is refused. */
  wantsRefusal: boolean
  /** The first request that failed, which the turn's own error is then only the abort of. */
  requestFailure?: unknown
}

/**
 * Serves exactly one turn or terminal probe on `socket`, then ends it. A refusal is told to a
 * coordinator that asked, then rejects as it always did; the caller closes the connection.
 */
export async function serveGuestTurn(socket: TLSSocket, options: GuestTurnOptions) {
  const frames = new Frames(socket)
  const link: CoordinatorLink = { wantsRefusal: false }
  try {
    await serveTurn(socket, frames, options, link)
  } catch (error) {
    if (link.wantsRefusal) {
      await sendRefusal(socket, frames, link.requestFailure ?? error)
    }
    throw error
  }
}

async function serveTurn(
  socket: TLSSocket,
  frames: Frames,
  options: GuestTurnOptions,
  link: CoordinatorLink,
) {
  const { provider, reapProof, lane } = options
  // The cutoff counts from here, so transit and any wait before dispatch only shorten it.
  const greetedAt = clock.now()
  await frames.send({
    reapProof,
    ready: protocol,
    terminalProbe: true,
    builtinTools: true,
    evidenceFiles: true,
    evidenceRelease: 1,
    // This supervisor publishes each turn's egress policy from the command.
    turnPolicy: true,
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
    // And say why a turn or probe is refused, and take a failed inbox read, when it asks.
    [TURN_FAULTS_FIELD]: TURN_FAULTS_VERSION,
    memoryBytes: options.memoryBytes,
    // The offer this guest was started for and the version it mounted; the coordinator admits
    // it only on that offer, for the waiter it was started for.
    lane,
  })
  const received = await frames.read()
  // The cutoff travels beside the command, so the journal digests the command the coordinator
  // recorded, and a recovery probe, which never carries it, still matches.
  const {
    [RAW_OUTPUT_FIELD]: rawOutputField,
    [TURN_FAULTS_FIELD]: turnFaultsField,
    ...packet
  } = received
  link.wantsRefusal = speaksTurnFaults(turnFaultsField)
  options.onClaimed?.()
  const probe = 'inspectTerminal' in packet
  if (
    probe &&
    (!packet.inspectTerminal ||
      typeof packet.inspectTerminal !== 'object' ||
      Array.isArray(packet.inspectTerminal))
  ) {
    throw new GuestTurnRefusal('invalid_probe')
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
    throw new GuestTurnRefusal('invalid_turn')
  }
  const manifest = guestManifest(command.manifest)
  if (!vmAgentProfile(manifest.profile_id)) {
    throw new GuestTurnRefusal('invalid_profile')
  }
  if (
    !manifest.agent ||
    manifest.agent.provider !== provider ||
    providerRoute(manifest.agent.provider, manifest.agent.authentication) !== lane.route
  ) {
    throw new GuestTurnRefusal('wrong_guest_route')
  }
  // Validated before any effect; probes inspect a finished turn and change no policy.
  if (!probe && command.evidenceRelease !== 1) {
    throw new GuestTurnRefusal('runner_evidence_release_unsupported')
  }
  const policy = probe ? undefined : turnPolicy(manifest, command.protected_hosts)
  const identity = { lineage: command.lineage, attemptId: command.attemptId, turn: command.turn }
  const cwd = join(options.sessionsRoot, identity.lineage)
  const path = join(cwd, command.attemptId + '-' + command.turn)
  if (probe) {
    const removed = removalRecord(options.removalRecords, laneCredential(command, lane, true))
    if (packet.requireReap === true) {
      const receipt = reapProof ? path + '.reaped' : undefined
      if (!removed && !receipt) {
        throw new GuestTurnRefusal('reap_proof_unavailable')
      }
      const digest = commandDigest(command)
      const deadline = clock.now() + REAP_PROOF_WAIT_MS
      // The keeper writes the record, and the receipt, only once the run's containers are gone;
      // a probe can arrive before that.
      // TODO(#1000): a record found after the deadline is still sent as proof.
      while (!(await workerRemoved(removed, receipt, digest))) {
        if (clock.now() >= deadline || socket.destroyed) {
          throw new GuestTurnRefusal('unconfirmed_worker_removal')
        }
        await sleep(100)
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
      if (absent || incomplete) {
        throw new GuestTurnRefusal('turn_outcome_missing', { cause: error })
      }
      throw error
    })
    await frames.send(
      outcome
        ? probeAnswer(await withRecordedDetail(path, command, outcome, provider))
        : { terminalOutcome: 'worker_removed' },
    )
    socket.end()
    return
  }
  // Decoded before the session directory, reap receipt or journal exists.
  const opening = nativeOpening(command)
  laneCredential(command, lane, false)
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  const abort = new AbortController()
  // Set only when this turn ran; a replay reads its end from the journal.
  let ran: TurnEnd | undefined
  // Only a turn whose coordinator asked for it keeps a record.
  const cutoff = receivedCutoff(rawOutputField, greetedAt)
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
    let pending = Promise.resolve()

    const request = (body: Record<string, unknown>) => {
      const result = pending.then(async () => {
        try {
          await frames.send(body)
          return await frames.read(evidenceRequest(body.mcp) ? guestEvidenceReplyLimit : undefined)
        } catch (error) {
          link.requestFailure ??= error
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
          options.runNative ?? isolatedToolTurnAt(TOOL_WORKER_SOCKET, turnCredential(lane))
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
  }

  const outcome = await journalTurn(path, command, execute, abort.signal)
  // A replayed turn has no record. Otherwise it is finalized only once the final frame is sent,
  // so nothing the record needs, the tool worker's trailer included, runs ahead of the outcome.
  let end: TurnEnd
  if (ran) {
    end = ran
    // Before the report: the containers can be removed as soon as the connection closes.
    await recordDetail(path, command, end)
  } else {
    rawOutput?.discard()
    end = await withRecordedDetail(path, command, outcome, provider)
  }
  try {
    await frames.send(finalFrame(end))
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
