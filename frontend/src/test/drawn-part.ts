import { vi } from 'vitest'
import { createOutlineKit } from '#/electronics-current/outline-kit'
import type { PartBuilder } from '#/electronics-current/part-model'

/** Builds a masthead part with a real kit, and says what it drew. The random values repeat. */
export function drawnPart(builder: PartBuilder, ...values: number[]) {
  const kit = createOutlineKit()
  const [body, detail] = [vi.spyOn(kit, 'body'), vi.spyOn(kit, 'detail')]
  const [lead, glass] = [vi.spyOn(kit, 'lead'), vi.spyOn(kit, 'glass')]
  let drawn = 0

  const random = () => {
    const value = values.length ? values[drawn % values.length] : 0.5
    drawn += 1

    return value
  }

  const part = builder({ kit, random })

  const fillsOf = (calls: Parameters<typeof kit.body>[]) => calls.map(([, fill]) => fill)

  return {
    part,
    kit,
    bodies: fillsOf(body.mock.calls),
    details: fillsOf(detail.mock.calls),
    leads: lead.mock.calls.length,
    glass: glass.mock.calls.length,
  }
}
