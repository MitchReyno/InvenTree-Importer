import type { TLSSocket } from 'node:tls'
import { armDeadline, clock, sleep } from '#/time/clock.ts'
import type { Frames } from '#/agents/shared-vm/frames.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import {
  COMMAND_ANSWER_LIMIT,
  COMMAND_FRAME_LIMIT,
  commandAnswer,
  type CredentialCommand,
  type GuestCommandAnswer,
} from '#/agents/shared-vm/credentials/credential-command.ts'
import { serviceProvider } from './greeting.ts'
import { MAX_COMMAND_PEERS_PER_PROVIDER } from './limits.ts'
import type { BeginObservation, BridgePeers } from './peers.ts'

/** How long a credential command waits for its relay's connection when none is idle. */
const COMMAND_PEER_WAIT_MS = 500

/** Why a credential command got no guest answer, or the guest's own answer. */
export type BridgeCommandAnswer =
  | GuestCommandAnswer
  | {
      provider: StatusProvider
      // `timeout` and `lost` come after the command was sent, so the guest may have acted.
      outcome: 'vm_unreachable' | 'guest_outdated' | 'service_unavailable' | 'timeout' | 'lost'
    }

export interface CommandServiceOptions {
  commandAvailable?: () => void
  beginObservation?: BeginObservation
}

/** Credential commands to each provider's paired guest, one at a time per provider. */
export class CommandService {
  private readonly commandSockets = new Set<TLSSocket>()
  private readonly commandPeers = {
    claude: new Map<TLSSocket, Frames>(),
    codex: new Map<TLSSocket, Frames>(),
  }
  // Providers whose latest connection greeted with an earlier version of this service's protocol;
  // a current connection for the provider clears the mark.
  private readonly outdated = new Set<StatusProvider>()
  // Whether a credential command is running for each provider; a second is refused as busy.
  private readonly commandBorrowed = { claude: false, codex: false }

  /** `closing` ends every command under way when the bridge closes. */
  constructor(
    private readonly peers: BridgePeers,
    private readonly closing: Pick<AbortController, 'signal'>,
    private readonly options?: CommandServiceOptions,
  ) {}

  /** A command connection carries credential commands only, under its own allowance. */
  admit(socket: TLSSocket, frames: Frames, greeting: Record<string, unknown>) {
    const { commandPeers, commandSockets, commandBorrowed, options } = this
    const provider = serviceProvider(greeting)
    const admitted = commandPeers[provider].size + (commandBorrowed[provider] ? 1 : 0)
    if (admitted >= MAX_COMMAND_PEERS_PER_PROVIDER) {
      throw new Error('runner_capacity')
    }
    commandSockets.add(socket)
    socket.setTimeout(0)
    commandPeers[provider].set(socket, frames)
    this.outdated.delete(provider)
    options?.commandAvailable?.()
  }

  /** Its latest guest greeted with an earlier version of this service's protocol. */
  markOutdated(provider: StatusProvider) {
    this.outdated.add(provider)
  }

  forget(socket: TLSSocket) {
    this.commandSockets.delete(socket)
    this.commandPeers.claude.delete(socket)
    this.commandPeers.codex.delete(socket)
  }

  // An outdated service's connection is refused as soon as it greets, so with nothing else
  // connected the VM would look unreachable: the outdated mark is checked first. It stands until
  // a current connection of that service and provider is admitted.
  // TODO(#476): an image with no command service reads `service_unavailable`, not `guest_outdated`.
  private absentCommand(provider: StatusProvider): BridgeCommandAnswer {
    if (this.outdated.has(provider)) {
      return { provider, outcome: 'guest_outdated' }
    }
    if (!this.peers.vmReachable()) {
      return { provider, outcome: 'vm_unreachable' }
    }
    return { provider, outcome: 'service_unavailable' }
  }

  /** An idle command connection, waited for briefly when there is none. */
  private async commandPeer(provider: StatusProvider, signal: AbortSignal, deadlineAt: number) {
    const { commandPeers } = this
    const waitUntil = Math.min(clock.now() + COMMAND_PEER_WAIT_MS, deadlineAt)
    for (;;) {
      if (clock.now() >= deadlineAt || signal.aborted) {
        return undefined
      }
      const peer = commandPeers[provider].entries().next()
      if (!peer.done) {
        commandPeers[provider].delete(peer.value[0])
        return peer.value
      }
      if (clock.now() >= waitUntil) {
        return undefined
      }
      await sleep(Math.min(25, Math.ceil(waitUntil - clock.now())), { signal }).catch(() => {})
    }
  }

  /**
   * Sends one credential command to the provider's guest and waits at most `budgetMs` (or until
   * `workDeadline` when the channel supplies its monotonic deadline) for its answer. One runs at a
   * time per provider; another is refused as busy and is not queued. A command that expires before
   * starting its socket write returns `service_unavailable`; once delivery is attempted, expiry or
   * disconnect closes its connection and reports `timeout`/`lost` so the outcome stays unknown.
   */
  async credentialCommand(
    command: CredentialCommand,
    budgetMs: number,
    cancel?: AbortSignal,
    workDeadline?: number,
  ): Promise<BridgeCommandAnswer> {
    const { closing, commandBorrowed } = this
    const provider = command.provider
    if (commandBorrowed[provider]) {
      return { provider, outcome: 'busy' }
    }
    const deadlineAt = workDeadline ?? clock.now() + Math.max(0, budgetMs)
    // TODO(#1002): nothing has been sent yet, so this should answer `service_unavailable`.
    if (closing.signal.aborted || cancel?.aborted) {
      return { provider, outcome: 'timeout' }
    }
    if (clock.now() >= deadlineAt) {
      return { provider, outcome: 'service_unavailable' }
    }
    commandBorrowed[provider] = true
    const timerExpired = new AbortController()
    const cancelDeadline = armDeadline(deadlineAt, () => timerExpired.abort(), true)
    const deadline = AbortSignal.any([
      timerExpired.signal,
      closing.signal,
      ...(cancel ? [cancel] : []),
    ])
    try {
      const peer = await this.commandPeer(provider, deadline, deadlineAt)
      if (!peer) {
        if (closing.signal.aborted || cancel?.aborted) {
          return { provider, outcome: 'timeout' }
        }
        if (clock.now() >= deadlineAt || timerExpired.signal.aborted) {
          return { provider, outcome: 'service_unavailable' }
        }
        return this.absentCommand(provider)
      }
      return await this.exchangeCommand(
        provider,
        peer,
        command,
        deadline,
        timerExpired.signal,
        deadlineAt,
      )
    } finally {
      cancelDeadline()
      commandBorrowed[provider] = false
    }
  }

  private async exchangeCommand(
    provider: StatusProvider,
    [socket, frames]: [TLSSocket, Frames],
    command: CredentialCommand,
    deadline: AbortSignal,
    timerExpired: AbortSignal,
    deadlineAt: number,
  ): Promise<BridgeCommandAnswer> {
    const { commandPeers, options } = this
    if (clock.now() >= deadlineAt || timerExpired.aborted) {
      commandPeers[provider].set(socket, frames)
      return { provider, outcome: 'service_unavailable' }
    }
    if (deadline.aborted) {
      commandPeers[provider].set(socket, frames)
      return { provider, outcome: 'timeout' }
    }

    // A late answer is dropped with its connection.
    const abandon = () => socket.destroy()

    deadline.addEventListener('abort', abandon, { once: true })
    let attempted = false
    try {
      const observe = options?.beginObservation?.(
        provider,
        'kind' in command && command.kind === 'key' ? 'api_key' : 'subscription',
      )
      if (clock.now() >= deadlineAt || timerExpired.aborted) {
        commandPeers[provider].set(socket, frames)
        return { provider, outcome: 'service_unavailable' }
      }
      if (deadline.aborted) {
        commandPeers[provider].set(socket, frames)
        return { provider, outcome: 'timeout' }
      }
      // Mark attempted delivery before starting the socket write so pending-write expiry or
      // disconnect reports `timeout`/`lost` rather than a proven zero-write `service_unavailable`.
      attempted = true
      await frames.send({ credential_command: command }, COMMAND_FRAME_LIMIT)
      const frame = await frames.read(COMMAND_ANSWER_LIMIT)
      if (deadline.aborted || clock.now() >= deadlineAt) {
        throw new Error('command_timeout')
      }
      if (!('credential_answer' in frame) || Object.keys(frame).length !== 1) {
        throw new Error('invalid_credential_answer')
      }
      const answer = commandAnswer(command, frame.credential_answer)
      if ('default' in answer) {
        // TODO(#999): this database wait is not bounded by the command deadline.
        await observe?.(answer.default)
        if (deadline.aborted || clock.now() >= deadlineAt) {
          throw new Error('command_timeout')
        }
      }
      // TODO(#1212): the connection may have closed during the database wait.
      commandPeers[provider].set(socket, frames)
      return answer
    } catch {
      socket.destroy()
      if (deadline.aborted || clock.now() >= deadlineAt) {
        return { provider, outcome: attempted ? 'timeout' : 'service_unavailable' }
      }
      // Once attempted, the guest may have committed the command before its answer was lost.
      return { provider, outcome: attempted ? 'lost' : 'service_unavailable' }
    } finally {
      deadline.removeEventListener('abort', abandon)
    }
  }
}
