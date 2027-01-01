import { readyPort } from './ports.ts'

/** What the fixture seeded, as its readiness URL reports it. */
export type Seeds = {
  review_batch_id: string
  /** Bought from a supplier that sells its Part, with no purchase order asked for yet. */
  order_batch_id: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function seeds(): Promise<Seeds> {
  const response = await fetch(`http://127.0.0.1:${readyPort}/ready`)
  if (!response.ok) {
    throw new Error(`e2e_seeds_unavailable: ${response.status}`)
  }
  const body = (await response.json()) as Partial<Record<keyof Seeds, unknown>> | null

  const batch = (name: keyof Seeds) => {
    const id = body?.[name]
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw new Error(`e2e_seeds_invalid: ${JSON.stringify(body)}`)
    }
    return id
  }
  return { review_batch_id: batch('review_batch_id'), order_batch_id: batch('order_batch_id') }
}
