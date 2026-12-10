import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { containerOomKills } from '#/agents/container-memory.ts'
import { nativeAgentHost } from '#/agents/environment.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import { nativeDriver } from '#/agents/session/turn-runtime.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { readClaudeToken } from './claude-credential.ts'
import { keepClaudeTranscripts } from './claude-transcripts.ts'
import { startMcpProxy } from './mcp-proxy.ts'
import type { EvidenceDelivery } from './stage-evidence.ts'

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
const CLAUDE_STORE_MOUNT = '/run/claude-store'

export async function nativeTurn(
  context: SessionDriverContext,
  opening: Pick<SessionTurn, 'resume' | 'text' | 'instructions' | 'tools'>,
  request: (body: Record<string, unknown>) => Promise<Record<string, unknown>>,
  guestTools = false,
  delivery: EvidenceDelivery = 'file',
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
      guestClaudeToken = readClaudeToken(CLAUDE_STORE_MOUNT)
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
  const proxy = await startMcpProxy(request, guestTools, delivery)
  try {
    const host = nativeAgentHost({
      ...process.env,
      INTAKE_AGENT_STATE_ROOT: '/home/node/sessions/provider',
    })
    host.guestTools = guestTools
    // A guest tool worker runs in its own memory-limited container.
    host.containerOomKills = guestTools ? containerOomKills : undefined
    host.guestCodexSubscription = guestCodexSubscription
    host.guestClaudeToken = guestClaudeToken
    // The raw output recorder reads the store again at the end, for a token saved meanwhile.
    host.claudeStoreDirectory = guestClaudeToken ? CLAUDE_STORE_MOUNT : undefined
    if (guestClaudeToken) {
      await keepClaudeTranscripts(host.stateRoot, homedir())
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
