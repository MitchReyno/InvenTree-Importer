import { describe, expect, it } from 'vitest'
import { readPreference, writePreference, type PreferenceStorage } from './device-preference'

const blocked = () => {
  throw new Error('SecurityError')
}

/** Storage holding this value under any key. */
const holding = (value: string | null) => (): PreferenceStorage => ({
  getItem: () => value,
  setItem: () => {},
})

const read = (storage: () => PreferenceStorage | undefined) =>
  readPreference(storage, 'theme', ['light', 'dark'], 'light')

describe('device-preference', () => {
  it('reads a known value, and falls back from anything else', () => {
    expect(read(holding('dark'))).toBe('dark')
    expect(read(holding('neon'))).toBe('light')
    expect(read(holding(null))).toBe('light')
    expect(read(() => undefined)).toBe('light')
    expect(read(blocked)).toBe('light')
  })

  it('stores a choice, and carries on where nothing can be stored', () => {
    const stored: string[][] = []
    const storage: PreferenceStorage = {
      getItem: () => null,
      setItem: (...entry) => stored.push(entry),
    }

    writePreference(() => storage, 'theme', 'dark')
    writePreference(() => undefined, 'theme', 'dark')
    writePreference(blocked, 'theme', 'dark')
    expect(stored).toEqual([['theme', 'dark']])
  })
})
