import { quotingUndone, Redactor } from '#/redaction/raw-output-redaction.ts'

/** Check the wire form and nested JSON strings before guest output leaves the provider. */
export function safeGuestOutput(value: unknown, key: string): boolean {
  const raw = JSON.stringify(value)
  const redactor = new Redactor([{ value: key, label: 'provider credential' }])
  if (!raw || redactor.leaksKnownValue(raw)) {
    return false
  }
  if (!raw.includes('\\')) {
    return true
  }
  const decoded = quotingUndone(raw)
  return decoded !== undefined && !redactor.leaksKnownValue(decoded.text)
}
