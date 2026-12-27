// Deterministic session executable for Claude stream-JSON and Codex app-server. It calls the real
// intake tool server over loopback HTTP and never contacts a provider.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')

const args = process.argv.slice(2)
// The built-in tools Claude Code 2.1.319 accepts in `--tools`, as reported by the real CLI.
const CLAUDE_BUILTINS = new Set([
  'Bash',
  'Edit',
  'Glob',
  'Grep',
  'Monitor',
  'NotebookEdit',
  'Read',
  'Task',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskStop',
  'TaskUpdate',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Write',
])
// What `--bare` leaves of `--tools`: a real 2.1.319 API-key turn on the agent VM asked for the
// eight guest tools and its init frame listed only these.
const BARE_BUILTINS = new Set(['Bash', 'Edit', 'Read'])
// The adapter passes only an allowlisted environment, so the test leaves its settings in the
// private session directory the child runs in.
const settingsFile = path.join(process.cwd(), 'fake-session.json')
const settings = fs.existsSync(settingsFile)
  ? JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  : {}
// A test that cannot reach the session directory first may bake a mode into the executable.
// eslint-disable-next-line no-undef
const mode = settings.mode ?? (typeof FORCED_MODE === 'string' ? FORCED_MODE : 'normal')
// Whether a guest tool session is reported whatever the mode; the controlled runner bakes it in.
const toolProfile =
  // eslint-disable-next-line no-undef
  settings.toolProfile ?? (typeof FORCED_TOOL_PROFILE === 'boolean' && FORCED_TOOL_PROFILE)
if (args.includes('--version')) {
  process.stdout.write(
    mode === 'unknown-version' ? '2.1.320 (Claude Code)\n' : '2.1.319 (Claude Code)\n',
  )
  process.exit(0)
}
const log = (entry) => {
  if (settings.log) {
    fs.appendFileSync(settings.log, JSON.stringify(entry) + '\n')
  }
}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const here = (name) => path.join(process.cwd(), name)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** Waits until the test creates `name` in the session directory. */
async function released(name) {
  while (!fs.existsSync(here(name))) {
    await pause(100)
  }
}
/** A line longer than any session's frame limit (12 MiB on the host), which fails the reading child. */
const OVERSIZE_LINE = JSON.stringify({ type: 'user', data: 'x'.repeat(13 * 1024 * 1024) }) + '\n'
/** Logs the app's SIGTERM, which it sends once its child has recorded a failure, then exits. */
function logSigterm() {
  process.on('SIGTERM', () => {
    log({ event: 'sigterm' })
    process.exit(0)
  })
}
/** Never resolves, and keeps the CLI running until the app stops it. */
const forever = () => new Promise(() => setInterval(() => {}, 60_000))
/**
 * Closes the CLI's end of its input, so the app's next write fails with EPIPE. `destroy()` alone
 * leaves descriptor 0 open, and writes still succeed.
 */
function closeInput() {
  process.stdin.destroy()
  fs.closeSync(0)
  log({ event: 'stdin-closed' })
}

/**
 * The settings' `admission` option, independent of the mode: delays the reply to one control
 * request by `ms`, or holds it until the test creates `release`; with `once`, only the first
 * attempt in this session directory is delayed. Every control request is recorded in
 * `controls.jsonl`, and a delayed one leaves `admission-held` behind.
 */
async function admissionDelay(subtype) {
  fs.appendFileSync(here('controls.jsonl'), JSON.stringify({ subtype }) + '\n')
  const delay = settings.admission
  if (!delay || delay.subtype !== subtype) {
    return
  }
  if (delay.once && fs.existsSync(here('admission-delayed'))) {
    return
  }
  fs.writeFileSync(here('admission-delayed'), '')
  fs.writeFileSync(here('admission-held'), '')
  await (delay.release ? released(delay.release) : pause(delay.ms ?? 0))
}
/**
 * Every credential the CLI's environment holds, and the contents of the settings' `printFiles`,
 * as a tool could print them. A file it can't read fails the turn, so a test can't pass without
 * printing it. What it printed, and the capability it was given, are kept in `printed` in the
 * session directory as JSON, for the test to search the record for without printing either.
 */
const canarySecrets = () => {
  const printed = [
    process.env.INTAKE_TOOL_CAPABILITY,
    process.env.ANTHROPIC_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.CLAUDE_CODE_OAUTH_TOKEN,
    ...(settings.printFiles ?? []).map((file) =>
      fs.readFileSync(path.resolve(process.cwd(), file), 'utf8').trim(),
    ),
  ]
    .filter(Boolean)
    .join(' ')
  fs.writeFileSync(
    here('printed'),
    JSON.stringify({ capability: process.env.INTAKE_TOOL_CAPABILITY ?? '', text: printed }),
  )
  return printed
}
/**
 * Whether `CODEX_HOME/auth.json` loads as the pinned CLI loads it (codex-rs/login `storage.rs`
 * and `token_data.rs`, rust-v0.166.0): ChatGPT tokens whose `id_token` is a JWT of three
 * nonempty segments with a JSON object payload, and string access and refresh tokens.
 */
const codexSignedIn = () => {
  try {
    const { tokens } = JSON.parse(
      fs.readFileSync(path.join(process.env.CODEX_HOME ?? '', 'auth.json'), 'utf8'),
    )
    const parts = typeof tokens?.id_token === 'string' ? tokens.id_token.split('.') : []
    const claims =
      parts.length === 3 && parts.every(Boolean)
        ? JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
        : null
    return (
      claims !== null &&
      typeof claims === 'object' &&
      !Array.isArray(claims) &&
      typeof tokens.access_token === 'string' &&
      typeof tokens.refresh_token === 'string'
    )
  } catch {
    return false
  }
}
/** Prints reasoning and the credentials it can see, for raw output capture, in any mode. */
const canary =
  mode === 'raw-output-canary' || mode === 'raw-output-nested' || settings.canary === true
/**
 * A guest tool session's config as Codex reads it back: the `-c key=value` overrides it was
 * started with laid over the file's, as the real app-server's `config/read` reports them.
 */
const withOverrides = (config) => {
  if (mode !== 'guest-tools' && !toolProfile) {
    return config
  }
  args.forEach((arg, index) => {
    if (arg !== '-c') {
      return
    }
    const [key, ...rest] = args[index + 1].split('=')
    let value = rest.join('=')
    try {
      value = JSON.parse(value)
    } catch {
      // A bare TOML string.
    }
    const parts = key.split('.')
    let node = config
    for (const part of parts.slice(0, -1)) {
      node = node[part] = node[part] && typeof node[part] === 'object' ? node[part] : {}
    }
    node[parts[parts.length - 1]] = value
  })
  return config
}
// Codex 0.166.0 keeps each thread's rollout under `CODEX_HOME/sessions` (confirmed by running it;
// the change bi-040-save-agent-settings-together's notes, task 2.1). Without a `CODEX_HOME`, the fake
// keeps its threads beside the working directory, as before.
const sessionsDir = process.env.CODEX_HOME
  ? path.join(process.env.CODEX_HOME, 'sessions')
  : mode === 'resume-only'
    ? path.join(process.env.HOME, '.claude', 'projects')
    : path.join(process.cwd(), 'fake-sessions')

if (mode === 'ignore-sigterm') {
  process.on('SIGTERM', () => log({ event: 'sigterm-ignored' }))
}

function toolTarget() {
  if (args[0] === 'app-server') {
    const override = args.find((arg) => arg.startsWith('mcp_servers.intake='))
    const url = /url="([^"]+)"/.exec(override)[1]
    const variable = /bearer_token_env_var="([^"]+)"/.exec(override)[1]
    return { url, token: process.env[variable] }
  }
  const file = args[args.indexOf('--mcp-config') + 1]
  const raw = fs.readFileSync(file, 'utf8')
  log({
    event: 'mcp-config',
    contains_capability: raw.includes(process.env.INTAKE_TOOL_CAPABILITY),
  })
  const server = JSON.parse(raw).mcpServers.intake
  const header = server.headers.Authorization.replace(
    /\$\{([A-Z_]+)\}/g,
    (_, name) => process.env[name] ?? '',
  )
  return { url: server.url, token: header.replace(/^Bearer /, '') }
}

let rpc = 0
let listed
/**
 * The intake tools the CLI reports: the settings' `tools` when a test fixes them, else the tool
 * server's `tools/list`, as the real CLIs read it, so the fake offers what the session's server
 * does. A server the list cannot be read from is reported as failed, with no tools.
 */
function intakeTools() {
  listed ??= settings.tools ? Promise.resolve(settings.tools) : listTools()
  return listed
}

async function listTools() {
  try {
    const { url, token } = toolTarget()
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/list' }),
    })
    const names = (await response.json()).result.tools.map((tool) => tool.name)
    log({ event: 'tools-listed', tools: names })
    return names
  } catch (error) {
    log({ event: 'tools-list-failed', error: String(error) })
    return undefined
  }
}

/** The intake server as `mcp_status` and the init frame report it, with its tools. */
async function intakeServer() {
  const tools = await intakeTools()
  return {
    status: tools ? 'connected' : 'failed',
    tools: [...(tools ?? []), ...(tools && mode === 'extra-tool' ? ['shell'] : [])],
  }
}

async function callTool(name, toolArgs) {
  const { url, token } = toolTarget()
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: ++rpc,
    method: 'tools/call',
    params: { name, arguments: toolArgs },
  })
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    // The tool profile sends the same synthetic key with a JSON escape.
    body:
      toolProfile && mode === 'resume-only'
        ? payload.replace('fixture-', '\\u0066ixture-')
        : payload,
  })
  if (mode === 'resume-only') {
    if (response.status !== 403) throw new Error('reflected tool request was not refused')
    return
  }
  const body = await response.json()
  const result = body.result?.structuredContent
  log({ event: 'tool', name, status: response.status, ok: result?.ok, error: result?.error })
  return result
}

/** The lot a question is about: the test's, as a lead's opening names none, or the opening's. */
function questionSubject(opening) {
  return settings.subjectId ?? JSON.parse(opening).subject_id
}

// A three-step question about the session's lot: a choice, a number and a choice.
function steppedQuestion(subjectId) {
  return {
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'Two packets look alike and the count is unclear.',
    fields: settings.fields ?? ['identity', 'quantity'],
    title: 'Same Part, how many left and where it goes',
    steps: [
      {
        id: 'same_part',
        prompt: 'Are both packets the same Part?',
        assumption: 'The same Part.',
        answer: {
          kind: 'choice',
          other: true,
          options: [
            { id: 'same', label: 'Yes, same Part' },
            { id: 'different', label: 'No, different Parts' },
          ],
        },
      },
      {
        id: 'left',
        prompt: 'How many are left?',
        assumption: 'About 380.',
        answer: { kind: 'number' },
      },
      {
        id: 'place',
        prompt: 'Where does it go?',
        assumption: 'Drawer R4.',
        answer: {
          kind: 'choice',
          other: false,
          options: [
            { id: 'drawer_r4', label: 'Drawer R4' },
            { id: 'reel_rack', label: 'Reel rack' },
          ],
        },
      },
    ],
  }
}

function nestedStderr() {
  if (mode !== 'raw-output-nested') return
  const key = process.env.ANTHROPIC_API_KEY ?? process.env.OPENAI_API_KEY ?? ''
  const encoded = [...key]
    .map((char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('')
  process.stderr.write(
    'ordinary stderr diagnostic\n' + key + '\n' + JSON.stringify(JSON.stringify(encoded)) + '\n',
  )
}

/** Calls status, then (in delivery mode) waits for an in-turn message naming an inbox item. */
async function work(waitForDelivery, opening) {
  if (mode === 'resume-only') {
    await callTool('status', { text: process.env.ANTHROPIC_API_KEY ?? process.env.OPENAI_API_KEY })
    // Exercise the child environment and real loopback relay. Only our fixture port is safe.
    const proxy = new URL(process.env.HTTPS_PROXY)
    if (proxy.origin !== 'http://127.0.0.1:' + settings.proxyPort) throw new Error('wrong proxy')
    const socket = require('node:net').connect(Number(proxy.port), proxy.hostname)
    try {
      socket.setTimeout(3000, () => socket.destroy(new Error('proxy timeout')))
      const host = process.env.OPENAI_API_KEY ? 'api.openai.com' : 'api.anthropic.com'
      const request = settings.connectProvider
        ? 'CONNECT ' + host + ':443 HTTP/1.1\r\n\r\n'
        : 'ping'
      const expected = settings.connectProvider
        ? 'HTTP/1.1 200 Connection Established\r\n\r\n'
        : 'pong'
      socket.write(request)
      let reply = ''
      for await (const chunk of socket) {
        reply += chunk
        if (!expected.startsWith(reply) || reply === expected) break
      }
      if (reply !== expected) throw new Error('proxy reply')
    } finally {
      socket.destroy()
    }
    return
  }
  log({ event: 'capability', value: toolTarget().token })
  await callTool('status', { text: 'Reading the evidence' })
  if (mode === 'crash') {
    process.exit(3)
  }
  // The kernel's out-of-memory kill, optionally after a line longer than any frame limit.
  if (mode === 'oversize-then-oom') {
    // The app's SIGTERM says the line was read and refused; the kernel's kill follows it.
    const refused = new Promise((resolve) => process.on('SIGTERM', resolve))
    process.stdout.write(OVERSIZE_LINE)
    await refused
  }
  if (mode === 'oom-kill' || mode === 'oversize-then-oom') {
    process.kill(process.pid, 'SIGKILL')
  }
  // Stops reading its input, then the kernel kills it before the app's own escalation.
  // The app's SIGTERM, sent once the turn aborts, is when the kernel kills it, still before the
  // app's own escalation. Without one it exits with another code, failing the test.
  if (mode === 'oom-on-delivery') {
    process.on('SIGTERM', () => {
      log({ event: 'sigterm' })
      process.kill(process.pid, 'SIGKILL')
    })
    process.stdin.destroy()
    log({ event: 'stdin-closed' })
    await new Promise((resolve) => setTimeout(resolve, 5000))
    process.exit(9)
  }
  if (mode === 'ignore-sigterm') {
    await new Promise(() => {})
  }
  if (mode === 'hold') {
    log({ event: 'holding', cwd: process.cwd() })
    while (!fs.existsSync(path.join(process.cwd(), 'release'))) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  if (mode === 'deliver-no-ack') {
    await waitForDelivery()
  }
  if (mode === 'deliver') {
    const delivered = await waitForDelivery()
    const seq = /sequence (\d+)/.exec(delivered)?.[1]
    if (seq) {
      await callTool('read_inbox', { after_seq: seq })
    }
  }
  // Asks once; the turn after the operator answers reads the answer and acknowledges it.
  if (mode === 'ask-steps') {
    const read = await callTool('read_inbox', { after_seq: '0' })
    const answer = (read.items ?? []).find((item) => item.kind === 'answer')
    if (answer) {
      log({ event: 'answer', payload: answer.payload })
      // A lot group acknowledges by the token its last read gave, any other session by sequence.
      await callTool('read_inbox', {
        after_seq: read.items.at(-1).seq,
        ...(read.read_token ? { read_token: read.read_token } : {}),
      })
    } else {
      const asked = await callTool('ask', steppedQuestion(questionSubject(opening)))
      log({ event: 'asked', ok: asked?.ok, id: asked?.id, error: asked?.error })
    }
  }
  // Fetches the first photo of its manifest from the opening, previews a question with that
  // page as a figure, then asks it.
  if (mode === 'ask-figure') {
    const fetched = await callTool('fetch_evidence', settings.figureSource)
    const page = fetched?.pages?.[0]
    const figures =
      (settings.figureCount ?? 1) > 0 && page
        ? Array.from({ length: settings.figureCount ?? 1 }, (_, index) => ({
            source: { kind: 'evidence_page', ...settings.figureSource, page: page.page },
            view: {
              region: { x: 0, y: 0, width: page.width, height: page.height },
              quarter_turns: index % 4,
              straighten_millidegrees: 0,
            },
            marks: [
              {
                kind: 'box',
                geometry: { x: 1000, y: 1000, width: 4000, height: 4000 },
                label: `Mark ${index + 1}`,
              },
            ],
            caption: `Figure ${index + 1}`,
            why: 'Shows the packet.',
          }))
        : undefined
    const question = { ...steppedQuestion(questionSubject(opening)), figures }
    const preview = await callTool('ask', { ...question, preview: true })
    log({ event: 'previewed', ok: preview?.ok, error: preview?.error, preview: preview?.preview })
    const asked = await callTool('ask', question)
    log({ event: 'asked', ok: asked?.ok, id: asked?.id, error: asked?.error })
  }
  if (mode === 'reply') {
    const read = await callTool('read_inbox', { after_seq: '0' })
    for (const item of read.items ?? []) {
      if (item.kind === 'chat') {
        await callTool('reply', { inbox_item_id: item.id, text: 'Noted, thanks.' })
      }
    }
    const last = read.items?.at(-1)
    if (last) {
      await callTool('read_inbox', { after_seq: last.seq })
    }
  }
}

function persisted(id) {
  return fs.existsSync(path.join(sessionsDir, id))
}
function persist(id) {
  fs.mkdirSync(sessionsDir, { recursive: true })
  fs.writeFileSync(path.join(sessionsDir, id), 'transcript')
}

function inbox() {
  const queue = []
  let waiter
  return {
    push(text) {
      log({ event: 'delivered', text })
      queue.push(text)
      waiter?.()
    },
    next() {
      return new Promise((resolve) => {
        const take = () => (queue.length ? resolve(queue.shift()) : (waiter = take))
        take()
      })
    },
  }
}

/** The effective policy a real app-server reports; `loose-policy` widens the sandbox. */
function threadReply(id) {
  const apiKey = args.some((arg) => arg.includes('model_provider="bench_openai"'))
  return {
    thread: { id },
    // `invalid-model` names a model the session record refuses, so recording the start fails.
    model: settings.reflectModel
      ? process.env.OPENAI_API_KEY
      : mode === 'invalid-model'
        ? 'not a model'
        : 'fake-codex-model',
    approvalPolicy: 'never',
    // The sandbox it was started with, as the real app-server reports it.
    sandbox: {
      type:
        mode === 'loose-policy'
          ? 'workspaceWrite'
          : args.includes('sandbox_mode="danger-full-access"')
            ? 'dangerFullAccess'
            : 'readOnly',
    },
    modelProvider: apiKey ? 'bench_openai' : 'openai',
  }
}

// Codex's own MCP resource tools. A call is reported with the server its arguments name, or `codex`
// when they name none (codex-rs/core `tools/handlers/mcp_resource`, rust-v0.166.0).
const RESOURCE_CALLS = {
  'resource-listings': [
    { tool: 'list_mcp_resources', arguments: {}, reply: { resources: [] } },
    { tool: 'list_mcp_resource_templates', arguments: {}, reply: { resourceTemplates: [] } },
  ],
  'named-listings': [
    {
      tool: 'list_mcp_resources',
      arguments: { server: 'intake' },
      failed: 'resources/list failed: resources/list failed for `intake`',
    },
    {
      tool: 'list_mcp_resource_templates',
      arguments: { server: 'intake' },
      failed: 'resources/templates/list failed: resources/templates/list failed for `intake`',
    },
  ],
  'resource-read': [
    {
      tool: 'read_mcp_resource',
      arguments: { server: 'intake', uri: 'x://y' },
      failed: 'resources/read failed: resources/read failed for `intake` (x://y)',
    },
  ],
}

/** Each call's started and completed frames; one without a reply fails, as the intake server does. */
function reportResourceCalls(calls, turn) {
  for (const [index, call] of calls.entries()) {
    const item = {
      type: 'mcpToolCall',
      id: `exec-${index}`,
      server: call.arguments.server ?? 'codex',
      tool: call.tool,
      status: 'inProgress',
      arguments: call.arguments,
      appContext: null,
      mcpAppUi: null,
      pluginId: null,
      readOnlyHint: null,
      result: null,
      error: null,
      durationMs: null,
    }
    const content = [{ type: 'text', text: JSON.stringify(call.reply) }]
    const end = call.reply
      ? { status: 'completed', result: { content, structuredContent: null, _meta: null } }
      : { status: 'failed', error: { message: `${call.failed}: Mcp error: -32601: Method not found` } }
    send({ method: 'item/started', params: { ...turn, item } })
    send({
      method: 'item/completed',
      params: { ...turn, item: { ...item, ...end, durationMs: 7 } },
    })
  }
}

/**
 * Orderings of a turn's end against its delivery, for the adapter tests. Each waits on a file the
 * test creates, so the test decides the order. Returns whether the mode took over the turn.
 */
async function codexOrderingMode(turnId) {
  const completed = {
    method: 'turn/completed',
    params: { turn: { id: turnId, status: 'completed' } },
  }
  switch (mode) {
    case 'open-turn':
      // Neither result nor exit: the turn ends only by the app stopping it.
      await forever()
      return true
    case 'no-result':
      // Once the app's first inbox read is under way.
      await released('release-exit')
      process.exit(0)
      return true
    case 'result-on-release':
      await released('release-result')
      send(completed)
      log({ event: 'result-written' })
      return true
    case 'success-then-oversize':
      logSigterm()
      send(completed)
      await released('release-oversize')
      process.stdout.write(OVERSIZE_LINE)
      return true
    case 'steer-refused':
    case 'input-closed':
      logSigterm()
      closeInput()
      await forever()
      return true
    case 'success-then-crash':
      // Exits non-zero once the app has read the success.
      send(completed)
      await released('release-crash')
      process.exit(3)
      return true
    case 'steer-refused-in-teardown':
      // The test holds the steer in the app's write buffer and releases each step in turn.
      logSigterm()
      await released('release-result')
      send(completed)
      await released('release-close')
      closeInput()
      await forever()
      return true
    case 'oversize-on-release':
      logSigterm()
      await released('release-oversize')
      process.stdout.write(OVERSIZE_LINE)
      await forever()
      return true
    default:
      return false
  }
}

/** Settles once a turn the CLI started after its result has written its last frame. */
let laterTurnWritten = Promise.resolve()
let markInputClosed
/** Settles when the app closes the CLI's input. */
const inputClosed = new Promise((resolve) => (markInputClosed = resolve))

/**
 * A real 2.1.319 API-key turn on the agent VM (save-agent-settings-together, 2026-12-21): a
 * foreground command long enough for the CLI to track as a task, the result, then a second init
 * for the same session that differs from the first only in `cwd` (the command's `cd`) and `uuid`.
 * Offline, 2.1.319 starts such a turn for an item written during the last model call, even after
 * its input closes, which the fake waits for; with `deliver` it first waits for an item.
 * `laterInit` changes the second init, and `laterTurn` is how that turn ends: `answer` (default),
 * `refuse`, `error` or `no-result`.
 */
async function laterTurn(sessionId, init, deliveries, success, refusal) {
  const task = {
    task_id: 'bfake0001',
    run_id: 'fake-run',
    tool_use_id: 'toolu_fake',
    session_id: sessionId,
  }
  const command = 'cd $(mktemp -d) && sleep 4'
  send({
    type: 'system',
    subtype: 'task_started',
    ...task,
    description: command,
    is_backgrounded: false,
    task_type: 'local_bash',
    uuid: randomUUID(),
  })
  send({
    type: 'system',
    subtype: 'task_notification',
    ...task,
    status: 'completed',
    output_file: '',
    summary: command,
    uuid: randomUUID(),
  })
  const item = settings.deliver ? await deliveries.next() : undefined
  laterTurnWritten = (async () => {
    send(success)
    // The app closes the input once it reads the result; the queued turn still runs.
    await inputClosed
    // Logged first: the app may stop the CLI as soon as it reads a refused init.
    log({ event: 'later-turn', item })
    send({
      ...init,
      cwd: path.join(init.cwd, 'tmp.fake'),
      uuid: randomUUID(),
      ...settings.laterInit,
    })
    switch (settings.laterTurn ?? 'answer') {
      case 'answer':
        send({ type: 'assistant', message: { content: [{ type: 'text', text: 'Noted.' }] } })
        send(success)
        return
      case 'refuse':
        send(refusal)
        return
      case 'error':
        send({ ...success, subtype: 'error_during_execution', is_error: true })
        return
      case 'no-result':
        return
    }
  })()
  await laterTurnWritten
}

/**
 * What the settings' `agent` has the agent do with its inbox: `read` it, `acknowledge` what it read
 * by a second read past it, or also `ask` a question.
 */
async function inboxActions(opening) {
  const read = await callTool('read_inbox', { after_seq: '0' })
  if (settings.agent !== 'read') {
    await callTool('read_inbox', { after_seq: read.items.at(-1).seq })
  }
  if (settings.agent === 'ask') {
    await callTool('ask', steppedQuestion(questionSubject(opening)))
  }
}

async function claudeOrderingMode(sessionId, init, deliveries, opening) {
  const success = { type: 'result', subtype: 'success', is_error: false, session_id: sessionId }
  // A tool the session doesn't allow, which the app refuses.
  const refusal = {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'advisor', input: {} }] },
  }
  switch (mode) {
    case 'open-turn':
      // Neither result nor exit: the turn ends only by the app stopping it.
      await forever()
      return true
    case 'no-result':
      // Once the app's first inbox read is under way.
      await released('release-exit')
      process.exit(0)
      return true
    case 'result-on-release':
      await released('release-result')
      send(success)
      log({ event: 'result-written' })
      return true
    case 'refuse-after-success':
      send(success)
      send(refusal)
      return true
    case 'success-then-oversize':
      logSigterm()
      send(success)
      await released('release-oversize')
      process.stdout.write(OVERSIZE_LINE)
      await forever()
      return true
    case 'oversize-on-release':
      logSigterm()
      await released('release-oversize')
      process.stdout.write(OVERSIZE_LINE)
      await forever()
      return true
    case 'stop-wins':
      // The test holds the operator item in the app's write buffer, then has the CLI refuse it.
      // Once the test has confirmed the refusal the CLI exits cleanly, whether or not the app
      // stopped it first.
      await released('release-result')
      send(success)
      await released('release-refusal')
      closeInput()
      await released('release-exit')
      process.exit(0)
      return true
    case 'input-closed':
      logSigterm()
      closeInput()
      await forever()
      return true
    case 'success-then-crash':
      // Exits non-zero once the app has read the success.
      send(success)
      await released('release-crash')
      process.exit(3)
      return true
    case 'later-turn':
      await laterTurn(sessionId, init, deliveries, success, refusal)
      return true
    case 'refused-write-then-oom':
      // The test plays the kernel's kill once the write is refused; the app's SIGTERM can't end it.
      process.on('SIGTERM', () => log({ event: 'sigterm' }))
      closeInput()
      await forever()
      return true
    case 'after-refused-write':
      // Refuses the app's next write, then ends as the settings' `then` says once the test has
      // confirmed the refusal. It exits by itself: a SIGTERM would end it with another code.
      process.on('SIGTERM', () => {
        log({ event: 'sigterm' })
        process.exit(9)
      })
      closeInput()
      if (settings.agent) {
        await released('handed-out')
        await inboxActions(opening)
        log({ event: 'inbox-acted' })
      }
      await released('release-end')
      switch (settings.then) {
        case 'success':
          send(success)
          process.exit(0)
          return true
        case 'crash':
          process.exit(3)
          return true
        case 'login-then-crash':
        case 'login-then-kill':
          process.stdout.write(
            JSON.stringify({
              type: 'assistant',
              error: 'authentication_failed',
              message: { content: [] },
            }) + '\n',
            () =>
              settings.then === 'login-then-kill'
                ? process.kill(process.pid, 'SIGKILL')
                : process.exit(3),
          )
          await forever()
          return true
      }
      return true
    case 'output-after-refused-write': {
      // A success and a later refusal in one chunk, written once the test has confirmed the
      // refused write, or on the app's SIGTERM once its wait for the exit ends. Logged only
      // once the pipe has taken them.
      let writing
      const writeResults = () =>
        (writing ??= new Promise((resolve) =>
          process.stdout.write(
            JSON.stringify(success) + '\n' + JSON.stringify(refusal) + '\n',
            (error) => {
              log({ event: error ? 'results-write-failed' : 'results-written' })
              resolve()
            },
          ),
        ))
      process.on('SIGTERM', () => void writeResults().then(() => process.exit(0)))
      closeInput()
      await released('release-results')
      await writeResults()
      await forever()
      return true
    }
    default:
      return false
  }
}

if (args[0] === 'app-server') {
  const deliveries = inbox()
  let threadId
  let turnId
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('line', async (line) => {
    const frame = JSON.parse(line)
    const reply = (result) => send({ id: frame.id, result })
    if (frame.method === 'initialize')
      reply({
        userAgent:
          mode === 'unknown-version' ? 'bench_intake/0.166.1' : 'bench_intake/0.166.0 (test)',
      })
    // A subscription turn checks its ChatGPT sign-in first: signed in when the home's
    // `auth.json` holds ChatGPT tokens, as the CLI requires (codex-rs/login, `AuthManager`).
    if (frame.method === 'account/read') {
      const signedIn = codexSignedIn()
      reply({
        account: signedIn ? { type: 'chatgpt', email: 'fixture@example.invalid' } : null,
      })
    }
    if (frame.method === 'thread/start') {
      log({ event: 'thread-start', keys: Object.keys(frame.params).sort() })
      threadId = `fake-thread-${Date.now()}`
      persist(threadId)
      reply(threadReply(threadId))
    }
    if (frame.method === 'thread/resume') {
      log({ event: 'resume', id: frame.params.threadId })
      if (mode === 'resume-missing' || !persisted(frame.params.threadId)) {
        send({ id: frame.id, error: { code: -32600, message: 'no rollout found' } })
        return
      }
      threadId = frame.params.threadId
      reply(threadReply(threadId))
    }
    if (frame.method === 'config/read') {
      reply({
        config: withOverrides({
          mcp_servers: { intake: {} },
          approval_policy: 'never',
          sandbox_mode: 'read-only',
          web_search: 'disabled',
          features: {
            code_mode: { enabled: mode === 'code-mode' },
            goals: false,
            shell_tool: false,
            view_image: false,
            apps: false,
            plugins: false,
            remote_plugin: false,
            memories: false,
            multi_agent: false,
            request_permissions_tool: false,
          },
          skills: { bundled: { enabled: false }, include_instructions: mode === 'skills-enabled' },
        }),
      })
    }
    if (frame.method === 'mcpServerStatus/list') {
      await admissionDelay('mcp_status')
      const intake = await intakeServer()
      const tools = Object.fromEntries(intake.tools.map((name) => [name, {}]))
      // Codex 0.166.0 gives both lists for every server (app-server-protocol `McpServerStatus`).
      const resources = mode === 'served-resource' ? [{ uri: 'x://y', name: 'y' }] : []
      const serverCapabilities = { tools: { listChanged: true } }
      reply({
        data: [{ name: 'intake', serverCapabilities, tools, resources, resourceTemplates: [] }],
      })
    }
    if (frame.method === 'turn/start') {
      if (mode === 'server-request')
        send({ id: 9000, method: 'item/tool/requestUserInput', params: {} })
      turnId = `fake-turn-${Date.now()}`
      log({
        event: 'turn-start',
        keys: Object.keys(frame.params).sort(),
        effort: frame.params.effort,
      })
      // A model that doesn't accept the effort it was sent refuses the turn.
      if (mode === 'refuse-effort' && frame.params.effort !== undefined) {
        send({ id: frame.id, error: { code: -32602, message: 'unsupported reasoning effort' } })
        return
      }
      // The settings' `startReply` answers the start after an `early` notification: refused,
      // without a turn ID, or without a turn. The notification is buffered before the reply.
      if (settings.startReply) {
        const early = {
          completed: {
            method: 'turn/completed',
            params: { turn: { id: turnId, status: 'completed' } },
          },
          failed: {
            method: 'turn/completed',
            params: { turn: { id: turnId, status: 'failed', error: { codexErrorInfo: 'other' } } },
          },
          error: {
            method: 'error',
            params: { willRetry: false, error: { codexErrorInfo: 'other' } },
          },
        }[settings.early]
        send(early)
        if (settings.startReply === 'refused') {
          send({ id: frame.id, error: { code: -32600, message: 'refused' } })
        } else {
          reply(settings.startReply === 'no-turn' ? {} : { turn: {} })
        }
        return
      }
      log({ event: 'opening', text: frame.params.input[0].text })
      reply({ turn: { id: turnId } })
      if (await codexOrderingMode(turnId)) {
        return
      }
      if (mode === 'command-item' || mode === 'wrapped-call') {
        send({
          method: 'item/started',
          params: {
            threadId,
            turnId,
            item: {
              type: mode === 'wrapped-call' ? 'codeExecution' : 'commandExecution',
              id: 'c1',
              command: 'ls',
            },
          },
        })
      }
      if (RESOURCE_CALLS[mode]) {
        reportResourceCalls(RESOURCE_CALLS[mode], { threadId, turnId })
      }
      // The provider's own error kind, and text that must never be retained.
      if (mode === 'codex-context-error' || mode === 'codex-key-refused') {
        send({
          method: 'turn/completed',
          params: {
            turn: {
              id: turnId,
              status: 'failed',
              error: {
                message: 'secret provider text',
                codexErrorInfo:
                  mode === 'codex-key-refused' ? 'unauthorized' : 'contextWindowExceeded',
              },
            },
          },
        })
        return
      }
      if (mode === 'codex-http-error' || mode === 'codex-http-refused') {
        send({
          method: 'error',
          params: {
            threadId,
            turnId,
            willRetry: false,
            error: {
              message: 'secret provider text',
              codexErrorInfo: {
                httpConnectionFailed: { httpStatusCode: mode === 'codex-http-refused' ? 401 : 503 },
              },
            },
          },
        })
        return
      }
      // A retried error does not end the turn.
      if (mode === 'codex-retry-error') {
        send({
          method: 'error',
          params: {
            threadId,
            turnId,
            willRetry: true,
            error: {
              message: 'retrying',
              codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
            },
          },
        })
      }
      // Reasoning and the credentials the CLI can see, for raw output capture.
      if (canary) {
        send({
          method: 'item/completed',
          params: {
            threadId,
            turnId,
            item: {
              type: 'reasoning',
              id: 'rs_1',
              summary: [`canary reasoning ${process.env.INTAKE_TOOL_CAPABILITY}`],
              content: [],
            },
          },
        })
        send({
          method: 'item/agentMessage/delta',
          params: { threadId, turnId, itemId: 'm1', delta: `printed ${canarySecrets()}` },
        })
        // As the real CLI does, the completed item carries the whole message after its deltas.
        send({
          method: 'item/completed',
          params: {
            threadId,
            turnId,
            item: { type: 'agentMessage', id: 'm1', text: `printed ${canarySecrets()}` },
          },
        })
        process.stderr.write(`Authorization: Bearer ${process.env.INTAKE_TOOL_CAPABILITY}\n`)
        nestedStderr()
      }
      // Codex reports a tool's result, an inline image included, in one `item/completed` line, cut
      // only past 1 MiB (codex-rs/core `mcp_tool_call.rs`, rust-v0.166.0).
      if (mode === 'image-echo') {
        for (let n = 0; n < 3; n++) {
          send({
            method: 'item/completed',
            params: {
              threadId,
              turnId,
              item: {
                type: 'mcpToolCall',
                id: `call_${n}`,
                server: 'intake',
                tool: 'fetch_evidence',
                status: 'completed',
                arguments: { evidence_id: randomUUID(), version_id: randomUUID() },
                result: {
                  content: [{ type: 'image', data: 'A'.repeat(900000), mimeType: 'image/jpeg' }],
                },
              },
            },
          })
        }
      }
      await work(() => deliveries.next(), frame.params.input[0].text)
      if (settings.proposal) {
        await callTool('propose', { proposal: settings.proposal })
      }
      send({ method: 'turn/completed', params: { turn: { id: turnId, status: 'completed' } } })
    }
    if (frame.method === 'turn/steer') {
      if (frame.params.expectedTurnId !== turnId) {
        send({ id: frame.id, error: { code: -32600, message: 'turn mismatch' } })
        return
      }
      reply({ turnId })
      log({ event: 'steer', keys: Object.keys(frame.params).sort() })
      deliveries.push(frame.params.input[0].text)
    }
  })
} else {
  const deliveries = inbox()
  const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : undefined
  const sessionId = resume ?? args[args.indexOf('--session-id') + 1]
  // As Claude Code 2.1.319 does with no transcript for --resume: it answers no control request,
  // reports the error in a result frame and exits.
  if (resume && (mode === 'resume-missing' || !persisted(resume))) {
    log({ event: 'resume', id: resume })
    process.stderr.write(`No conversation found with session ID: ${resume}\n`)
    send({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      num_turns: 0,
      session_id: resume,
    })
    process.stdout.write('', () => process.exit(1))
    return
  }
  let started = false
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('line', async (line) => {
    const frame = JSON.parse(line)
    if (frame.type === 'control_request') {
      await admissionDelay(frame.request.subtype)
      let response
      if (frame.request.subtype === 'initialize')
        response = {
          claude_code_version: '2.1.319',
          current_permission_mode: 'default',
          output_style: 'default',
          session_state: 'idle',
          commands: mode === 'skills-enabled' ? ['planted'] : [],
          agents: [
            'claude',
            'Explore',
            'general-purpose',
            'Plan',
            'statusline-setup',
            ...(mode === 'web-fetch-agent' ? ['web-fetch'] : []),
            ...(mode === 'extra-agent' ? ['backend-architect'] : []),
          ].map((name) => ({ name })),
        }
      if (frame.request.subtype === 'mcp_status') {
        const intake = await intakeServer()
        response = {
          mcpServers: [
            {
              name: 'intake',
              status: intake.status,
              tools: intake.tools.map((name) => ({ name })),
            },
          ],
        }
      }
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: frame.request_id, response },
      })
      return
    }
    const text = frame.message.content[0].text
    if (started) {
      deliveries.push(text)
      return
    }
    started = true
    if (resume) {
      log({ event: 'resume', id: resume })
    }
    persist(sessionId)
    // A guest tool session reports the built-in tools it was started with, as the real CLI does,
    // which silently drops names it doesn't have.
    const toolsFlag = args.indexOf('--tools')
    const builtins =
      toolProfile ||
      mode === 'guest-tools' ||
      mode === 'guest-extra-tool' ||
      mode === 'guest-image-echo'
        ? (args[toolsFlag + 1] || '')
            .split(',')
            .filter(
              (name) =>
                CLAUDE_BUILTINS.has(name) && (!args.includes('--bare') || BARE_BUILTINS.has(name)),
            )
        : []
    log({ event: 'builtins', tools: builtins, bare: args.includes('--bare') })
    const intake = await intakeServer()
    const tools = [
      ...intake.tools.filter((name) => name !== 'shell').map((name) => `mcp__intake__${name}`),
      ...builtins,
      ...(mode === 'extra-tool' ? ['Bash'] : []),
      ...(mode === 'guest-extra-tool' ? ['NotebookEdit'] : []),
    ]
    // The settings' `holdStart` keeps the start report back until the test releases it.
    if (settings.holdStart) {
      fs.writeFileSync(here('start-held'), '')
      await released(settings.holdStart)
    }
    const init = {
      type: 'system',
      subtype: 'init',
      cwd: process.cwd(),
      uuid: randomUUID(),
      claude_code_version: settings.reflectVersion ? process.env.ANTHROPIC_API_KEY : '2.1.319',
      permissionMode: 'default',
      output_style: 'default',
      slash_commands: [],
      skills: mode === 'skills-enabled' ? ['planted'] : [],
      additional_directories: [],
      plugins: ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'].map(
        (name) => ({ name, path: 'builtin', source: `${name}@builtin` }),
      ),
      session_id: sessionId,
      model: settings.reflectModel ? process.env.ANTHROPIC_API_KEY : 'fake-claude-model',
      // Real init frames: `ANTHROPIC_API_KEY` on the VM API-key turn under `--bare`, `none` on a VM
      // subscription turn (bi-040-save-agent-settings-together notes, 2026-12-19). Unobserved without
      // `--bare`; the first VM API-key turn after this change is its check.
      apiKeySource:
        settings.apiKeySource ?? (process.env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none'),
      tools,
      mcp_servers: [{ name: 'intake', status: intake.status }],
    }
    send(init)
    if (mode === 'deferred-call')
      send({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'advisor', input: {} }] },
      })
    log({ event: 'opening', text })
    // The settings' `holdTurn` keeps a started turn running until the test releases it.
    if (settings.holdTurn) {
      fs.writeFileSync(here('turn-held'), '')
      await released(settings.holdTurn)
    }
    if (await claudeOrderingMode(sessionId, init, deliveries, text)) {
      return
    }
    const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
    log({ event: 'claude-args', model: flag('--model'), effort: flag('--effort'), resume })
    // Reasoning and the credentials the CLI can see, for raw output capture.
    if (canary) {
      send({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'thinking',
              thinking: `canary reasoning ${process.env.INTAKE_TOOL_CAPABILITY}`,
              signature: 'sig',
            },
            { type: 'text', text: `printed ${canarySecrets()}` },
          ],
        },
      })
      process.stderr.write(`Authorization: Bearer ${process.env.INTAKE_TOOL_CAPABILITY}\n`)
      nestedStderr()
    }
    // Claude echoes each tool result, an image included, as one stream-json line.
    // One evidence image is at most 1.25 MiB, and a question preview's five are 6 MiB together.
    const echoed = {
      'image-echo': [[1747624], [1747624]],
      'guest-image-echo': [[1747624], [1747624]],
      'preview-echo': [Array.from({ length: 5 }, () => 1677720)],
    }[mode]
    if (echoed) {
      for (const images of echoed) {
        send({
          type: 'user',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                content: images.map((length) => ({
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/jpeg', data: 'A'.repeat(length) },
                })),
              },
            ],
          },
        })
      }
    }
    if (
      mode === 'claude-api-error' ||
      mode === 'claude-unlisted-error' ||
      mode === 'claude-key-refused'
    ) {
      const unlisted = mode === 'claude-unlisted-error'
      send({
        type: 'assistant',
        error:
          mode === 'claude-key-refused'
            ? 'authentication_failed'
            : unlisted
              ? 'brand_new_kind'
              : 'invalid_request',
        message: { content: [{ type: 'text', text: 'API Error: 400 secret provider text' }] },
      })
      send({
        type: 'result',
        subtype: unlisted ? 'error_unheard_of' : 'error_during_execution',
        is_error: true,
        session_id: sessionId,
        api_error_status: mode === 'claude-key-refused' ? 401 : unlisted ? 42 : 529,
      })
      return
    }
    await work(() => deliveries.next(), text)
    send({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
  })
  // The CLI finishes a turn it started after its result even once its input has closed.
  lines.on('close', () => {
    markInputClosed()
    void laterTurnWritten.then(() => process.exit(0))
  })
}
