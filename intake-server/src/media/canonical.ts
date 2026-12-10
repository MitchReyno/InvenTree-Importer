import { canonical } from '@invimport/contracts/json'

/**
 * Media-v1 adds bounded integer pixels/pages without changing stock-v1 canonical bytes. A view's
 * straightening angle may be negative; safe integers keep the same text either way.
 */
export function canonicalMedia(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('media_requires_safe_integer_scalars')
    }
    return String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalMedia).join(',')}]`
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const object = value as Record<string, unknown>
    const members = Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalMedia(object[key])}`)
    return `{${members.join(',')}}`
  }
  return canonical(value)
}
