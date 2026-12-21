import type { CSSProperties } from 'react'

/** An inline CSS variable holding a number, such as a ratio or a zoom; React's style type has no custom properties. */
export function ratioStyle(name: `--${string}`, ratio: number): CSSProperties {
  return { [name]: ratio } as CSSProperties
}
