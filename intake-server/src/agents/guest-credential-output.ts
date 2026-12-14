import { quotingUndone } from '#/redaction/raw-output-redaction.ts'

/** Check the wire form and nested JSON strings before guest output leaves the provider. */
export function safeGuestOutput(value: unknown, key: string): boolean {
  const raw = JSON.stringify(value)
  if (!raw || raw.includes(key)) {
    return false
  }
  if (!raw.includes('\\')) {
    return true
  }
  const decoded = quotingUndone(raw)
  return decoded !== undefined && !decoded.text.includes(key)
}
