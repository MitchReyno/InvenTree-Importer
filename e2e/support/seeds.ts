import { readyPort } from './ports.ts'

/** What the fixture seeded, as its readiness URL reports it. */
export type Seeds = {
  review_batch_id: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function seeds(): Promise<Seeds> {
  const response = await fetch(`http://127.0.0.1:${readyPort}/ready`)
  if (!response.ok) {
    throw new Error(`e2e_seeds_unavailable: ${response.status}`)
  }
  const body: unknown = await response.json()
  const batch = (body as { review_batch_id?: unknown } | null)?.review_batch_id
  if (typeof batch !== 'string' || !UUID.test(batch)) {
    throw new Error(`e2e_seeds_invalid: ${JSON.stringify(body)}`)
  }
  return { review_batch_id: batch }
}
