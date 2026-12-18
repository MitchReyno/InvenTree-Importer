import { registerSecret } from '#/redaction/secrets.ts'
import { readFile, stat } from 'node:fs/promises'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { containerOomKills } from '#/agents/container-memory.ts'
import { nativeAgentHost } from '#/agents/environment.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { nativeDriver } from '#/agents/session/turn/turn-runtime.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { join } from 'node:path'
import { TOKEN_FILENAME } from '#/agents/shared-vm/credentials/claude-token-reader.ts'
import { keepClaudeTranscripts } from '#/agents/shared-vm/claude-transcripts.ts'
import { startMcpProxy } from '#/agents/shared-vm/mcp-proxy.ts'
import type { EvidenceDelivery } from '#/agents/shared-vm/evidence/stage-evidence.ts'

/**
 * The items the provider accepted this turn. A lot group numbers its items per turn across its
 * lots, so each is reported, and the coordinator acknowledges each lot's accepted prefix.
 */
export class AcceptedDeliveries {
  readonly #seqs = new Set<bigint>()

  accept(seq: bigint) {
    this.#seqs.add(seq)
  }

  report() {
    return this.#seqs.size ? [...this.#seqs].map(String) : undefined
  }
}

/** Only the current provider's loopback MCP endpoint is exposed inside the guest. */
/** Where the turn keeper mounts the Claude credential store in a tool worker, read-only. */
/** Where the turn keeper mounts the turn's Claude token version, read-only (design decision 6). */
const CLAUDE_TOKEN_MOUNT = '/run/claude-token'

/** The mounted version's token, or undefined when the turn mounts none. */
async function mountedClaudeToken() {
  try {
    const token = await readFile(join(CLAUDE_TOKEN_MOUNT, TOKEN_FILENAME), 'utf8')
    return token || undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export async function nativeTurn(
  context: SessionDriverContext,
  opening: Pick<SessionTurn, 'resume' | 'text' | 'instructions' | 'tools'>,
  request: (body: Record<string, unknown>) => Promise<Record<string, unknown>>,
  guestTools = false,
  delivery: EvidenceDelivery = 'file',
  guestRoot = '/',
  proxyPort?: number,
) {
  const delivered = new AcceptedDeliveries()
  let version: string | undefined
  const selection = context.manifest.agent
  if (!selection) {
    throw new Error('missing_agent_selection')
  }
  const guestCodexSubscription =
    process.env.INTAKE_VM_CODEX_SUBSCRIPTION === '1' &&
    selection.provider === 'codex' &&
    selection.authentication === 'subscription'
  let guestClaudeToken
  if (selection.authentication === 'subscription') {
    if (selection.provider === 'claude' && process.env.INTAKE_VM_CLAUDE_SUBSCRIPTION === '1') {
      guestClaudeToken = await mountedClaudeToken()
    }
    if (
      !guestClaudeToken &&
      !(
        guestCodexSubscription &&
        (await stat('/run/codex-state/account').then(
          (s) => s.isDirectory(),
          () => false,
        ))
      )
    ) {
      throw new NativeSessionError('agent_login_required')
    }
  }
  const host = nativeAgentHost({
    ...process.env,
    HOME: join(guestRoot, 'home/node'),
    INTAKE_AGENT_STATE_ROOT: join(guestRoot, 'home/node/sessions/provider'),
  })
  host.guest = true
  host.guestRoot = guestRoot
  host.guestProxyPort = proxyPort
  if (
    selection.authentication === 'api_key' &&
    selection.provider === process.env.INTAKE_VM_API_KEY_PROVIDER
  ) {
    const key = await readFile(join(guestRoot, 'run/api-key/secret'), 'utf8').catch(() => undefined)
    if (!key) {
      throw new NativeSessionError('agent_login_required')
    }
    host.guestKey = { provider: selection.provider, key: registerSecret(key, 'api key') }
  }
  const proxy = await startMcpProxy(request, guestTools, delivery, host.guestKey?.key)
  try {
    host.guestTools = guestTools
    // A guest tool worker runs in its own memory-limited container.
    host.containerOomKills = guestTools ? containerOomKills : undefined
    host.guestCodexSubscription = guestCodexSubscription
    host.guestClaudeToken = guestClaudeToken
    // The raw output recorder reads the mounted version's token again at the end, under its own
    // deadline; a token saved during the turn is in a later version it does not see.
    host.claudeTokenDirectory = guestClaudeToken ? CLAUDE_TOKEN_MOUNT : undefined
    if (selection.provider === 'claude') {
      await keepClaudeTranscripts(host.stateRoot, host.env.HOME!)
    }
    await nativeDriver(host, selection)(
      {
        ...opening,
        capability: proxy.capability,
        toolUrl: proxy.toolUrl,
        nextDelivery: async () => {
          const reply = await request({ nextDelivery: true })
          return typeof reply.text === 'string' && typeof reply.seq === 'string'
            ? { text: reply.text, seq: BigInt(reply.seq) }
            : undefined
        },
        onDelivered: (seq) => delivered.accept(seq),
        onStarted: async (details) => {
          await request({ provider: details })
        },
        onEffortSent: async (effort) => {
          await request({ sentEffort: effort })
        },
        onCliVersion: (value) => {
          version = value
        },
      },
      context,
    )
    await proxy.flush()
    await request({ progress: true, version, delivered: delivered.report() })
  } finally {
    await proxy.close()
  }
}
