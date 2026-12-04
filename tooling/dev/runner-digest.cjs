/**
 * The runner image's source digest: a SHA-256 over every file its build chain reads, so a local
 * image built from older sources is found without building. Images carry it as a label.
 */
const { createHash } = require('node:crypto')
const { lstat, readdir, readFile } = require('node:fs/promises')
const { join, posix } = require('node:path')

const DIGEST_LABEL = 'org.bench-intake.source-digest'

/** The app image stage the runner is built on, which leaves out the UI the runner never serves. */
const APP_TARGET = 'runtime'

/**
 * The Dockerfiles that build the runner, each with the `.dockerignore` that decides its context
 * and the stage built from it. Only the sources of the stages that build runs are inputs.
 */
const RUNNER_DOCKERFILES = [
  { file: 'tooling/deployment/images/app.Dockerfile', target: APP_TARGET },
  { file: 'tooling/deployment/images/runner.Dockerfile', target: 'personal' },
]
/** The guest image is built from this directory as its whole context. */
const GUEST_CONTEXT = 'tooling/deployment/guest'

function instructionLines(dockerfile) {
  return dockerfile.replace(/\\\n/g, ' ').split('\n')
}

function words(line) {
  return line.trim().split(/\s+/)
}

/** A COPY line's `--from` stage, or null. */
function copyFrom(line) {
  const [instruction, ...rest] = words(line)
  if (instruction?.toUpperCase() !== 'COPY') {
    return null
  }
  const from = rest.find((word) => word.startsWith('--from='))
  return from ? from.slice('--from='.length) : null
}

/**
 * Refuses forms that can hide an input from this parser: a `RUN --mount`, which can read another
 * stage or the build context, and a heredoc, whose body lines would read as instructions.
 */
function checkSupported(instruction, rest) {
  if (instruction === 'RUN' && rest.some((word) => word.startsWith('--mount'))) {
    throw new Error('runner_digest_unsupported_mount')
  }
  if (rest.some((word) => word.startsWith('<<'))) {
    throw new Error('runner_digest_unsupported_heredoc')
  }
}

/** `${NAME}` and `$NAME` replaced by the global ARG defaults; others are left as they are. */
function expand(reference, defaults) {
  return reference.replace(/\$\{(\w+)\}|\$(\w+)/g, (match, braced, bare) => {
    return defaults.get(braced ?? bare) ?? match
  })
}

/**
 * Each stage's name, base and instruction lines, in order. Stage names are matched as BuildKit
 * matches them, ignoring case. A base or `COPY --from` naming a global ARG takes its default, so
 * a stage named through one is followed; an ARG with no default is an image the build supplies.
 */
function parseStages(dockerfile) {
  const stages = []
  const defaults = new Map()
  for (const line of instructionLines(dockerfile)) {
    const [word, ...rest] = words(line)
    const instruction = word?.toUpperCase()
    checkSupported(instruction, rest)
    if (instruction === 'ARG' && stages.length === 0) {
      const [name, value] = (rest[0] ?? '').split(/=(.*)/s)
      if (value !== undefined) {
        // A default may name an earlier ARG, as BuildKit resolves it in declaration order.
        defaults.set(name, expand(value.replace(/^"(.*)"$/, '$1'), defaults))
      }
    }
    if (instruction !== 'FROM') {
      stages.at(-1)?.lines.push(line)
      continue
    }
    const args = rest.filter((arg) => !arg.startsWith('--'))
    const named = args.length === 3 && args[1].toUpperCase() === 'AS'
    stages.push({
      name: named ? args[2].toLowerCase() : null,
      base: expand(args[0], defaults),
      lines: [],
      defaults,
    })
  }
  return stages
}

/**
 * The lines of the stages a build of `target` runs: the target, the stages it is built on, and
 * the stages it copies from, following each in turn. An unknown target is refused.
 */
function targetLines(dockerfile, target) {
  const stages = parseStages(dockerfile)
  const named = new Map(stages.filter((stage) => stage.name).map((stage) => [stage.name, stage]))
  if (!named.has(target.toLowerCase())) {
    throw new Error('runner_digest_unknown_target')
  }
  const needed = new Set()
  const pending = [named.get(target.toLowerCase())]
  while (pending.length > 0) {
    const stage = pending.pop()
    if (needed.has(stage)) {
      continue
    }
    needed.add(stage)
    const copied = stage.lines
      .map(copyFrom)
      .filter(Boolean)
      .map((from) => expand(from, stage.defaults))
    for (const reference of [stage.base, ...copied]) {
      // A stage is named, or numbered from 0; anything else is an image.
      const dependency =
        named.get(reference.toLowerCase()) ??
        (/^\d+$/.test(reference) ? stages[Number(reference)] : null)
      if (dependency) {
        pending.push(dependency)
      }
    }
  }
  return stages.filter((stage) => needed.has(stage)).flatMap((stage) => stage.lines)
}

/**
 * The build-context paths a Dockerfile copies: every `COPY` source, skipping `COPY --from` stage
 * copies, in the stages a build of `target` runs, or in every stage without one. A form this
 * parser can't read is refused, so a source is never silently left out.
 */
function copySources(dockerfile, target) {
  const sources = []
  const lines = target ? targetLines(dockerfile, target) : instructionLines(dockerfile)
  for (const line of lines) {
    const words = line.trim().split(/\s+/)
    if (words[0]?.toUpperCase() === 'ADD') {
      throw new Error('runner_digest_unsupported_copy')
    }
    if (words[0]?.toUpperCase() !== 'COPY') {
      continue
    }
    const flags = words.slice(1).filter((word) => word.startsWith('--'))
    const paths = words.slice(1 + flags.length)
    if (flags.some((flag) => flag.startsWith('--from='))) {
      continue
    }
    if (paths.length < 2 || paths[0].startsWith('[') || paths.some((path) => path.includes('$'))) {
      throw new Error('runner_digest_unsupported_copy')
    }
    sources.push(...paths.slice(0, -1).map((path) => path.replace(/^\.\//, '').replace(/\/$/, '')))
  }
  return sources
}

/**
 * A `.dockerignore` file as BuildKit reads it: each pattern cleaned of `./` and of leading and
 * trailing `/`, `!` re-including, and the last pattern that matches a path or one of its parent
 * directories deciding whether the context sends it.
 */
function ignoreMatcher(text) {
  const patterns = []
  for (const raw of text.split('\n')) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const include = line.startsWith('!')
    if (include) {
      line = line.slice(1).trim()
    }
    const cleaned = posix.normalize(line).replace(/^\/+/, '').replace(/\/+$/, '')
    if (!cleaned || cleaned === '.') {
      continue
    }
    patterns.push({ include, regex: patternRegex(cleaned), prefix: literalPrefix(cleaned) })
  }
  const matches = (regex, path) => {
    const parts = path.split('/')
    return parts.some((_, index) => regex.test(parts.slice(0, index + 1).join('/')))
  }
  return {
    ignored(path) {
      let ignored = false
      for (const { include, regex } of patterns) {
        if (matches(regex, path)) {
          ignored = !include
        }
      }
      return ignored
    },
    /** Whether something under an ignored directory could still be sent, so a walk goes in. */
    mayReinclude(directory) {
      return patterns.some(
        ({ include, prefix }) =>
          include && (prefix.startsWith(`${directory}/`) || `${directory}/`.startsWith(prefix)),
      )
    },
  }
}

/** Moby's pattern rules: `**` spans directories; `*` and `?` stay within one. */
function patternRegex(pattern) {
  let source = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*') {
      index += 1
      if (pattern[index + 1] === '/') {
        index += 1
      }
      source += index + 1 >= pattern.length ? '.*' : '(.*/)?'
    } else if (char === '*') {
      source += '[^/]*'
    } else if (char === '?') {
      source += '[^/]'
    } else if (char === '\\' && index + 1 < pattern.length) {
      index += 1
      source += `\\${pattern[index]}`
    } else if (char === '[' || char === ']') {
      source += char
    } else {
      source += char.replace(/[.+^${}()|]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/** The part of a pattern before its first wildcard. */
function literalPrefix(pattern) {
  const wildcard = pattern.search(/[*?[\\]/)
  return wildcard === -1 ? pattern : pattern.slice(0, wildcard)
}

/**
 * The files a build context sends under `paths`, as repository paths: whatever `ignore` doesn't
 * exclude, whether Git tracks them, ignores them or has never seen them.
 */
async function contextFiles(repository, context, paths, ignore) {
  const files = []
  const visit = async (path) => {
    const absolute = join(repository, context, path)
    let entry
    try {
      entry = await lstat(absolute)
    } catch (error) {
      if (error.code === 'ENOENT') {
        return
      }
      throw error
    }
    const excluded = path !== '.' && ignore.ignored(path)
    if (entry.isDirectory()) {
      if (excluded && !ignore.mayReinclude(path)) {
        return
      }
      for (const name of await readdir(absolute)) {
        await visit(path === '.' ? name : `${path}/${name}`)
      }
    } else if (!excluded) {
      files.push(posix.join(context, path))
    }
  }
  for (const path of paths) {
    await visit(path)
  }
  return files
}

/**
 * Each build context the runner's chain sends: the Dockerfile and ignore file that define it, and
 * the paths its stages copy.
 */
async function inputGroups(repository, { read = readFile } = {}) {
  const groups = []
  for (const { file, target } of RUNNER_DOCKERFILES) {
    const text = await read(join(repository, file), 'utf8')
    groups.push({
      context: '',
      ignoreFile: `${file}.dockerignore`,
      files: [file, `${file}.dockerignore`],
      paths: copySources(text, target),
    })
  }
  // The guest image is built with its whole directory as the context.
  groups.push({
    context: GUEST_CONTEXT,
    ignoreFile: `${GUEST_CONTEXT}/.dockerignore`,
    files: [`${GUEST_CONTEXT}/Dockerfile`, `${GUEST_CONTEXT}/.dockerignore`],
    paths: ['.'],
  })
  return groups
}

/** Every path the digest covers, from the Dockerfiles themselves. */
async function digestInputs(repository, { read = readFile } = {}) {
  const inputs = new Set()
  for (const { context, files, paths } of await inputGroups(repository, { read })) {
    files.forEach((file) => inputs.add(file))
    paths.forEach((path) => inputs.add(posix.join(context, path)))
  }
  return [...inputs].sort()
}

/** A file's content, or null when it doesn't exist. */
async function readIfPresent(read, path, encoding) {
  try {
    return await read(path, encoding)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/**
 * The digest of the runner's sources as they are in the checkout now: every file its build
 * contexts send, chosen by Docker's ignore files rather than Git's, uncommitted edits included.
 */
async function sourceDigest(repository, { read = readFile } = {}) {
  const files = new Set()
  for (const group of await inputGroups(repository, { read })) {
    const ignore = ignoreMatcher(
      (await readIfPresent(read, join(repository, group.ignoreFile), 'utf8')) ?? '',
    )
    group.files.forEach((file) => files.add(file))
    for (const file of await contextFiles(repository, group.context, group.paths, ignore)) {
      files.add(file)
    }
  }
  const digest = createHash('sha256')
  for (const file of [...files].sort()) {
    const content = await readIfPresent(read, join(repository, file))
    if (content !== null) {
      const fileHash = createHash('sha256').update(content).digest('hex')
      digest.update(`${file}\0${fileHash}\n`)
    }
  }
  return digest.digest('hex')
}

module.exports = {
  APP_TARGET,
  DIGEST_LABEL,
  contextFiles,
  copySources,
  digestInputs,
  ignoreMatcher,
  sourceDigest,
}
