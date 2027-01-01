// Runs named integration files in a container on the test server's own network. Docker Desktop's
// port forwarding adds about half a millisecond to every statement sent from the host.
const { spawn, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { lstatSync, readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { TEST_PG } = require('./test-pg.cjs')

/** Holds each checkout's copy with its Linux packages, and the package store they share. */
const CACHE_VOLUME = 'bench-intake-test-beside'
/** A checkout's copy is dropped once no run has used it for this long. */
const UNUSED_DAYS = 7

/**
 * Replaces the copy's files with the ones on stdin, keeping its packages, then runs the launcher.
 * Arguments: the copy's name, then the files.
 */
const IN_CONTAINER = `
copy="/cache/checkouts/$1"
shift
mkdir -p "$copy"
touch "$copy"
find /cache/checkouts -mindepth 1 -maxdepth 1 -mtime +${UNUSED_DAYS} -exec rm -rf {} +
cd "$copy"
find . -name node_modules -prune -o ! -type d -exec rm -f {} +
tar -xf -
corepack enable
if ! pnpm install --frozen-lockfile --prefer-offline --store-dir /cache/store >/tmp/install.log 2>&1; then
  cat /tmp/install.log >&2
  exit 1
fi
cd intake-server
exec node scripts/run-test-files.cjs -- "$@" </dev/null
`

/** Integration files start no process, so they need nothing else of the host's. */
function besideFiles(files) {
  return files.every((file) => file.endsWith('.integration.test.ts'))
}

function copyName(checkout) {
  return createHash('sha256').update(checkout).digest('hex').slice(0, 12)
}

/** The `docker run` arguments. The admin URL holds a secret, so it is passed by name alone. */
function besideArguments(checkout, files, nodeVersion) {
  const copy = copyName(checkout)
  return [
    'run',
    '--rm',
    '--interactive',
    '--init',
    // One run at a time for each checkout: a second would replace the files under the first.
    '--name',
    `${CACHE_VOLUME}-${copy}`,
    '--label',
    `${TEST_PG.ownerLabel}=${TEST_PG.owner}`,
    '--network',
    `container:${TEST_PG.container}`,
    '--volume',
    `${CACHE_VOLUME}:/cache`,
    '--env',
    'CI=1',
    '--env',
    'COREPACK_HOME=/cache/corepack',
    '--env',
    `INTAKE_TEST_PROCESS_SPACE=b${copy}`,
    '--env',
    'INTAKE_TEST_ADMIN_URL',
    '--env',
    'INTAKE_TEST_ALLOW_CREATE_DATABASE',
    `node:${nodeVersion}-bookworm-slim`,
    'sh',
    '-euc',
    IN_CONTAINER,
    'sh',
    copy,
    ...files,
  ]
}

/** The same server, at the address it listens on inside its own network. */
function insideUrl(adminUrl) {
  const url = new URL(adminUrl)
  url.hostname = '127.0.0.1'
  url.port = '5432'
  return url.toString()
}

/**
 * The checkout's files as they are now, committed or not, NUL-separated. Ignored files, such as a
 * root `.env`, are left out.
 */
function checkoutFiles(checkout) {
  const listed = spawnSync(
    'git',
    ['-C', checkout, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  if (listed.status !== 0) {
    throw new Error('checkout_files_unreadable')
  }
  const present = (file) =>
    file && lstatSync(resolve(checkout, file), { throwIfNoEntry: false })?.isDirectory() === false
  return [...new Set(listed.stdout.split('\0'))].filter(present).join('\0')
}

const exited = (child) =>
  new Promise((done, failed) => {
    child.once('error', failed)
    child.once('exit', (code) => done(code ?? 1))
  })

/** Runs the files and returns the launcher's exit status. */
async function runBeside(docker, files, env, checkout = resolve(__dirname, '../..')) {
  const nodeVersion = readFileSync(resolve(checkout, '.node-version'), 'utf8').trim()
  const list = checkoutFiles(checkout)
  // Without this, macOS tar adds a `._` file beside each one that has extended attributes.
  const tar = spawn('tar', ['--null', '-T', '-', '-cf', '-'], {
    cwd: checkout,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const container = spawn(docker, besideArguments(checkout, files, nodeVersion), {
    env: { ...env, INTAKE_TEST_ADMIN_URL: insideUrl(env.INTAKE_TEST_ADMIN_URL) },
    stdio: [tar.stdout, 'inherit', 'inherit'],
  })
  // This process's copy of the pipe would keep tar waiting if the container stopped early.
  tar.stdout.destroy()
  tar.stdin.on('error', () => undefined)
  tar.stdin.end(list)
  const [packed, ran] = await Promise.all([exited(tar), exited(container)])
  return ran || packed
}

module.exports = { besideArguments, besideFiles, checkoutFiles, insideUrl, runBeside }
