import { readyPort } from './ports.ts'

/** What the fixture seeded, as its readiness URL reports it. */
export type Seeds = {
  origin: string
  review_batch_id: string
}

export async function seeds(): Promise<Seeds> {
  const response = await fetch(`http://127.0.0.1:${readyPort}/ready`)
  if (!response.ok) {
    throw new Error(`e2e_seeds_unavailable: ${response.status}`)
  }
  return (await response.json()) as Seeds
}
