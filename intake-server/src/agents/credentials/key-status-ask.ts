import { clock, sleep } from '#/time/clock.ts'
import {
  REPLY_MARGIN_MS,
  STATUS_REQUEST_TIMEOUT_MS,
} from '#/agents/providers/provider-status-channel.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'

type Worker = CredentialCommandContext['worker']
type KeyStatusAnswer = Awaited<ReturnType<Worker['send']>>

/** How long the worker is left alone before a key's status is asked again. */
export const BUSY_RETRY_MS = 250

/**
 * Asks the worker for the status of a provider's API key. The worker runs one command a provider
 * and answers another as busy without queueing it, so a busy answer is asked again until the
 * status deadline: a read that overlaps another command must not lose a refusal. Each read has
 * its own deadline and its own asks.
 */
export async function askKeyStatus(worker: Worker, provider: StatusProvider, versionId: string) {
  const deadline = clock.now() + STATUS_REQUEST_TIMEOUT_MS
  let answer: KeyStatusAnswer

  for (;;) {
    // Whole milliseconds, as a command's expiry must be, read after any wait.
    const budgetMs = Math.floor(deadline - clock.now())
    // The worker answers nothing once no more than its reply margin is left.
    if (budgetMs <= REPLY_MARGIN_MS) {
      return answer
    }
    answer = await worker.send(
      { provider, action: 'status', kind: 'key', version_id: versionId },
      null,
      budgetMs,
    )
    if (answer?.outcome !== 'busy') {
      return answer
    }
    await sleep(BUSY_RETRY_MS)
  }
}
