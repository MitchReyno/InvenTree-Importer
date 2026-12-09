import { validate, type SessionInputDto } from '@invimport/contracts'

/** A sealed session manifest relayed to the VM, checked against the version it names. */
export function sessionManifest(value: unknown): SessionInputDto {
  const version = (value as { schema_version?: unknown } | null)?.schema_version
  validate(version === 'bench-intake-input/7' ? 'ProcessingInputV7' : 'ProcessingInputV6', value)
  return value as SessionInputDto
}
