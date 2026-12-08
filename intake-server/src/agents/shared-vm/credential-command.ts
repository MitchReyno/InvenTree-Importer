// The paired command endpoint of a guest credential process: the one way to change a Claude token
// or a ChatGPT sign-in. Like the status endpoint, only the paired coordinator can connect, and it
// needs no management key. It is a socket of its own, so the status socket keeps no action.
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { once } from 'node:events'
import { createServer, type Server, type Socket } from 'node:net'
import { connect, type ConnectionOptions } from 'node:tls'
import { Frames } from './frames.ts'
import { pairing } from './pair.ts'
import { settled } from '#/events/settled.ts'
import { ENDED_EXPIRED, type CodexAccount } from './codex-login.ts'
import type { credentialStore } from './claude-credential.ts'
import type { StatusProvider } from './provider-status.ts'

export const COMMAND_PROTOCOL = 'bench-credential-command/1'
/** Beside the status socket, in the credential container's private `/tmp`. */
export const COMMAND_SOCKET = '/tmp/bench-status/command.sock'
/** Room for a Claude token of the longest accepted shape. */
export const COMMAND_FRAME_LIMIT = 8192
/** The relay's connection, with room for one reconnect. */
const MAX_COMMAND_CONNECTIONS = 2

/** The token shape the guest accepts, as the dialog checks it. API keys are refused. */
export const CLAUDE_TOKEN_PATTERN = /^sk-ant-oat01-[A-Za-z0-9_-]{10,2048}$/
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const loginIdPattern = /^[a-fA-F0-9-]{36}$/

export type ClaudeCommand =
  | { provider: 'claude'; action: 'read' }
  | { provider: 'claude'; action: 'save'; revision: string; token: string }
  | { provider: 'claude'; action: 'remove'; revision: string }

export type CodexAction = 'status' | 'start' | 'cancel' | 'disconnect'
export type CodexCommand = { provider: 'codex'; action: CodexAction; login_id?: string }

export type CredentialCommand = ClaudeCommand | CodexCommand

/**
 * The guest's answer. A save or remove names the revision it made; `stale` changed nothing. Codex
 * answers what `CodexAccount.action` returned. `busy` means another command is running here.
 */
export type GuestCommandAnswer =
  | { provider: 'claude'; outcome: 'read'; saved: boolean; revision: string }
  | { provider: 'claude'; outcome: 'saved' | 'removed'; revision: string }
  | { provider: 'claude'; outcome: 'stale' }
  | {
      provider: 'codex'
      outcome: 'pending'
      login_id: string
      verification_url: string
      user_code: string
    }
  | { provider: 'codex'; outcome: 'connected' | 'disconnected' | 'denied' }
  // The action only ended a sign-in attempt that had expired.
  | { provider: 'codex'; outcome: 'expired' }
  | { provider: StatusProvider; outcome: 'busy' | 'unavailable' }

function hasExactly(value: Record<string, unknown>, keys: string[]) {
  const present = Object.keys(value).sort()
  return present.length === keys.length && [...keys].sort().every((key, i) => present[i] === key)
}

function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

/** The command a coordinator sent, for this provider only; anything else is refused. */
export function credentialCommand(provider: StatusProvider, value: unknown): CredentialCommand {
  const command = record(value)
  if (!command || command.provider !== provider) {
    throw new Error('invalid_credential_command')
  }
  const parsed = provider === 'claude' ? claudeCommand(command) : codexCommand(command)
  if (!parsed) {
    throw new Error('invalid_credential_command')
  }
  return parsed
}

function claudeCommand(command: Record<string, unknown>): ClaudeCommand | undefined {
  const revision = command.revision
  const validRevision = typeof revision === 'string' && uuid.test(revision)
  if (command.action === 'read' && hasExactly(command, ['provider', 'action'])) {
    return { provider: 'claude', action: 'read' }
  }
  if (
    command.action === 'remove' &&
    validRevision &&
    hasExactly(command, ['provider', 'action', 'revision'])
  ) {
    return { provider: 'claude', action: 'remove', revision }
  }
  const token = command.token
  const validToken = typeof token === 'string' && CLAUDE_TOKEN_PATTERN.test(token)
  if (
    command.action === 'save' &&
    validRevision &&
    validToken &&
    hasExactly(command, ['provider', 'action', 'revision', 'token'])
  ) {
    return { provider: 'claude', action: 'save', revision, token }
  }
  return undefined
}

const CODEX_ACTIONS = new Set<unknown>(['status', 'start', 'cancel', 'disconnect'])

function codexCommand(command: Record<string, unknown>): CodexCommand | undefined {
  if (!CODEX_ACTIONS.has(command.action)) {
    return undefined
  }
  const action = command.action as CodexAction
  if (hasExactly(command, ['provider', 'action'])) {
    return { provider: 'codex', action }
  }
  const loginId = command.login_id
  if (
    typeof loginId === 'string' &&
    loginIdPattern.test(loginId) &&
    hasExactly(command, ['provider', 'action', 'login_id'])
  ) {
    return { provider: 'codex', action, login_id: loginId }
  }
  return undefined
}

/** Accepts only the listed answer shapes for `provider`, so nothing else a guest sends is passed on. */
export function guestCommandAnswer(provider: StatusProvider, value: unknown): GuestCommandAnswer {
  const answer = record(value)
  let parsed: GuestCommandAnswer | undefined
  if (answer?.provider === 'claude' && provider === 'claude') {
    parsed = claudeAnswer(answer)
  } else if (answer?.provider === 'codex' && provider === 'codex') {
    parsed = codexAnswer(answer)
  }
  if (!parsed) {
    throw new Error('invalid_credential_answer')
  }
  return parsed
}

function refusal(
  answer: Record<string, unknown>,
  provider: StatusProvider,
): GuestCommandAnswer | undefined {
  const outcome = answer.outcome
  const known = outcome === 'busy' || outcome === 'unavailable'
  if (known && hasExactly(answer, ['provider', 'outcome'])) {
    return { provider, outcome }
  }
  return undefined
}

function claudeAnswer(answer: Record<string, unknown>): GuestCommandAnswer | undefined {
  const outcome = answer.outcome
  const revision = answer.revision
  const validRevision = typeof revision === 'string' && uuid.test(revision)
  if (outcome === 'stale' && hasExactly(answer, ['provider', 'outcome'])) {
    return { provider: 'claude', outcome }
  }
  if (
    outcome === 'read' &&
    validRevision &&
    typeof answer.saved === 'boolean' &&
    hasExactly(answer, ['provider', 'outcome', 'saved', 'revision'])
  ) {
    return { provider: 'claude', outcome, saved: answer.saved, revision }
  }
  if (
    (outcome === 'saved' || outcome === 'removed') &&
    validRevision &&
    hasExactly(answer, ['provider', 'outcome', 'revision'])
  ) {
    return { provider: 'claude', outcome, revision }
  }
  return refusal(answer, 'claude')
}

function codexAnswer(answer: Record<string, unknown>): GuestCommandAnswer | undefined {
  const outcome = answer.outcome
  if (
    (outcome === 'connected' ||
      outcome === 'disconnected' ||
      outcome === 'denied' ||
      outcome === 'expired') &&
    hasExactly(answer, ['provider', 'outcome'])
  ) {
    return { provider: 'codex', outcome }
  }
  if (outcome !== 'pending') {
    return refusal(answer, 'codex')
  }
  const loginId = answer.login_id
  const url = answer.verification_url
  const code = answer.user_code
  if (
    typeof loginId === 'string' &&
    loginIdPattern.test(loginId) &&
    typeof url === 'string' &&
    url.startsWith('https://') &&
    url.length <= 2048 &&
    typeof code === 'string' &&
    code.length > 0 &&
    code.length <= 64 &&
    hasExactly(answer, ['provider', 'outcome', 'login_id', 'verification_url', 'user_code'])
  ) {
    return {
      provider: 'codex',
      outcome,
      login_id: loginId,
      verification_url: url,
      user_code: code,
    }
  }
  return undefined
}

/** Runs one command on this guest. It is never aborted: a sign-in can commit partway through. */
export type CommandRunner = (command: CredentialCommand) => Promise<GuestCommandAnswer>

type ClaudeStore = ReturnType<typeof credentialStore>

/** Claude's commands against its token store. A stale revision writes nothing. */
export function claudeCommandRunner(store: ClaudeStore): CommandRunner {
  return async (command) => {
    if (command.provider !== 'claude') {
      return { provider: 'claude', outcome: 'unavailable' }
    }
    if (command.action === 'read') {
      const status = store.status()
      return {
        provider: 'claude',
        outcome: 'read',
        saved: status.configured,
        revision: status.revision,
      }
    }
    const token = command.action === 'save' ? command.token : null
    if (!store.change(command.revision, token)) {
      return { provider: 'claude', outcome: 'stale' }
    }
    const outcome = command.action === 'save' ? 'saved' : 'removed'
    return { provider: 'claude', outcome, revision: store.status().revision }
  }
}

/** Codex's commands, through the same account the status read and catalogue use. */
export function codexCommandRunner(account: Pick<CodexAccount, 'action'>): CommandRunner {
  return async (command) => {
    if (command.provider !== 'codex') {
      return { provider: 'codex', outcome: 'unavailable' }
    }
    let result: Record<string | symbol, unknown>
    try {
      result = (await account.action(command.action, command.login_id)) as Record<
        string | symbol,
        unknown
      >
    } catch {
      // `action` throws when it is busy, the login id doesn't match, or the provider failed.
      return { provider: 'codex', outcome: 'unavailable' }
    }
    const state = result.state
    if (state === 'pending') {
      return {
        provider: 'codex',
        outcome: 'pending',
        login_id: String(result.loginId),
        verification_url: String(result.verificationUrl),
        user_code: String(result.userCode),
      }
    }
    if (state === 'disconnected' && result[ENDED_EXPIRED] === true) {
      return { provider: 'codex', outcome: 'expired' }
    }
    if (state === 'connected' || state === 'disconnected' || state === 'denied') {
      return { provider: 'codex', outcome: state }
    }
    return { provider: 'codex', outcome: 'unavailable' }
  }
}

export interface CommandServiceOptions {
  provider: StatusProvider
  /** The guest pairing identity: the coordinator is the TLS server on this connection. */
  pairing: ConnectionOptions
  socketPath: string
  run: CommandRunner
}

/**
 * Listens on a private Unix socket. Each connection is TLS to the paired coordinator. One command
 * runs at a time across every connection; another arriving meanwhile is answered `busy` and is
 * not queued. A closed connection doesn't stop a command already running.
 */
export async function serveCredentialCommands(options: CommandServiceOptions): Promise<Server> {
  const { provider, socketPath } = options
  let running = false
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  await rm(socketPath, { force: true })

  const answer = async (request: Record<string, unknown>): Promise<GuestCommandAnswer> => {
    if (!hasExactly(request, ['credential_command'])) {
      throw new Error('invalid_credential_command')
    }
    const command = credentialCommand(provider, request.credential_command)
    if (running) {
      return { provider, outcome: 'busy' }
    }
    running = true
    try {
      return await options.run(command)
    } catch {
      return { provider, outcome: 'unavailable' }
    } finally {
      running = false
    }
  }

  const server = createServer(
    settled(
      async (connection: Socket) => {
        connection.on('error', () => connection.destroy())
        const socket = connect({
          ...options.pairing,
          socket: connection,
          servername: 'bench-coordinator',
        })
        socket.once('close', () => connection.destroy())
        await once(socket, 'secureConnect')
        socket.on('error', () => socket.destroy())
        const frames = new Frames(socket)
        await frames.send({ ready: COMMAND_PROTOCOL, provider })
        for (;;) {
          const request = await frames.read(COMMAND_FRAME_LIMIT)
          const result = await answer(request)
          await frames.send({ credential_answer: result }, COMMAND_FRAME_LIMIT)
        }
      },
      // A refused peer, a closed connection or a bad request ends that connection only.
      (_error, connection) => connection.destroy(),
    ),
  )
  server.maxConnections = MAX_COMMAND_CONNECTIONS
  server.listen(socketPath)
  await once(server, 'listening')
  return server
}

/**
 * Starts the command endpoint with the guest pairing identity. A container provisioned without
 * that identity serves no command endpoint, and a credential change then reads as unavailable.
 */
export async function startCommandService(
  provider: StatusProvider,
  run: CommandRunner,
  pairDirectory: string,
  socketPath: string,
) {
  let identity: Awaited<ReturnType<typeof pairing>>
  try {
    identity = await pairing(pairDirectory)
  } catch {
    process.stderr.write('credential_commands_unavailable\n')
    return undefined
  }
  return serveCredentialCommands({ provider, pairing: identity, socketPath, run })
}
