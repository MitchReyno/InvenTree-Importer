import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import { classifyCredentialFailure } from './credential-failure'

type AgentsClient = ReturnType<typeof agentsClient>

/** How long, and how many times, a release that wasn't taken is sent again. */
export const RELEASE_RETRY_MS = 2000
export const RELEASE_RETRIES = 3

const SERVER_FAILED = 500

/**
 * Whether a failed release may have left the hold as it was, with the request still worth
 * sending: no answer came, or the server failed, as when the API can't reach its database in
 * time (`credentialReceipt` in the intake server's credential receipt service). A request the
 * write gate never sent stays unsent, and any other refusal says the hold is gone or isn't this
 * operator's to release.
 */
function stillHeld(error: unknown) {
  const failure = classifyCredentialFailure(error)
  if (failure.kind === 'not_sent' || failure.kind === 'boundary') {
    return false
  }

  return !(error instanceof IntakeRequestError) || error.status >= SERVER_FAILED
}

/**
 * Releases a hold nothing will use, so it stops counting against the holds waiting to be saved.
 * A release that got no answer, or that the API couldn't take just then, is sent again as the
 * same request a few times, while `resend` allows it. One still not taken is left: the hold runs
 * out within the hour.
 */
export async function releaseHold(
  client: AgentsClient,
  holdId: string,
  resend: () => boolean = () => true,
) {
  const request = { idempotency_key: crypto.randomUUID(), hold_id: holdId }
  for (let retries = 0; ; retries += 1) {
    try {
      await client.releaseCredential(request)

      return
    } catch (error) {
      if (!stillHeld(error) || retries === RELEASE_RETRIES) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, RELEASE_RETRY_MS))
      if (!resend()) {
        return
      }
    }
  }
}
