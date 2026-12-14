// One paired session turn on an established TLS connection: greeting, command validation,
// the journaled turn and its terminal outcome. The entrypoint owns the transport.
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { TLSSocket } from 'node:tls'
import { vmAgentProfile, vmToolProfile } from '#/processing/session-policy.ts'
import { sessionManifest } from './session-manifest.ts'
import { syntheticTurn, type SyntheticResult } from '#/agents/session/synthetic-turn.ts'
import { evidenceRequest } from './evidence-request.ts'
import { guestEvidenceReplyLimit, Frames, protocol } from './frames.ts'
import {
  awaitRecordedEnd,
  commandDigest,
  commitTurnEnd,
  DEADLINE_FIELD,
  DETAIL_ANSWER_RESERVE_MS,
  DETAIL_REPORT_RESERVE_MS,
  DETAIL_WRITE_BUDGET_MS,
  detailDeadline,
  recordedEnd,
  settledBy,
  type JournalFiles,
  writeNewDurably,
} from './journal.ts'
import { nativeTurnOutcome } from './native-outcome.ts'
import { finalFrame, journalEnvelope, probeAnswer, type TurnEnd } from './turn-end.ts'
import { RawOutputSink } from '#/agents/raw-output.ts'
import { RAW_OUTPUT_FIELD, receivedCutoff, trailerBytes } from './raw-output-trailer.ts'
import { nativeTurn } from './native-turn.ts'
import { isolatedToolTurn } from './tool-client.ts'
import { turnPolicy, writeTurnPolicy } from './turn-policy.ts'
import {
  commandCredential,
  sameCredential,
  turnCredential,
  type LaneBinding,
  type TurnCredential,
} from './lane-binding.ts'

/**
 * How long a probe waits for an entry its original guest is still completing, such as a detail
 * record being synced after that guest's connection dropped. The coordinator's probe budget
 * (`JOURNAL_PROBE_MS`) closes the connection sooner if it ends first, which ends this wait too.
 */
const PROBE_ENTRY_WAIT_MS = 12_000

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

export interface GuestTurnOptions {
  /** The subscription this peer serves, if any. */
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
  /** The journal's file operations, the file-system boundary its tests hold or fail; `node:fs`. */
  journalFiles?: JournalFiles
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
    claudeSubscription: provider === 'claude',
    codexSubscription: provider === 'codex',
    // This image's credential services answer the read-only provider status.
    providerStatus: true,
    // And they read each provider's model list on a catalogue connection.
    modelCatalog: true,
    // And they take credential commands from the paired worker on a command connection.
    credentialCommands: true,
    // And send a turn's raw output record after its final frame when the command asks.
    [RAW_OUTPUT_FIELD]: true,
    // And take the host's remaining budget beside the command, for optional detail I/O.
    [DEADLINE_FIELD]: true,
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
    [DEADLINE_FIELD]: deadlineField,
    ...packet
  } = received
  // When the host stops waiting for this turn or probe; unknown from an older coordinator.
  const hostDeadline = receivedDeadline(deadlineField, greetedAt)
  // A record is read only while an answer still fits before the host's deadline.
  const readBy = hostDeadline === undefined ? -Infinity : hostDeadline - DETAIL_ANSWER_RESERVE_MS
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
    provider &&
    !(
      vmAgentProfile(manifest.profile_id) &&
      manifest.agent?.provider === provider &&
      manifest.agent.authentication === 'subscription'
    )
  ) {
    throw new Error('wrong_guest_route')
  }
  // Validated before any effect; probes inspect a finished turn and change no policy.
  if (isolated && !probe && command.evidenceRelease !== 1) {
    throw new Error('runner_evidence_release_unsupported')
  }
  const policy = isolated && !probe ? turnPolicy(manifest, command.protected_hosts) : undefined
  const identity = { lineage: command.lineage, attemptId: command.attemptId, turn: command.turn }
  // A recorded provider error is checked against the route the turn ran on.
  const journal = {
    envelope: journalEnvelope(manifest.agent?.provider),
    ...(options.journalFiles ? { files: options.journalFiles } : {}),
  }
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
    // journal read after it is final, and an incomplete entry isn't waited for.
    const runRemoved = removed !== undefined && (await recordExists(removed))
    const reading = runRemoved
      ? recordedEnd(path, command, { ...journal, readBy, signal: closedSignal(socket) })
      : awaitRecordedEnd(path, command, {
          ...journal,
          readBy,
          waitBy: performance.now() + PROBE_ENTRY_WAIT_MS,
          signal: AbortSignal.any([AbortSignal.timeout(PROBE_ENTRY_WAIT_MS), closedSignal(socket)]),
        })
    const end = await reading.catch((error: unknown) => {
      // Removal settles a missing or incomplete outcome. A failed read could hide a
      // terminal result, so leave that attempt pending reconciliation.
      const absent = (error as NodeJS.ErrnoException).code === 'ENOENT'
      const incomplete = error instanceof Error && error.message === 'turn_requires_reconciliation'
      if (runRemoved && (absent || incomplete)) {
        return undefined
      }
      throw error
    })
    await frames.send(end ? probeAnswer(end) : { terminalOutcome: 'worker_removed' })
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

  const execute = async (): Promise<TurnEnd> => {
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
          const runNative = options.runNative ?? (isolated ? isolatedToolTurn : nativeTurn)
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
      return ran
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
      return ran
    }
  }

  // A replayed command gets the recorded end, with its detail when the entry has a record.
  const { end, detail } = await commitTurnEnd(path, command, execute, {
    ...journal,
    signal: abort.signal,
    readBy,
  })
  // A replayed turn has no record.
  if (!ran) {
    rawOutput?.discard()
  }
  // The record usually lands first, so the relay's teardown after the report keeps it. It gets
  // only time the report and trailer can spare before the host's deadline and the cutoff, and
  // none when the host sent no deadline; a slower record keeps publishing in the background.
  if (hostDeadline !== undefined) {
    const deadline = detailDeadline(
      performance.now(),
      DETAIL_WRITE_BUDGET_MS,
      hostDeadline - DETAIL_REPORT_RESERVE_MS,
      cutoff === undefined ? undefined : cutoff - DETAIL_REPORT_RESERVE_MS,
    )
    await settledBy(detail, deadline)
  }
  // The raw-output record is finalized only once the final frame is sent, so nothing the record
  // needs, the tool worker's trailer included, runs ahead of the outcome.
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

/** Aborts once `socket` closes, as the coordinator's probe deadline closes it. */
function closedSignal(socket: TLSSocket) {
  const closed = new AbortController()
  if (socket.destroyed) {
    closed.abort()
  } else {
    socket.once('close', () => closed.abort())
  }
  return closed.signal
}

/** The host's deadline from the milliseconds it had left, counted from `from`, or undefined. */
function receivedDeadline(field: unknown, from: number) {
  return typeof field === 'number' && Number.isSafeInteger(field) && field >= 0
    ? from + field
    : undefined
}
