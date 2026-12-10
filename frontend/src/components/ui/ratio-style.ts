import type { CSSProperties } from 'react'

/** An inline CSS variable holding a ratio; React's style type has no custom properties. */
export function ratioStyle(name: `--${string}`, ratio: number): CSSProperties {
  return { [name]: ratio } as CSSProperties
}
