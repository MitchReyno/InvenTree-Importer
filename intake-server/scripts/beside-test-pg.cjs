// Runs named integration files in a container on the test server's own network. Docker Desktop's
// port forwarding adds about half a millisecond to every statement sent from the host.
const { spawn, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { lstatSync, readFileSync, realpathSync } = require('node:fs')
const { dirname, resolve } = require('node:path')
const { TEST_PG } = require('./test-pg.cjs')

/**
 * The container, and the volume with each checkout's copy, its Linux packages and the package store.
 * One run at a time, whatever its checkout: runs would share the server's ports, and the next run
 * can then tell that a database left in this process space has no owner.
 */
const BESIDE = 'bench-intake-test-beside'
const PROCESS_SPACE = 'b000000000001'
/** The host's settings that choose how much a test does, so a file runs the same cases here. */
const TEST_SETTING = /^CI$|(^|_)(CASES|FIRST|PROFILE|REPLAY|SEEDS?|STEPS|TRACE)$/
/** The new files that are copied: code. Any other may hold a credential, so it has to be staged. */
const NEW_CODE = /^[^.].*\.(cjs|mjs|js|ts|tsx|sql)$/
/** Where the integration files and their helpers read those settings. */
const TEST_CODE =
  /^(intake-server\/src\/.*\.integration\.test|intake-server\/tests\/support\/.*|test-kit\/src\/.*)\.ts$/
/** `docker run` could not start the container, as when its name is in use. */
const NOT_STARTED = 125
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
if ! CI=1 pnpm install --frozen-lockfile --prefer-offline --store-dir /cache/store >/tmp/install.log 2>&1; then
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
function besideArguments(checkout, files, nodeVersion, settings) {
  const copy = copyName(checkout)
  return [
    'run',
    '--rm',
    '--interactive',
    '--init',
    '--name',
    BESIDE,
    '--label',
    `${TEST_PG.ownerLabel}=${TEST_PG.owner}`,
    '--network',
    `container:${TEST_PG.container}`,
    '--volume',
    `${BESIDE}:/cache`,
    '--env',
    'COREPACK_HOME=/cache/corepack',
    '--env',
    `INTAKE_TEST_PROCESS_SPACE=${PROCESS_SPACE}`,
    ...settings.flatMap((name) => ['--env', name]),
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
 * The checkout's tracked files as they are now, and its new code files, NUL-separated. Ignored
 * files, such as a root `.env`, are left out.
 */
function checkoutFiles(checkout) {
  const listed = (...options) => {
    const result = spawnSync('git', ['-C', checkout, 'ls-files', '-z', ...options], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (result.status !== 0) {
      throw new Error('checkout_files_unreadable')
    }
    return result.stdout.split('\0')
  }
  const added = listed('--others', '--exclude-standard').filter((file) => NEW_CODE.test(file))
  // A directory replaced by a link would bring in files from outside the checkout.
  const root = realpathSync(checkout)
  const present = (file) =>
    file &&
    lstatSync(resolve(root, file), { throwIfNoEntry: false })?.isDirectory() === false &&
    realpathSync(dirname(resolve(root, file))) === dirname(resolve(root, file))
  return [...new Set([...listed('--cached'), ...added])].filter(present).join('\0')
}

const exited = (child) =>
  new Promise((done, failed) => {
    child.once('error', failed)
    child.once('exit', (code) => done(code ?? 1))
  })

/** The set host settings that the tests themselves read, so no other variable reaches the container. */
function testSettings(checkout, files, env) {
  const read = files
    .split('\0')
    .filter((file) => TEST_CODE.test(file))
    .map((file) => readFileSync(resolve(checkout, file), 'utf8'))
    .join('\n')
  return Object.keys(env).filter(
    (name) => TEST_SETTING.test(name) && new RegExp(`\\b${name}\\b`).test(read),
  )
}

/** Creates the volume, or refuses one of that name that this script did not make. */
function ownVolume(docker, env) {
  const volume = (...args) => spawnSync(docker, ['volume', ...args], { encoding: 'utf8', env })
  volume('create', '--label', `${TEST_PG.ownerLabel}=${TEST_PG.owner}`, BESIDE)
  const found = volume('inspect', '--format', '{{json .}}', BESIDE)
  const { Labels, Options } = found.status === 0 ? JSON.parse(found.stdout) : {}
  if (Labels?.[TEST_PG.ownerLabel] !== TEST_PG.owner || Object.keys(Options ?? {}).length) {
    throw new Error('beside_pg_volume_not_owned')
  }
}

/**
 * The copy must stay on this machine, so Docker has to be reached through a local socket. Docker
 * names the endpoint it would use, since a context, a variable or its configuration can set it.
 */
function requireLocalDocker(docker, env) {
  const context = spawnSync(
    docker,
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { encoding: 'utf8', env },
  )
  if (context.status !== 0 || !/^(unix|npipe):\/\//.test(context.stdout)) {
    throw new Error('beside_pg_needs_local_docker')
  }
}

/** Runs the files and returns the launcher's exit status. */
async function runBeside(docker, files, env, checkout = resolve(__dirname, '../..')) {
  const nodeVersion = readFileSync(resolve(checkout, '.node-version'), 'utf8').trim()
  const list = checkoutFiles(checkout)
  const settings = testSettings(checkout, list, env)
  ownVolume(docker, env)
  // TODO(#1808): tar follows a listed file's directory if it became a link since the list was made.
  // Without this, macOS tar adds a `._` file beside each one that has extended attributes.
  const tar = spawn('tar', ['--null', '-T', '-', '-cf', '-'], {
    cwd: checkout,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const container = spawn(docker, besideArguments(checkout, files, nodeVersion, settings), {
    env: { ...env, INTAKE_TEST_ADMIN_URL: insideUrl(env.INTAKE_TEST_ADMIN_URL) },
    stdio: [tar.stdout, 'inherit', 'inherit'],
  })
  // This process's copy of the pipe would keep tar waiting if the container stopped early.
  tar.stdout.destroy()
  tar.stdin.on('error', () => undefined)
  tar.stdin.end(list)
  // A terminal's Ctrl-C reaches the container's client by itself; a stop sent to this process alone
  // would leave it running, and its name taken.
  const forward = () => container.kill('SIGTERM')
  process.on('SIGTERM', forward)
  const [packed, ran] = await Promise.all([exited(tar), exited(container)]).finally(() =>
    process.off('SIGTERM', forward),
  )
  if (ran === NOT_STARTED) {
    process.stderr.write(
      'The container did not start. If another run is using it, wait for that or leave out --beside-pg.\n',
    )
  }
  return ran || packed
}

module.exports = {
  besideArguments,
  besideFiles,
  checkoutFiles,
  insideUrl,
  ownVolume,
  requireLocalDocker,
  runBeside,
  TEST_SETTING,
  testSettings,
}
