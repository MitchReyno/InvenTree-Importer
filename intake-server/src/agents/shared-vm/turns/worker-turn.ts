import { clock } from '#/time/clock.ts'
import {
  commandCredential,
  guestProvider,
  laneFromEnvironment,
  providerRoute,
  sameCredential,
  turnCredential,
  type TurnCredential,
} from '#/agents/shared-vm/lane-binding.ts'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { startGuestProvider } from '#/agents/shared-vm/provider-proxy.ts'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { vmToolProfile } from '#/processing/sessions/session-policy.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { evidenceRequest } from '#/agents/shared-vm/evidence/evidence-request.ts'
import { Frames, guestEvidenceReplyLimit } from '#/agents/shared-vm/frames.ts'
import { nativeTurn } from './native-turn.ts'
import { sessionManifest } from '#/agents/shared-vm/session-manifest.ts'
import {
  evidenceDelivery,
  type EvidenceDelivery,
} from '#/agents/shared-vm/evidence/stage-evidence.ts'
import { workerFailure, workerFrame } from './turn-end.ts'
import { RawOutputSink } from '#/agents/raw-output/raw-output.ts'
import {
  RAW_OUTPUT_FIELD,
  receivedCutoff,
  trailerBytes,
} from '#/agents/shared-vm/raw-output-trailer.ts'
import { rawOutputHandshake } from '#/agents/shared-vm/tool-client.ts'

/** The container's startup path. Tests substitute only the mount root and loopback port. */
export async function openToolWorker(root = '/', port = 14316): Promise<ToolWorkerOptions> {
  const delivery = evidenceDelivery(process.env.INTAKE_VM_EVIDENCE_DELIVERY)
  const selected = guestProvider(process.env)
  if (!selected) {
    throw new Error('invalid_lane')
  }
  const lane = laneFromEnvironment(
    process.env,
    providerRoute(selected.provider, selected.authentication),
  )
  // The keeper waits for worker.sock before starting even a probe or missing-credential
  // supervisor. Such workers listen but cannot execute a turn without a mounted version.
  const { proxy } = await startGuestProvider(process.env, {
    port,
    egressRoot: join(root, 'run/egress'),
  })
  if (!proxy) {
    throw new Error('invalid_lane')
  }
  const server = createServer()
  try {
    server.listen(join(root, 'run/turn/worker.sock'))
    await once(server, 'listening')
  } catch (error) {
    proxy.close()
    throw error
  }
  return {
    ...selected,
    credential: turnCredential(lane),
    delivery,
    server,
    proxy,
    sessionsRoot: join(root, 'home/node/sessions'),
    runNative: (context, opening, request, tools, evidence) =>
      nativeTurn(context, opening, request, tools, evidence, root, port),
  }
}

export interface ToolWorkerOptions {
  credential: TurnCredential
  authentication?: 'subscription' | 'api_key'
  provider: 'claude' | 'codex'
  delivery: EvidenceDelivery
  /** Listening for the supervisor's one connection. */
  server: Server
  /** The provider proxy the turn reaches its provider through; closed after the turn. */
  proxy: { close(): unknown }
  sessionsRoot: string
  runNative?: typeof nativeTurn
  /** Whether the launcher enabled the raw output handshake; defaults to its environment. */
  rawOutputHandshake?: boolean
}

/**
 * The tool worker's whole life: take the supervisor's connection, run its turn, send how it
 * ended, end the connection, then close the provider proxy.
 */
export async function runToolWorker(options: ToolWorkerOptions) {
  const [socket] = (await once(options.server, 'connection')) as [Duplex]
  // The supervisor stamps the cutoff after connecting, so counting from here only shortens it.
  const acceptedAt = clock.now()
  options.server.close()
  const abort = new AbortController()
  socket.once('close', () => abort.abort())
  try {
    await serveWorkerTurn(socket, (frames, raw) =>
      workerTurn(frames, options, abort.signal, raw, acceptedAt),
    )
  } finally {
    options.proxy.close()
  }
}

async function workerTurn(
  frames: Frames,
  options: ToolWorkerOptions,
  signal: AbortSignal,
  raw: WorkerRawOutput,
  acceptedAt: number,
) {
  const message = await frames.read()
  // Kept only under the launcher's handshake, when the supervisor asked for it.
  const negotiates = options.rawOutputHandshake ?? rawOutputHandshake()
  const cutoff = negotiates ? receivedCutoff(message[RAW_OUTPUT_FIELD], acceptedAt) : undefined
  if (cutoff !== undefined) {
    raw.sink = new RawOutputSink(cutoff)
    signal.addEventListener('abort', () => raw.sink?.discard(), { once: true })
  }
  const manifest = sessionManifest(message.manifest)
  const identity = message.identity as SessionDriverContext['identity']
  const credential = commandCredential(message.credential)
  if (
    options.credential.version_id === null ||
    !credential ||
    !sameCredential(credential, options.credential) ||
    !vmToolProfile(manifest.profile_id) ||
    manifest.agent?.provider !== options.provider ||
    manifest.agent.authentication !== (options.authentication ?? 'subscription') ||
    !/^[0-9a-f-]{36}$/.test(identity.lineage)
  ) {
    throw new Error('invalid_tool_worker_route')
  }
  const cwd = join(options.sessionsRoot, identity.lineage)
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  let pending = Promise.resolve()

  const request = (body: Record<string, unknown>) => {
    const result = pending.then(async () => {
      await frames.send({ request: body })
      return frames.read(evidenceRequest(body.mcp) ? guestEvidenceReplyLimit : undefined)
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }

  await (options.runNative ?? nativeTurn)(
    { manifest, identity, cwd, signal, ...(raw.sink ? { rawOutput: raw.sink } : {}) },
    message.opening as SessionTurn,
    request,
    true,
    options.delivery,
  )
}

/**
 * Runs the tool worker's turn on its supervisor's connection, sends the frame for how the turn
 * ended and ends the connection. A pending reap sends nothing, so the supervisor confirms it.
 */
export async function serveWorkerTurn(
  socket: Duplex,
  turn: (frames: Frames, raw: WorkerRawOutput) => Promise<void>,
) {
  const frames = new Frames(socket)
  const raw: WorkerRawOutput = {}
  let capture: Promise<RawOutputCaptureDto | undefined> | undefined
  // Kept apart from the error, which may itself be `undefined`.
  let failed = false
  let failure: unknown
  try {
    await turn(frames, raw)
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      // A pending reap sends no terminal frame and keeps no record.
      raw.sink?.discard()
      socket.end()
      return
    }
    failed = true
    failure = error
  }
  // Finalized only once the terminal frame is sent, so it never runs ahead of the outcome; a
  // frame that couldn't be sent means no record.
  const sent = await frames
    .send(failed ? workerFailure(failure) : workerFrame({ outcome: 'done' }))
    .then(
      () => true,
      () => false,
    )
  if (sent) {
    capture = raw.sink?.take()
  } else {
    raw.sink?.discard()
  }
  try {
    const record = await capture
    const bytes = record && trailerBytes(record, 'worker')
    if (bytes) {
      await frames.sendBytes(bytes).catch(() => {})
    }
  } finally {
    socket.end()
  }
}

/** The worker's turn sink, set when the supervisor asked for the record under the handshake. */
export interface WorkerRawOutput {
  sink?: RawOutputSink
}
