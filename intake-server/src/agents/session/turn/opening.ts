import type { AgentSelectionDto, SessionInputDto } from '@invimport/contracts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'

type Started = Parameters<SessionTurn['onStarted']>[0]

/**
 * The turn with the runner's last check, for a stage input: only it has the Match state and
 * opening brief the check reads.
 */
export function withSendGate(
  turn: SessionTurn,
  context: {
    manifest: Pick<SessionInputDto, 'schema_version'>
    sendGate?: SessionTurn['sendGate']
  },
): SessionTurn {
  return context.manifest.schema_version === 'bench-intake-input/7'
    ? { ...turn, sendGate: context.sendGate }
    : turn
}

/** Sends a Claude opening. Its start is reported later, from the CLI's init frame. */
export async function openClaudeTurn(
  turn: SessionTurn,
  selection: AgentSelectionDto,
  send: () => Promise<void>,
) {
  await sendOpening(turn.sendGate, send, [() => reportEffort(turn, selection)])
}

/** Sends a Codex opening on a thread already started or resumed, and returns what the send gave. */
export async function openCodexTurn<T>(
  turn: SessionTurn,
  selection: AgentSelectionDto,
  started: Started,
  send: () => Promise<T>,
) {
  const reports = [() => reportEffort(turn, selection)]
  if (turn.sendGate) {
    // Only once sent: a turn the gate put back must not leave an empty thread to resume.
    reports.push(() => turn.onStarted(started))
  } else {
    await turn.onStarted(started)
  }
  return sendOpening(turn.sendGate, send, reports)
}

async function reportEffort(turn: SessionTurn, selection: AgentSelectionDto) {
  if (selection.effort !== undefined) {
    await turn.onEffortSent(selection.effort)
  }
}

/**
 * Sends the opening, through the gate if there is one, and reports it. The CLI has it once the
 * write succeeds, so every report is then made even if the gate's commit or another report fails.
 * Throws the first failure.
 */
async function sendOpening<T>(
  gate: SessionTurn['sendGate'],
  send: () => Promise<T>,
  reports: readonly (() => Promise<void>)[],
) {
  let sent: { value: T } | undefined
  const failures: unknown[] = []

  const attempt = async (step: () => Promise<void>) => {
    try {
      await step()
    } catch (error) {
      failures.push(error)
    }
  }

  const write = async () => {
    sent = { value: await send() }
  }

  await attempt(() => (gate ? gate(write) : write()))
  if (sent) {
    for (const report of reports) {
      await attempt(report)
    }
  }
  if (failures.length) {
    throw failures[0]
  }
  return sent!.value
}
