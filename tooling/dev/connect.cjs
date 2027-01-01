#!/usr/bin/env node
// `pnpm dev:connect`: asks about a real InvenTree, checks each answer against it, and saves it for
// `pnpm dev`. Nothing is saved until every check has passed.

const { spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { createRequire } = require('node:module')
const { mkdir } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { parseArgs } = require('node:util')
const { developmentEnvironment } = require('./environment.cjs')
const { refusalLines } = require('./live-app.cjs')
const {
  DEFAULT_NAME,
  claimServer,
  inventorySetting,
  readServer,
  removeLeftovers,
  requireServerName,
  saveServer,
  serversDirectory,
  setDefaultServer,
  useSavedServer,
} = require('./saved-servers.cjs')
const {
  DevelopmentSettingsError,
  refuseRetiredSettings,
  settingsRefusalLines,
  switchValue,
} = require('./settings.cjs')
const { readTailnetIdentity, tailscaleOption } = require('./tailnet.cjs')
const { openTerminal } = require('./terminal.cjs')

const repository = resolve(__dirname, '../..')
const USAGE = `pnpm dev:connect [--server <name>]

Connects \`pnpm dev\` to a real InvenTree. It asks for the address, the sign-in client and the
API tokens, checks each one and saves them privately as <name>, or "${DEFAULT_NAME}". Plain \`pnpm dev\` in this
checkout then uses it. Run it again to change a saved server. See docs/sign-in.md.
`
const CALLBACK_PATH = '/api/v1/session/callback'
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const SECRET = /^[!-~]{1,4096}$/

const UNREACHABLE = 'InvenTree didn’t answer. Check the address and that it is running.'

const ADDRESS_PROBLEMS = {
  certificate_untrusted:
    'This computer doesn’t trust that InvenTree’s certificate. If it comes from a private certificate authority, set NODE_EXTRA_CA_CERTS to the full path of the authority’s certificate in your shell, not in `.env`, for this command and for `pnpm dev`.',
  certificate_invalid:
    'That InvenTree’s certificate has expired or is for another address. Fix the certificate, or use the address it is for.',
  unreachable: UNREACHABLE,
  not_inventree: 'That address answers, but not as InvenTree.',
  too_old: 'That InvenTree is older than 1.7.0, which is needed for safe sign-in. Update it first.',
  sign_in_off: `Sign-in is turned off in that InvenTree. Set this for it, then restart it:

  INVENTREE_FLAGS='{"OIDC": [{"condition": "boolean", "value": true}]}'
`,
  address_differs:
    'InvenTree knows itself by another address. Use the one in its INVENTREE_SITE_URL setting.',
  sign_in_unusable:
    'InvenTree’s sign-in details can’t be used. Check its INVENTREE_SITE_URL setting.',
}

const CLIENT_PROBLEMS = {
  unreachable: UNREACHABLE,
  client_refused: 'InvenTree refused that client ID or secret.',
  client_wrong_kind: 'That client isn’t set to the “Authorization code” grant type.',
}

const RETRY = 'Press Enter to try the same one again.'

function refusal(code, details) {
  return Object.assign(new Error(code), { details })
}

/** The origin of what was typed, or why it can't be used. HTTPS is assumed. */
function parsedAddress(typed) {
  const text = typed.includes('://') ? typed : `https://${typed}`
  const url = URL.canParse(text) ? new URL(text) : undefined
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return { problem: 'That isn’t a web address.' }
  }
  if (url.protocol === 'http:' && !LOOPBACK.includes(url.hostname)) {
    return { problem: 'Use an https:// address. Plain HTTP is accepted only on this computer.' }
  }
  return { address: url.origin }
}

/** Asks until there is an answer. Enter keeps what is there, which a secret never shows. */
async function required(
  { ask, say },
  question,
  { fallback, hidden = false, keep = 'keep it' } = {},
) {
  const shown = hidden ? `Enter to ${keep}` : fallback
  while (true) {
    const typed = await ask(fallback ? `${question} [${shown}]:` : `${question}:`, { hidden })
    const answer = typed || fallback
    if (answer) {
      return answer
    }
    say('An answer is needed.')
  }
}

async function confirmed({ ask }, question, yes = false) {
  const typed = (await ask(`${question} [${yes ? 'Y/n' : 'y/N'}]`)).toLowerCase()
  return typed === '' ? yes : typed === 'y' || typed === 'yes'
}

async function askAddress(terminal, checks, saved) {
  let fallback = saved?.address
  while (true) {
    const typed = await required(terminal, 'InvenTree address', { fallback })
    const { address, problem } = parsedAddress(typed)
    const refused = problem ?? ADDRESS_PROBLEMS[await checks.checkAddress(address)]
    if (!refused) {
      return address
    }
    terminal.say(refused)
    fallback = address ?? fallback
  }
}

function clientInstructions(address, returnAddresses) {
  return `
In InvenTree’s admin site (${address}/admin/), add an application under “Django OAuth Toolkit”:

  Client type               Confidential
  Authorization grant type  Authorization code
  Algorithm                 RSA with SHA-2 256
  Hash client secret        On
  Redirect URIs             ${returnAddresses.join('\n                            ')}

If you use \`pnpm dev --tailscale\`, set INTAKE_DEV_TAILSCALE=1 in \`.env\` and run this again, so its
address is listed too.

Copy the client secret before you save, because InvenTree doesn’t show it again.
`
}

async function askClient(terminal, checks, { address, saved, returnAddresses }) {
  let { clientId, clientSecret } = saved ?? {}
  terminal.say(clientInstructions(address, returnAddresses))
  while (true) {
    clientId = await required(terminal, 'Client ID', { fallback: clientId })
    clientSecret = await required(terminal, 'Client secret', {
      fallback: clientSecret,
      hidden: true,
    })
    if (SECRET.test(clientSecret) && SECRET.test(clientId)) {
      const problem = await checks.checkClient(
        address,
        { clientId, clientSecret },
        returnAddresses[0],
      )
      if (!problem) {
        return { clientId, clientSecret }
      }
      terminal.say(
        CLIENT_PROBLEMS[problem] ?? 'InvenTree’s answer didn’t say whether the client is right.',
      )
      if (problem === 'unclear' && (await confirmed(terminal, 'Use it anyway?'))) {
        return { clientId, clientSecret }
      }
    } else {
      terminal.say('A client ID and secret have no spaces or special characters.')
    }
  }
}

/** Why an account can't be used as asked, or undefined. */
function accountProblem(account, readerUserId) {
  if (account.kind === 'token_refused') {
    return 'InvenTree refused that token.'
  }
  if (account.kind === 'too_old') {
    return ADDRESS_PROBLEMS.too_old
  }
  if (account.kind !== 'account') {
    return 'InvenTree’s answer couldn’t be read.'
  }
  if (account.userId === readerUserId) {
    return `That token is ${account.username}’s, the same user as the reader. Writing needs a separate user.`
  }
  return account.missing.length > 0
    ? `${account.username} is missing these permissions: ${account.missing.join(', ')}. Add them in InvenTree.`
    : undefined
}

async function askAccount(terminal, checks, { address, role, question, saved, readerUserId }) {
  let token = saved
  let keep = 'keep it'
  while (true) {
    token = await required(terminal, question, { fallback: token, hidden: true, keep })
    const account = SECRET.test(token)
      ? await checks.checkAccount(address, token, role)
      : { kind: 'token_refused' }
    const problem = accountProblem(account, readerUserId)
    if (!problem) {
      terminal.say(`That is ${account.username}, with the permissions it needs.`)
      return { token, account }
    }
    terminal.say(`${problem} ${RETRY}`)
    keep = 'try it again'
  }
}

/** Whether approvals may add records, asked only where a live app could do it. */
async function askApprovals(terminal, { address, reader, saved }) {
  if (!address.startsWith('https:') || !reader.canBeWritten) {
    terminal.say(
      `Bench Intake can only read this server${address.startsWith('https:') ? ', because its version isn’t supported for writing' : ' over plain HTTP'}.`,
    )
    return false
  }
  return confirmed(
    terminal,
    'May approved imports add records to this InvenTree? Nothing in Bench Intake can undo them.',
    saved?.approvals,
  )
}

async function askWriter(terminal, checks, { address, reader, saved }) {
  while (true) {
    const writer = await askAccount(terminal, checks, {
      address,
      role: 'writer',
      question: 'Writer’s API token',
      saved: saved?.writerToken,
      readerUserId: reader.userId,
    })
    const before = saved?.writerUserId
    if (!before || before === writer.account.userId) {
      return writer
    }
    terminal.say(
      'This server was set up with another writer. If it was designated, this app’s batches and its record of what it wrote must be discarded before it can write again. See docs/live-app.md.',
    )
    if (await confirmed(terminal, 'Use this writer?')) {
      return writer
    }
  }
}

/** Every question and check, in order. Returns what to save. */
async function questions(terminal, checks, { existing, returnAddresses }) {
  const address = await askAddress(terminal, checks, existing)
  // Another server never gets this one's secrets.
  const saved = existing?.address === address ? existing : undefined
  const client = await askClient(terminal, checks, { address, saved, returnAddresses })
  const { token: readerToken, account: reader } = await askAccount(terminal, checks, {
    address,
    role: 'reader',
    question: 'Reader’s API token',
    saved: saved?.readerToken,
  })
  const server = { address, ...client, readerToken }
  if (!(await askApprovals(terminal, { address, reader, saved }))) {
    // Kept, so a later change of writer is still noticed.
    const { writerUserId } = saved ?? {}
    return { ...server, approvals: false, ...(writerUserId ? { writerUserId } : {}) }
  }
  const writer = await askWriter(terminal, checks, { address, reader, saved })
  return {
    ...server,
    approvals: true,
    writerToken: writer.token,
    writerUserId: writer.account.userId,
  }
}

/** What in this checkout's settings keeps plain `pnpm dev` from using the server. */
function hiddenBy(settings, name) {
  if (settings.INTAKE_SERVER) {
    return settings.INTAKE_SERVER === name ? undefined : 'INTAKE_SERVER'
  }
  return settings.INTAKE_ENV_FILE === '' ? 'INTAKE_ENV_FILE' : inventorySetting(settings)
}

/** The settings that keep approvals from writing, each with why. */
function writingStoppedBy(settings) {
  return [
    ['INTAKE_INVENTREE_READ_ONLY', 'keeps this server read-only'],
    ['INTAKE_USE_MOCK_AI_AGENTS', 'a server that can write refuses'],
  ]
    .filter(([setting]) => switchValue(settings, setting) === true)
    .map(([setting, why]) => `${setting} is true, which ${why}.`)
}

function startAdvice(settings, name) {
  const setting = hiddenBy(settings, name)
  if (!setting) {
    return `\nSaved as ${name}. Plain \`pnpm dev\` in this checkout now uses it.`
  }
  const is = setting === 'INTAKE_ENV_FILE' ? 'is empty' : 'is set'
  return `\nSaved as ${name}. ${setting} ${is}, so plain \`pnpm dev\` won’t use this server. Remove that setting, or run \`pnpm dev --server ${name}\`.`
}

/** Designation stays a separate act: the operator types the address again. */
async function offerDesignation(terminal, { name, address, isDesignated, designate }) {
  if (await isDesignated()) {
    terminal.say(
      'This server is already designated, for the writer it had then. If you have changed the writer since, follow “Discard an app instance” in docs/live-app.md before starting it.',
    )
    return
  }
  terminal.say(
    '\nOne step is left before approvals can add records: designating the server. It adds nothing to InvenTree.',
  )
  while (true) {
    const typed = await terminal.ask(
      'Type the address again to do it now, or press Enter to do it later:',
    )
    if (typed === address) {
      terminal.close()
      if (!(await designate(typed))) {
        terminal.say(
          `The server is saved but not designated. To try again, run \`pnpm dev:connect${name === DEFAULT_NAME ? '' : ` --server ${name}`}\`.`,
        )
      }
      return
    }
    if (typed === '') {
      terminal.say(
        'Run this command again when you’re ready. Until then `pnpm dev` won’t start it.',
      )
      return
    }
    terminal.say(`That isn’t ${address}.`)
  }
}

/** One whole run for a server this process holds. */
async function connect({ terminal, checks, settings, name, returnAddresses, store, designation }) {
  const existing = await store.read()
  terminal.say(
    existing
      ? `Changing the saved server ${name}. Press Enter to keep an answer.`
      : `Connecting an InvenTree, to be saved as ${name}.`,
  )
  const server = await questions(terminal, checks, { existing, returnAddresses })
  await terminal.requireRunning()
  await store.save(server)
  terminal.say(startAdvice(settings, name))
  await store.release()
  if (!server.approvals) {
    return
  }
  const stopping = writingStoppedBy(settings)
  if (stopping.length > 0) {
    stopping.forEach(terminal.say)
    terminal.say('Remove that first, then run this command again to finish.')
  } else {
    await offerDesignation(terminal, { name, address: server.address, ...designation })
  }
}

/** Every address `pnpm dev` is opened at here, which InvenTree must send people back to. */
async function returnAddressesFor(settings, readIdentity = readTailnetIdentity) {
  const origins = [`http://127.0.0.1:${settings.INTAKE_DEV_PORT || 4330}`]
  const tailscale = tailscaleOption(settings, [])
  if (tailscale) {
    origins.push((await readIdentity('tailscale', tailscale.port)).origin)
  }
  return origins.map((origin) => `${origin}${CALLBACK_PATH}`)
}

function requestedServer(argv) {
  try {
    return parseArgs({
      args: argv.filter((argument) => argument !== '--'),
      options: { server: { type: 'string' }, help: { type: 'boolean' } },
      strict: true,
    }).values
  } catch {
    throw refusal('unknown_connect_arguments', [USAGE.split('\n')[0]])
  }
}

async function main() {
  const { help, server } = requestedServer(process.argv.slice(2))
  if (help) {
    process.stdout.write(USAGE)
    return
  }
  const name = requireServerName(server ?? DEFAULT_NAME)
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw refusal('connect_needs_a_terminal', ['Run `pnpm dev:connect` in a terminal.'])
  }
  const settings = await developmentEnvironment(repository)
  refuseRetiredSettings(settings)
  const intakeRequire = createRequire(join(repository, 'intake-server/package.json'))
  // The checks reach server code that Node's own type stripping can't load.
  intakeRequire('tsx/cjs/api').register()
  intakeRequire('#/time/install.ts')
  const checks = intakeRequire('#/dev/connect-checks.ts')
  const { claimStore, writeOwnerOnlyFile } = intakeRequire('#/inventory/credential-store.ts')
  const directory = await serversDirectory(settings)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const release = await claimServer(directory, name)
  const terminal = openTerminal()
  try {
    await removeLeftovers(directory, name)
    const store = {
      async read() {
        // An API can outlive a killed launcher, and still holds its secrets folder.
        const secrets = join(directory, name, 'secrets')
        if (existsSync(secrets)) {
          const unclaim = await claimStore(secrets).catch((error) => {
            throw error.message === 'secret_store_in_use'
              ? refusal('saved_server_in_use', [`Stop the app that uses ${name} first.`])
              : refusal('saved_server_unusable', [
                  `${secrets} can’t be checked. Make sure nothing uses it, delete ${join(directory, name)}, then run this again.`,
                ])
          })
          await unclaim()
        }
        // A damaged server is set up afresh.
        return readServer(directory, name).catch(() => undefined)
      },
      async save(answers) {
        await saveServer(directory, name, answers, writeOwnerOnlyFile)
        await setDefaultServer(directory, repository, name)
      },
      release,
    }
    const designation = {
      async isDesignated() {
        try {
          const { appStateRoot } = require('./app-state.cjs')
          const { requireDesignatedApp } = intakeRequire('#/dev/writer-files.ts')
          const used = await useSavedServer(settings, { server: name })
          await requireDesignatedApp(await appStateRoot(used.settings))
          return true
        } catch {
          // Not designated, or nothing has started yet; the designation itself says which.
          return false
        }
      },
      designate: async (address) =>
        spawnSync(
          process.execPath,
          [
            join(repository, 'tooling/dev.cjs'),
            '--designate',
            `--server=${name}`,
            `--confirm-origin=${address}`,
            `--label=${name}`,
          ],
          { stdio: 'inherit' },
        ).status === 0,
    }
    const returnAddresses = await returnAddressesFor(settings)
    await connect({ terminal, checks, settings, name, returnAddresses, store, designation })
  } finally {
    terminal.close()
    await release()
  }
}

if (require.main === module) {
  main().catch((error) => {
    const lines =
      error instanceof DevelopmentSettingsError
        ? settingsRefusalLines(error)
        : refusalLines(
            error,
            /^[a-z0-9_]+$/.test(error?.message ?? '') ? error.message : 'connect_failed',
          )
    process.stderr.write(`${lines.join('\n')}\n`)
    process.exitCode = 1
  })
}

module.exports = { connect, parsedAddress, returnAddressesFor }
