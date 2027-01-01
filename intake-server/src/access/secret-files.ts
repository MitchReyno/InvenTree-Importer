import { randomBytes } from 'node:crypto'
import {
  readOwnerOnlyFile,
  SecretStoreError,
  writeOwnerOnlyFile,
} from '#/inventory/credential-store.ts'
import { registerSecret, type Secret } from '#/redaction/secrets.ts'
import { KEY_BYTES } from './keys.ts'

/** The registered client's secret, put in the secrets directory by the operator. */
export const CLIENT_SECRET_FILE = 'sign-in-client-secret'
/** Protects stored sessions. Deleting it signs everyone out. */
export const SESSION_KEY_FILE = 'session-key'

const MAX_SECRET_FILE_BYTES = 4096

/** The client secret, or undefined when the operator hasn't added one yet. */
export async function loadClientSecret(secretsDir: string): Promise<Secret | undefined> {
  const file = await readOwnerOnlyFile(secretsDir, CLIENT_SECRET_FILE, MAX_SECRET_FILE_BYTES)
  const value = file?.text.trim()
  return value ? registerSecret(value, 'client secret') : undefined
}

/**
 * The session key, made on first use. The caller has claimed the secrets directory, so no other
 * server can be making one too.
 */
export async function loadSessionKey(secretsDir: string): Promise<Buffer> {
  const file = await readOwnerOnlyFile(secretsDir, SESSION_KEY_FILE, MAX_SECRET_FILE_BYTES)
  if (file) {
    const value = registerSecret(file.text.trim(), 'session key')
    // Never replaced here: a damaged file is the operator's to look at.
    if (!new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`).test(value)) {
      throw new SecretStoreError('secret_file_invalid')
    }
    return Buffer.from(value, 'hex')
  }
  const key = randomBytes(KEY_BYTES)
  await writeOwnerOnlyFile(
    secretsDir,
    SESSION_KEY_FILE,
    registerSecret(key.toString('hex'), 'session key'),
  )
  return key
}
