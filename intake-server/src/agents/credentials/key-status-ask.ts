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
export const BUSY_RETRY_MS = 100

// The asks under way for each worker, by provider and version, so reads that overlap share one.
const underWay = new WeakMap<Worker, Map<string, Promise<KeyStatusAnswer>>>()

/** Whole milliseconds, as a command's expiry must be. */
function wholeMsUntil(deadline: number) {
  return Math.floor(deadline - clock.now())
}

async function askUntilAnswered(worker: Worker, provider: StatusProvider, versionId: string) {
  const deadline = clock.now() + STATUS_REQUEST_TIMEOUT_MS

  for (;;) {
    const answer = await worker.send(
      { provider, action: 'status', kind: 'key', version_id: versionId },
      null,
      wholeMsUntil(deadline),
    )
    // The worker answers nothing once less than its reply margin is left.
    const leftAfterWait = wholeMsUntil(deadline) - BUSY_RETRY_MS
    if (answer?.outcome !== 'busy' || leftAfterWait <= REPLY_MARGIN_MS) {
      return answer
    }
    await sleep(BUSY_RETRY_MS)
  }
}

/**
 * Asks the worker for the status of a provider's API key. The worker runs one command a provider
 * and answers another as busy without queueing it, so a busy answer is asked again until the
 * status deadline: a read that overlaps another command must not lose a refusal. Reads of one key
 * that overlap share one ask, which also bounds what the retries send the worker.
 */
export function askKeyStatus(worker: Worker, provider: StatusProvider, versionId: string) {
  const asks = underWay.get(worker) ?? new Map<string, Promise<KeyStatusAnswer>>()
  underWay.set(worker, asks)
  const key = provider + '\n' + versionId
  const shared = asks.get(key)
  if (shared) {
    return shared
  }
  const ask = askUntilAnswered(worker, provider, versionId).finally(() => asks.delete(key))
  asks.set(key, ask)
  return ask
}
