/**
 * The runner image's source digest: a SHA-256 over every file its build chain reads, so a local
 * image built from older sources is found without building. Images carry it as a label.
 */
const { createHash } = require('node:crypto')
const { lstat, readdir, readFile, readlink } = require('node:fs/promises')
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
/** The guest image is built with this directory as its context. */
const GUEST_CONTEXT = 'tooling/deployment/guest'

function instructionLines(dockerfile) {
  // Parser directives lead the file; another escape character changes how lines continue.
  dockerfile = dockerfile.replace(/^\uFEFF/, '')
  for (const line of dockerfile.split('\n')) {
    const directive = /^#\s*([a-z]+)\s*=\s*(.*?)\s*$/i.exec(line)
    if (!directive) {
      break
    }
    if (directive[1].toLowerCase() === 'escape' && directive[2] !== '\\') {
      throw new Error('runner_digest_unsupported_escape')
    }
  }
  const lines = []
  let pending = null
  for (const line of dockerfile.split('\n')) {
    // A comment line is skipped wherever it is, so a `\\` ending one continues nothing; inside
    // a continued instruction a blank line is skipped too.
    if (/^\s*#/.test(line) || (pending !== null && /^\s*$/.test(line))) {
      continue
    }
    const continued = /\\\s*$/.test(line)
    // The next line follows on directly, as BuildKit joins them: no space is added.
    pending = (pending ?? '') + (continued ? line.replace(/\\\s*$/, '') : line)
    if (!continued) {
      lines.push(pending)
      pending = null
    }
  }
  if (pending !== null) {
    lines.push(pending)
  }
  return lines
}

function words(line) {
  return line.trim().split(/\s+/)
}

/** A COPY line's `--from` stage, or null. */
/** An instruction's leading flags and the words after them; BuildKit stops at the first other. */
function leadingFlags(rest) {
  const count = rest.findIndex((word) => !word.startsWith('--'))
  const end = count === -1 ? rest.length : count
  return { flags: rest.slice(0, end), args: rest.slice(end) }
}

function copyFrom(line) {
  const [instruction, ...rest] = words(line)
  if (instruction?.toUpperCase() !== 'COPY') {
    return null
  }
  const from = leadingFlags(rest).flags.find((word) => word.startsWith('--from='))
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
  // A trigger runs in whichever stage builds on this one, copying what the parser can't see.
  if (instruction === 'ONBUILD') {
    throw new Error('runner_digest_unsupported_onbuild')
  }
  // A heredoc may name a file descriptor first, as in `3<<EOF`.
  if (rest.some((word) => /^\d*<</.test(word))) {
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
  const supplied = new Set()
  for (const line of instructionLines(dockerfile)) {
    const [word, ...rest] = words(line)
    const instruction = word?.toUpperCase()
    checkSupported(instruction, rest)
    if (instruction === 'ARG' && stages.length === 0) {
      const [name, value] = (rest[0] ?? '').split(/=(.*)/s)
      if (value !== undefined) {
        // A default may name an earlier ARG, as BuildKit resolves it in declaration order.
        defaults.set(name, expand(value.replace(/^"(.*)"$/, '$1'), defaults))
      } else {
        supplied.add(name)
      }
    }
    if (instruction !== 'FROM') {
      stages.at(-1)?.lines.push(line)
      continue
    }
    const args = rest.filter((arg) => !arg.startsWith('--'))
    const named = args.length === 3 && args[1].toUpperCase() === 'AS'
    const base = expand(args[0], defaults)
    // Only a plain reference to an ARG the build supplies stays unresolved; any other
    // expression, such as `${BASE:-workspace}`, could name a stage the parser can't see.
    const argument = /^\$\{?(\w+)\}?$/.exec(base)
    if (base.includes('$') && !(argument && supplied.has(argument[1]))) {
      throw new Error('runner_digest_unsupported_from')
    }
    stages.push({
      name: named ? args[2].toLowerCase() : null,
      base,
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
    // A mount or heredoc reads files no COPY names, with a target or without.
    checkSupported(words[0]?.toUpperCase(), words.slice(1))
    if (words[0]?.toUpperCase() === 'ADD') {
      throw new Error('runner_digest_unsupported_copy')
    }
    if (words[0]?.toUpperCase() !== 'COPY') {
      continue
    }
    const { flags, args: paths } = leadingFlags(words.slice(1))
    if (flags.some((flag) => flag.startsWith('--from='))) {
      continue
    }
    // A variable, wildcard, quote or escape names sources the walk can't find by their text.
    if (
      paths.length < 2 ||
      paths[0].startsWith('[') ||
      paths.some((path) => /[$*?["'\\]/.test(path))
    ) {
      throw new Error('runner_digest_unsupported_copy')
    }
    sources.push(...paths.slice(0, -1).map(contextPath))
  }
  return sources
}

/**
 * A COPY source as a path from the context root, as BuildKit resolves it: `/LICENSE`,
 * `./LICENSE` and `././LICENSE` are all `LICENSE`, and `..` stops at the root.
 */
function contextPath(source) {
  return posix.normalize(`/${source}`).replace(/^\/+/, '').replace(/\/+$/, '') || '.'
}

/**
 * A `.dockerignore` file as BuildKit reads it: each pattern cleaned of `./` and of leading and
 * trailing `/`, `!` re-including, and the last pattern that matches a path or one of its parent
 * directories deciding whether the context sends it.
 */
function ignoreMatcher(text) {
  const patterns = []
  // As Moby reads it: a BOM dropped, and only a `#` in the first column starting a comment.
  for (const raw of text.replace(/^﻿/, '').split('\n')) {
    let line = raw.trim()
    if (!line || raw.startsWith('#')) {
      continue
    }
    const clean = (pattern) => posix.normalize(pattern).replace(/^\/+/, '').replace(/\/+$/, '')
    let include = line.startsWith('!')
    let cleaned = clean(include ? line.slice(1).trim() : line)
    // Moby's matcher reads a `!` again after its reader has dropped a leading `/`.
    if (!include && cleaned.startsWith('!')) {
      include = true
      cleaned = clean(cleaned.slice(1))
    }
    if (!cleaned || cleaned === '.') {
      continue
    }
    patterns.push({ include, test: compilePattern(cleaned), prefix: literalPrefix(cleaned) })
  }
  /**
   * Whether `path` is excluded, as Moby's `MatchesUsingParentResults` decides as BuildKit walks:
   * patterns in order, each one a parent matched carried over, a plain pattern checked only while
   * the path is sent and a re-including one only while it is excluded. `parent` is the result
   * for the directory holding `path`; without one, it is worked out from the context root.
   */
  const match = (path, parent = null) => {
    if (parent === null && path.includes('/')) {
      const parts = path.split('/')
      for (let index = 1; index < parts.length; index += 1) {
        parent = match(parts.slice(0, index).join('/'), parent)
      }
    }
    let ignored = false
    const matched = patterns.map(({ include, test }, index) => {
      let hit = parent?.matched[index] ?? false
      if (!hit) {
        if (include !== ignored) {
          return false
        }
        hit = test(path)
      }
      if (hit) {
        ignored = !include
      }
      return hit
    })
    return { ignored, matched }
  }
  return {
    match,
    ignored: (path) => match(path).ignored,
    /**
     * Whether something under an excluded directory could still be sent, so a walk goes in: only
     * a re-including pattern after the last one the directory matched can change what's under it.
     */
    mayReinclude(directory, result = match(directory)) {
      return patterns
        .slice(result.matched.lastIndexOf(true) + 1)
        .some(
          ({ include, prefix }) =>
            include && (prefix.startsWith(`${directory}/`) || `${directory}/`.startsWith(prefix)),
        )
    },
  }
}

/**
 * A pattern as Moby's `patternmatcher` compiles it: `**` spans directories, `*` and `?` stay
 * within one. Like Moby, a pattern with no wildcard is an exact match, one ending in its only
 * `**` a prefix match, and one starting with `**` and no other wildcard a suffix match.
 */
function compilePattern(pattern) {
  let source = '^'
  let type = 'exact'
  let inClass = false
  for (let index = 0, step = 0; index < pattern.length; index += 1, step += 1) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*') {
      index += 1
      if (pattern[index + 1] === '/') {
        index += 1
      }
      if (index + 1 >= pattern.length) {
        if (type === 'exact') {
          type = 'prefix'
        } else {
          source += '[^\\n]*'
          type = 'regexp'
        }
      } else {
        source += '([^\\n]*/)?'
        type = 'regexp'
      }
      if (step === 0) {
        type = 'suffix'
      }
    } else if (char === '*') {
      source += '[^/]*'
      type = 'regexp'
    } else if (char === '?') {
      source += '[^/]'
      type = 'regexp'
    } else if (char === '\\') {
      if (index + 1 < pattern.length) {
        index += 1
        // In a class, an escaped `-`, `]` or `^` stays literal rather than forming a range.
        const escaped = pattern[index]
        // Go's regexp reads `\\t`, `\\d` and the like as classes or controls; JavaScript differs.
        if (/[A-Za-z0-9]/.test(escaped)) {
          throw new Error('runner_digest_unsupported_pattern')
        }
        source += inClass && /[-\]^\\[]/.test(escaped) ? `\\${escaped}` : escapeRegex(escaped)
        type = 'regexp'
      } else {
        source += '\\\\'
      }
    } else if (char === '[' || char === ']') {
      source += char
      inClass = char === '['
      type = 'regexp'
    } else {
      // As Moby escapes: `^` stays, so `[^a]` is a negated class.
      source += /[.+(){}|$]/.test(char) ? `\\${char}` : char
    }
  }
  if (type === 'exact') {
    return (path) => path === pattern
  }
  if (type === 'prefix') {
    return (path) => path.startsWith(pattern.slice(0, -2))
  }
  if (type === 'suffix') {
    const suffix = pattern.slice(2)
    // `**/foo` also matches `foo`.
    return (path) => path.endsWith(suffix) || (suffix.startsWith('/') && path === suffix.slice(1))
  }
  // By code point, so `?` matches one character outside the Basic Multilingual Plane.
  const regex = new RegExp(`${source}$`, 'u')
  return (path) => regex.test(path)
}

/** A character escaped in a pattern, as a regular expression matching it literally. */
function escapeRegex(char) {
  return /[\\^$.*+?()[\]{}|/]/.test(char) ? `\\${char}` : char
}

/** The part of a pattern before its first wildcard. */
function literalPrefix(pattern) {
  // `^` is a regex anchor to Moby's compiler, so a prefix ends there too.
  const wildcard = pattern.search(/[*?[\\^]/)
  return wildcard === -1 ? pattern : pattern.slice(0, wildcard)
}

/**
 * The entries a build context sends under `paths`, as repository paths: files, links and
 * directories `ignore` doesn't exclude, whether Git tracks them, ignores them or has never seen
 * them. A link inside a copied directory is copied as a link. A source whose own path goes
 * through a link is refused: BuildKit resolves such a link inside the context, which this walk
 * doesn't reproduce.
 */
async function contextFiles(repository, context, paths, ignore) {
  const files = []
  /** Lists an entry and what it holds; resolves whether anything at or under it is sent. */
  const visit = async (path, parent) => {
    const absolute = join(repository, context, path)
    let entry
    try {
      entry = await lstat(absolute)
    } catch (error) {
      if (error.code === 'ENOENT') {
        return false
      }
      throw error
    }
    const result = path === '.' ? null : ignore.match(path, parent)
    const excluded = result?.ignored === true
    if (!entry.isDirectory()) {
      if (!excluded) {
        files.push(posix.join(context, path))
      }
      return !excluded
    }
    if (excluded && !ignore.mayReinclude(path, result)) {
      return false
    }
    const at = files.length
    let sent = false
    for (const name of await readdir(absolute)) {
      sent = (await visit(path === '.' ? name : `${path}/${name}`, result)) || sent
    }
    // A directory is copied even when empty, and an excluded one is recreated, with its mode,
    // for what it holds.
    if (path !== '.' && (!excluded || sent)) {
      files.splice(at, 0, posix.join(context, path))
    }
    return !excluded || sent
  }
  for (const path of paths) {
    const found = await sourceState(join(repository, context), path)
    if (found === 'link') {
      throw new Error('runner_digest_unsupported_copy')
    }
    if (found === 'present') {
      await visit(path, null)
    }
  }
  return files
}

/**
 * Whether `path` under `root` is `present`, `missing` or goes through a `link`. Each part
 * must be listed in its directory under exactly that spelling: on a case-insensitive volume,
 * `LICENSE` would otherwise find `license`, which BuildKit's walk sends under its own name.
 */
async function sourceState(root, path) {
  let current = root
  for (const part of path === '.' ? [] : path.split('/')) {
    let names
    try {
      names = await readdir(current)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        return 'missing'
      }
      throw error
    }
    if (!names.includes(part)) {
      return 'missing'
    }
    current = join(current, part)
    if ((await lstat(current)).isSymbolicLink()) {
      return 'link'
    }
  }
  return 'present'
}

/**
 * Each build context the runner's chain sends: its Dockerfile, the ignore files BuildKit looks
 * for in order (`<Dockerfile>.dockerignore`, then the context's `.dockerignore`; the first that
 * exists applies), and the paths its stages copy.
 */
async function inputGroups(repository, { read = readFile } = {}) {
  const groups = []
  for (const { file, target } of RUNNER_DOCKERFILES) {
    const text = await requiredControl(repository, file, read)
    groups.push({
      context: '',
      dockerfile: file,
      ignoreFiles: [`${file}.dockerignore`, '.dockerignore'],
      paths: copySources(text, target),
    })
  }
  // The guest image is built with its own directory as the context.
  const guestDockerfile = `${GUEST_CONTEXT}/Dockerfile`
  groups.push({
    context: GUEST_CONTEXT,
    dockerfile: guestDockerfile,
    ignoreFiles: [`${GUEST_CONTEXT}/Dockerfile.dockerignore`, `${GUEST_CONTEXT}/.dockerignore`],
    paths: copySources(await requiredControl(repository, guestDockerfile, read)),
  })
  return groups
}

/** Every path the digest covers, from the Dockerfiles themselves. */
async function digestInputs(repository, { read = readFile } = {}) {
  const inputs = new Set()
  for (const { context, dockerfile, ignoreFiles, paths } of await inputGroups(repository, {
    read,
  })) {
    ;[dockerfile, ...ignoreFiles].forEach((file) => inputs.add(file))
    paths.forEach((path) => inputs.add(posix.join(context, path)))
  }
  return [...inputs].sort()
}

/**
 * A Dockerfile's or ignore file's text, or null when it doesn't exist. A link or anything but a
 * regular file is refused before it is read.
 */
async function controlText(repository, file, read) {
  // BuildKit looks it up by its exact name, and reads it from an input of its own, where a link
  // may resolve elsewhere.
  const state = await sourceState(repository, file)
  if (state === 'missing') {
    return null
  }
  if (state === 'link') {
    throw new Error('runner_digest_unsupported_link')
  }
  // Reading a FIFO or device could block.
  if (!(await lstat(join(repository, file))).isFile()) {
    throw new Error('runner_digest_unsupported_input')
  }
  return read(join(repository, file), 'utf8')
}

/** A Dockerfile's text, checked as `controlText` checks it; a missing one is an error. */
async function requiredControl(repository, file, read) {
  const text = await controlText(repository, file, read)
  if (text === null) {
    throw new Error('runner_digest_missing_dockerfile')
  }
  return text
}

async function effectiveIgnore(repository, ignoreFiles, read) {
  for (const file of ignoreFiles) {
    const text = await controlText(repository, file, read)
    if (text !== null) {
      return ignoreMatcher(text)
    }
  }
  return ignoreMatcher('')
}

/**
 * One entry's line in the digest, as COPY would reproduce it: a directory by its path and mode, a
 * link by its target, a file by its mode and content, any other entry by its kind and mode. A
 * Dockerfile or ignore file (`control`) that is a link is refused: BuildKit reads it from its own
 * input, not the checkout, so the link could resolve elsewhere. Files hard-linked together name
 * the first of them in `links`'s order, as COPY keeps them linked. Null when it doesn't exist.
 */
async function entryLine(repository, { path, control }, read, links) {
  const absolute = join(repository, path)
  // A Dockerfile or ignore file counts only under its exact name, as BuildKit finds it.
  const state = control ? await sourceState(repository, path) : 'present'
  if (state === 'link') {
    throw new Error('runner_digest_unsupported_link')
  }
  if (state === 'missing') {
    return null
  }
  let entry
  try {
    entry = await lstat(absolute)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  if (control && entry.isSymbolicLink()) {
    throw new Error('runner_digest_unsupported_link')
  }
  // COPY keeps the permission bits of what it copies.
  const mode = (entry.mode & 0o7777).toString(8)
  if (entry.isDirectory()) {
    return `d ${path}\0${mode}\n`
  }
  if (entry.isSymbolicLink()) {
    return `l ${path}\0${await readlink(absolute)}\n`
  }
  if (!entry.isFile()) {
    // A FIFO, socket or device is sent as an entry of its kind; reading it could block.
    const kind = ['FIFO', 'Socket', 'CharacterDevice', 'BlockDevice'].find((name) =>
      entry[`is${name}`](),
    )
    return `o ${path}\0${mode}\0${kind}\n`
  }
  const content = await read(absolute)
  const hash = createHash('sha256').update(content).digest('hex')
  if (entry.nlink > 1) {
    const inode = `${entry.dev}:${entry.ino}`
    if (!links.has(inode)) {
      links.set(inode, path)
    }
    return `f ${path}\0${mode}\0${hash}\0${links.get(inode)}\n`
  }
  return `f ${path}\0${mode}\0${hash}\n`
}

/**
 * The digest of the runner's sources as they are in the checkout now: every entry its build
 * contexts send, chosen by Docker's ignore files rather than Git's, uncommitted edits included.
 * Each Dockerfile and every ignore file BuildKit would look for are inputs too, so one appearing
 * or going changes it.
 */
async function sourceDigest(repository, { read = readFile } = {}) {
  const entries = new Map()
  const add = (path, control) =>
    entries.set(path, { path, control: control || entries.get(path)?.control === true })
  for (const group of await inputGroups(repository, { read })) {
    const ignore = await effectiveIgnore(repository, group.ignoreFiles, read)
    ;[group.dockerfile, ...group.ignoreFiles].forEach((path) => add(path, true))
    for (const path of await contextFiles(repository, group.context, group.paths, ignore)) {
      add(path, false)
    }
  }
  const digest = createHash('sha256')
  const links = new Map()
  for (const key of [...entries.keys()].sort()) {
    const line = await entryLine(repository, entries.get(key), read, links)
    if (line !== null) {
      digest.update(line)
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
