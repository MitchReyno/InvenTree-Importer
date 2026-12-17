import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { IntakeRequestError, type agentsClient } from '@invimport/contracts/client'
import { RELEASE_RETRIES, RELEASE_RETRY_MS, releaseHold } from './credential-release'

type AgentsClient = ReturnType<typeof agentsClient>
type Release = AgentsClient['releaseCredential']

const HOLD = '00000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function clientWith(release: Release) {
  return { releaseCredential: release } as AgentsClient
}

/** Runs a release to its end, letting every wait between its attempts pass. */
async function finished(release: Release) {
  const done = releaseHold(clientWith(release), HOLD)
  await vi.advanceTimersByTimeAsync(RELEASE_RETRY_MS * (RELEASE_RETRIES + 1))
  await done
}

const released = { hold_id: HOLD, released: true as const }

// The API couldn't reach its database in time (`credentialReceipt` in
// intake-server/src/agents/credentials/credential-receipt.service.ts): the hold is as it was.
const unavailable = () => new IntakeRequestError(503, 'credential_unavailable')

test('a release the API takes is sent once', async () => {
  const release = vi.fn<Release>().mockResolvedValue(released)
  await finished(release)

  expect(release).toHaveBeenCalledTimes(1)
})

test('a release the API couldn’t take just then is sent again as the same request', async () => {
  const release = vi
    .fn<Release>()
    .mockRejectedValueOnce(unavailable())
    .mockRejectedValueOnce(new TypeError('network_failed'))
    .mockResolvedValue(released)
  await finished(release)

  expect(release).toHaveBeenCalledTimes(3)
  const keys = release.mock.calls.map(([request]) => request.idempotency_key)
  expect(new Set(keys).size).toBe(1)
})

test('a refusal that says the hold is gone ends the release', async () => {
  const release = vi
    .fn<Release>()
    .mockRejectedValue(new IntakeRequestError(409, 'credential_hold_unavailable'))
  await finished(release)

  expect(release).toHaveBeenCalledTimes(1)
})

test('a release never taken stops after its retries, leaving the hold to run out', async () => {
  const release = vi.fn<Release>().mockRejectedValue(unavailable())
  await finished(release)

  expect(release).toHaveBeenCalledTimes(RELEASE_RETRIES + 1)
})
