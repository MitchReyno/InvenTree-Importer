import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { LogRedactor, type LogSecret } from './log-redaction.ts'

/** A credential that has been registered with the process's log redactor. */
export type Secret = string & { readonly __secret: unique symbol }

/** Environment variables that always hold a credential, registered whatever their length. */
const CREDENTIAL_VARIABLES: Readonly<Record<string, string>> = {
  INTAKE_DEV_API_KEY: 'api key',
  INTAKE_INVENTREE_TOKEN: 'inventory token',
  INTAKE_PROCESSING_CHANNEL_SECRET: 'channel secret',
  ANTHROPIC_API_KEY: 'api key',
  OPENAI_API_KEY: 'api key',
  CLAUDE_CODE_OAUTH_TOKEN: 'api key',
}

/** Other variable names that mark a credential, as the raw-output recorder reads them. */
const CREDENTIAL_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i
/** A value under a credential-looking name shorter than this is too common to redact. */
const HEURISTIC_MIN_CHARS = 8

/**
 * The credentials this process holds. Every log record's dynamic values pass the redactor built
 * from it, so a credential is registered where it enters the process, before anything that can
 * fail with it. It is process-wide on purpose: a credential is a fact about the process, as its
 * environment is, and the helpers below must register without each caller threading it through.
 */
const processSecrets = new LogRedactor()

/** The redactor holding every credential registered in this process. */
export function processRedactor(): LogRedactor {
  return processSecrets
}

/** Registers a credential the process holds and returns it as a `Secret`. */
export function registerSecret(value: string, kind = 'secret'): Secret {
  processSecrets.add({ value, kind })
  return value as Secret
}

/** Each password a database URL carries, in its userinfo or its `password` parameter. */
export function urlPasswords(url: string): string[] {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return []
  }
  const passwords = [parsed.password, parsed.searchParams.get('password') ?? '']
  // TODO(#703): URLSearchParams already decoded the query password; this decodes it again.
  return passwords.filter((password) => password.length > 0).map(decodedComponent)
}

function decodedComponent(text: string) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * Registers a database URL's passwords for redaction, and returns the URL unchanged.
 * @planned task 4.3 the dev state file's worker URLs are registered through it
 */
export function secretFromUrl(url: string): Secret {
  for (const password of urlPasswords(url)) {
    registerSecret(password, 'database password')
  }
  return url as Secret
}

/** Bytes of randomness in a generated role password. */
const GENERATED_PASSWORD_BYTES = 24

/**
 * A new random password, registered before it is returned.
 * @planned task 4.3 first-run setup's role passwords move onto it
 */
export function generatePassword(): Secret {
  return registerSecret(randomBytes(GENERATED_PASSWORD_BYTES).toString('hex'), 'database password')
}

/**
 * A mounted secret file's trimmed contents, registered before they are returned.
 * @planned task 4.3 the deployment API password is read through it
 */
export async function readSecretFile(path: string, kind = 'secret'): Promise<Secret> {
  return registerSecret((await readFile(path, 'utf8')).trim(), kind)
}

/**
 * SQL that sets a role's password. A guard test refuses any other site outside its allowlist.
 * @planned task 4.3 the pending role-password sites move onto it
 */
export function rolePasswordSql(role: string, password: Secret) {
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) {
    throw new Error('invalid_role_name')
  }
  return `ALTER ROLE ${role} PASSWORD '${password.replaceAll("'", "''")}'`
}

/** The credentials an environment holds: named ones, credential-looking names, URL passwords. */
export function environmentSecrets(env: NodeJS.ProcessEnv): LogSecret[] {
  const secrets: LogSecret[] = []
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.length === 0) {
      continue
    }
    const named = CREDENTIAL_VARIABLES[name]
    if (named) {
      secrets.push({ value, kind: named })
    } else if (CREDENTIAL_NAME.test(name) && value.length >= HEURISTIC_MIN_CHARS) {
      secrets.push({ value, kind: 'secret' })
    }
    if (name.endsWith('_URL')) {
      for (const password of urlPasswords(value)) {
        secrets.push({ value: password, kind: 'database password' })
      }
    }
  }
  return secrets
}

/** Registers the environment's credentials: named variables whatever their length, others by heuristic. */
export function registerEnvironmentSecrets(env: NodeJS.ProcessEnv) {
  for (const secret of environmentSecrets(env)) {
    registerSecret(secret.value, secret.kind)
  }
}
