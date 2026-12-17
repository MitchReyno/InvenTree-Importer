import { clock, sleep } from '#/time/clock.ts'
import { STATUS_REQUEST_TIMEOUT_MS } from '#/agents/providers/provider-status-channel.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'

/** How long the worker is left alone before a key's status is asked again. */
export const BUSY_RETRY_MS = 100

/**
 * Asks the worker for the status of a provider's API key. The worker runs one command a provider
 * and answers another as busy without queueing it, so a busy answer is asked again until the
 * status deadline: a read that overlaps another command must not lose a refusal.
 */
export async function askKeyStatus(
  worker: CredentialCommandContext['worker'],
  provider: StatusProvider,
  versionId: string,
) {
  const deadline = clock.now() + STATUS_REQUEST_TIMEOUT_MS

  for (;;) {
    const answer = await worker.send(
      { provider, action: 'status', kind: 'key', version_id: versionId },
      null,
      deadline - clock.now(),
    )
    const left = deadline - clock.now()
    if (answer?.outcome !== 'busy' || left <= BUSY_RETRY_MS) {
      return answer
    }
    await sleep(BUSY_RETRY_MS)
  }
}
