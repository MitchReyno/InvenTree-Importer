// Readiness says whether this profile's sessions have web access; each test sets it.
// Kept apart from the AgentsSection mount so the readiness mock can load without the page.

let web: 'available' | 'unavailable' | undefined = 'available'
const listeners = new Set<() => void>()

export const readiness = {
  get: () => web,
  set(next: 'available' | 'unavailable' | undefined) {
    web = next
    listeners.forEach((listener) => listener())
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
