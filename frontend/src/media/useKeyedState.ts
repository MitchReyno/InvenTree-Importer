import { useState } from 'react'

/**
 * State that belongs to one key. A new key starts again from `initial`, and a key that comes back
 * does too: nothing written under an earlier key survives it.
 */
export function useKeyedState<T>(
  key: string,
  initial: T,
): [T, (update: (current: T) => T) => void] {
  const [state, setState] = useState({ key, value: initial })
  if (state.key !== key) {
    // A stored copy of an earlier key's value; dropped as soon as the key moves on.
    setState({ key, value: initial })
  }
  const value = state.key === key ? state.value : initial

  function update(change: (current: T) => T) {
    setState((current) => (current.key === key ? { key, value: change(current.value) } : current))
  }

  return [value, update]
}
