const { open, constants, realpath } = require('node:fs/promises')
const { resolve, join, dirname, basename, sep } = require('node:path')
const { parseEnv } = require('node:util')

class DevelopmentEnvError extends Error {}

const MAX_ENV_BYTES = 64 * 1024
const SETTINGS = new Set([
  // A server `pnpm dev:connect` saved, by name.
  'INTAKE_SERVER',
  // How browsers get access. `pnpm dev` refuses the last, which it works out itself.
  'INTAKE_ACCESS_MODE',
  'INTAKE_SIGN_IN_ISSUER',
  'INTAKE_SIGN_IN_CLIENT_ID',
  // Known only so that `pnpm dev` and the API can refuse it.
  'INTAKE_OWNER_USER_ID',
  'INTAKE_PUBLIC_ORIGINS',
  'INTAKE_DEV_PORT',
  'INTAKE_DEV_TAILSCALE',
  'INTAKE_DEV_TAILSCALE_PORT',
  'INTAKE_APP_STATE',
  'INTAKE_DEV_STATE',
  'INTAKE_DEV_ADMIN_URL',
  'INTAKE_MEDIA_DECODER_IMAGE',
  'INTAKE_SECRETS_DIR',
  'INTAKE_USE_MOCK_INVENTREE',
  'INTAKE_USE_LOCAL_INVENTREE',
  'INTAKE_INVENTREE_URL',
  'INTAKE_INVENTREE_TOKEN',
  'INTAKE_INVENTREE_READ_ONLY',
  'INTAKE_INVENTREE_WRITE_ORIGIN',
  'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
  'INTAKE_CREDENTIAL_REF',
  'INTAKE_USE_MOCK_AI_AGENTS',
  'INTAKE_RUN_AGENTS_IN_VM',
  'INTAKE_VM_EVIDENCE_DELIVERY',
  'INTAKE_VM_EVIDENCE_IMAGE',
  'INTAKE_VM_PAIR',
  'INTAKE_VM_PORT',
  'INTAKE_VM_NAME',
  'INTAKE_VM_GUEST_DIR',
  'INTAKE_VM_RUNNER_IMAGE',
  'INTAKE_VM_KEEP_RUNNING',
  'INTAKE_VM_MANAGED',
  'INTAKE_SYNTHETIC_ROUTE',
  // Readable only so `pnpm dev` can refuse them; `dev:intake` reads the first four as its server names.
  'INTAKE_PROCESSING_PROFILE',
  'INTAKE_TARGET_PROFILE',
  'INTAKE_READ_ORIGIN',
  'INTAKE_DEV_API_KEY',
  // The services' minimum log level, forwarded to each one.
  'INTAKE_LOG_LEVEL',
  'INTAKE_PERSONAL_MANAGEMENT',
  'INTAKE_USE_AGENT_SESSIONS',
  'INTAKE_VM_AGENT_TOOLS',
  'INTAKE_VM_AGENT_DRAIN',
  'INTAKE_CODEX_EXECUTABLE',
  'INTAKE_CLAUDE_EXECUTABLE',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'INTAKE_ORIGIN',
  'INTAKE_DATABASE_URL',
  'INTAKE_ACTOR_ID',
  'INTAKE_TARGET_ID',
  'INTAKE_TARGET_CONTEXT_ID',
  'INTAKE_BLOB_ROOT',
  'INTAKE_DEPLOYMENT_ID',
  'INTAKE_PROCESSING_CHANNEL_SECRET',
])

const API_SETTINGS = new Set([
  'INTAKE_ACCESS_MODE',
  'INTAKE_SIGN_IN_ISSUER',
  'INTAKE_SIGN_IN_CLIENT_ID',
  // Known only so that `pnpm dev` and the API can refuse it.
  'INTAKE_OWNER_USER_ID',
  'INTAKE_PUBLIC_ORIGINS',
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'NODE_ENV',
  'INTAKE_ORIGIN',
  'INTAKE_DEV_LISTEN_PORT',
  'INTAKE_DATABASE_URL',
  'INTAKE_ACTOR_ID',
  'INTAKE_TARGET_ID',
  'INTAKE_TARGET_CONTEXT_ID',
  'INTAKE_TARGET_PROFILE',
  'INTAKE_CREDENTIAL_REF',
  'INTAKE_DEV_API_KEY',
  'INTAKE_READ_ORIGIN',
  'INTAKE_BLOB_ROOT',
  'INTAKE_DEPLOYMENT_ID',
  'INTAKE_PROCESSING_PROFILE',
  'INTAKE_SYNTHETIC_ROUTE',
  'INTAKE_PROCESSING_CHANNEL_SECRET',
  'INTAKE_SECRETS_DIR',
  'INTAKE_LOG_LEVEL',
])

/** Setup/provider secrets belong to their owners, never the standalone HTTP child. */
function apiEnvironment(environment) {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key, value]) => API_SETTINGS.has(key) && value !== undefined,
    ),
  )
}

/** Deliberately returns data: dotenv cannot set process flags, PATH or client Vite values. */
async function developmentEnvironment(
  repository,
  inherited = process.env,
  cwd = inherited.INIT_CWD ?? process.cwd(),
) {
  const selector = inherited.INTAKE_ENV_FILE
  if (selector === '') {
    return { ...inherited }
  }
  const file = selector === undefined ? join(repository, '.env') : resolve(cwd, selector)
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (selector === undefined && error.code === 'ENOENT') {
      return { ...inherited }
    }
    throw new DevelopmentEnvError('development_env_file_unreadable')
  }
  let values
  try {
    const canonicalFile = await realpath(file)
    const canonicalRepository = await realpath(repository)
    const inside = canonicalFile.startsWith(canonicalRepository + sep)
    if (
      inside &&
      (dirname(canonicalFile) !== canonicalRepository ||
        !/^\.env(?:\..+)?$/.test(basename(canonicalFile)))
    ) {
      throw new DevelopmentEnvError('development_env_file_private_location_required')
    }
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > MAX_ENV_BYTES) {
      throw new DevelopmentEnvError('development_env_file_invalid')
    }
    const buffer = Buffer.alloc(MAX_ENV_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) {
        break
      }
      length += bytesRead
    }
    if (length > MAX_ENV_BYTES) {
      throw new DevelopmentEnvError('development_env_file_invalid')
    }
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))
      values = parseEnv(content)
    } catch {
      throw new DevelopmentEnvError('development_env_file_invalid')
    }
  } catch (error) {
    if (error instanceof DevelopmentEnvError) {
      throw error
    }
    throw new DevelopmentEnvError('development_env_file_unreadable')
  } finally {
    await handle.close()
  }
  const accepted = Object.fromEntries(Object.entries(values).filter(([key]) => SETTINGS.has(key)))
  return { ...accepted, ...inherited }
}
module.exports = { developmentEnvironment, apiEnvironment }
