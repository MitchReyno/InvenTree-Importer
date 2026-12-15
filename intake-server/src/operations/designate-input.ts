import { lstat, readFile } from 'node:fs/promises'

import { MAX_INVENTORY_TOKEN_LENGTH } from '@invimport/contracts'

import { DesignationRefusal } from './designate.service.ts'

/** Codes the command raises itself; anything else is reported as `designation_failed`. */
const COMMAND_CODES = new Set([
  'explicit_designation_arguments_required',
  'designation_token_file_refused',
  'explicit_local_operational_database_required',
  'operational_database_mismatch',
])
const TOKEN = /^[!-~]+$/
const MAX_TOKEN_FILE_BYTES = 4096

/**
 * The command's one refusal line: a fixed code and, for a missing permission, the ruleset names.
 * Never the error's message or cause, which could name a token file's path.
 */
export function designationRefusalLine(error: unknown) {
  if (error instanceof DesignationRefusal) {
    const missing = error.missing.length ? { missing: error.missing } : {}
    return JSON.stringify({ event: 'designation_refused', code: error.code, ...missing })
  }
  const message = error instanceof Error ? error.message : ''
  const code = COMMAND_CODES.has(message) ? message : 'designation_failed'
  return JSON.stringify({ event: 'designation_refused', code })
}

/** A token file must be a private regular file of this user holding one printable token. */
export async function readTokenFile(path: string) {
  try {
    const stat = await lstat(path)
    const privateFile =
      stat.isFile() &&
      stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077) &&
      stat.size <= MAX_TOKEN_FILE_BYTES
    if (privateFile) {
      const token = (await readFile(path, 'utf8')).trim()
      if (TOKEN.test(token) && token.length <= MAX_INVENTORY_TOKEN_LENGTH) {
        return token
      }
    }
  } catch {
    // The cause names the path; only the fixed code below is reported.
  }
  throw new Error('designation_token_file_refused')
}
