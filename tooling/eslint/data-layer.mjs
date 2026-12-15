// ESLint layer rules for the intake server's services and repositories. Editor feedback only: the
// table-ownership policy test is the gate. See intake-server/CODE_GUIDELINES.md.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import tseslint from 'typescript-eslint'

const MAP_FILE = 'intake-server/table-ownership.json'
const SOURCE = 'intake-server/src'
const SHARED_MODULE = 'db'
const DATABASE_FILE = 'db/database.ts'
const RULE = '@typescript-eslint/no-restricted-imports'

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Path segments that never climb out of the directory, so `../../capture/` is not read as `../`.
const DESCEND = '(?:(?!\\.\\.?/)[^/]+/)*'

function directories(root) {
  const found = ['']
  const visit = (dir) => {
    for (const entry of readdirSync(join(root, SOURCE, dir), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const child = dir ? `${dir}/${entry.name}` : entry.name
      found.push(child)
      visit(child)
    }
  }
  if (existsSync(join(root, SOURCE))) visit('')
  return found
}

/** Files that re-export db/database.ts's `transaction`, with the name each gives it. */
function transactionAliases(root, dirs) {
  const aliases = []
  const reexport = /export\s*\{([^}]*)\}\s*from\s*['"]([^'"]*db\/database\.ts)['"]/g
  for (const dir of dirs) {
    for (const entry of readdirSync(join(root, SOURCE, dir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
      const file = dir ? `${dir}/${entry.name}` : entry.name
      for (const match of readFileSync(join(root, SOURCE, file), 'utf8').matchAll(reexport)) {
        for (const part of match[1].split(',')) {
          const named = /^\s*transaction(?:\s+as\s+(\w+))?\s*$/.exec(part)
          if (named) aliases.push({ file, name: named[1] ?? 'transaction' })
        }
      }
    }
  }
  return aliases
}

/** The ways a file in `from` can name `target` (both relative to src): `#/` or a relative path. */
function specifiers(from, target) {
  const relative = posix.relative(from || '.', target)
  const local = relative.startsWith('..') ? relative : `./${relative}`
  return `(?:#/${escape(target)}|${escape(local)})`
}

function layerPatterns({
  dir,
  repository,
  module,
  migrated,
  subAreas,
  allowed,
  aliases,
  constants = new Set(),
}) {
  const patterns = []
  if (repository) {
    for (const alias of aliases) {
      patterns.push({
        regex: `^${specifiers(dir, alias.file)}$`,
        importNames: [alias.name],
        allowTypeImports: true,
        message: `${alias.name} is db/database.ts's transaction; services own transactions.`,
      })
    }
    patterns.push(
      {
        regex: `^${specifiers(dir, DATABASE_FILE)}$`,
        importNames: ['transaction'],
        allowTypeImports: true,
        message:
          'A repository runs on the connection its caller passes; services own transactions.',
      },
      {
        regex: `^${specifiers(dir, 'db/authority.ts')}$`,
        allowTypeImports: true,
        message: 'A repository may use only the types of db/authority.ts; services call it.',
      },
      {
        regex: '\\.service\\.ts$',
        allowTypeImports: false,
        message:
          'A repository does not import services, even for types; share them from a plain module.',
      },
      {
        regex: '(?:^|/)routes\\.ts$',
        allowTypeImports: false,
        message: 'A repository does not import routes.',
      },
    )
  }
  for (const owner of migrated) {
    if (owner === module || owner === '(root)') continue
    // Another module's tables are used only where a joined or fragments entry names them.
    patterns.push({
      regex: `^${specifiers(dir, `${owner}/schema.ts`)}$`,
      ...(constants.size > 0 ? { allowImportNames: [...constants].sort() } : {}),
      allowTypeImports: true,
      message: `Only a joined or fragments entry lets a file use ${owner}'s table values.`,
    })
    if (owner === SHARED_MODULE) continue
    const nested = [...subAreas].filter((area) => area.startsWith(`${owner}/`))
    const skip = [
      ...nested.map((area) => `${escape(area.slice(owner.length + 1))}/`),
      ...[...allowed.keys()]
        .filter((file) => file.startsWith(`${owner}/`))
        .map((file) => `${escape(file.slice(owner.length + 1))}$`),
    ]
    const lookahead = skip.length > 0 ? `(?!${skip.join('|')})` : ''
    patterns.push({
      regex: `^${specifiers(dir, owner)}/${lookahead}${DESCEND}[^/]+\\.repository\\.ts$`,
      allowTypeImports: true,
      message: `Call ${owner}'s services; its repositories are its own.`,
    })
    // A listed fragment consumer imports only the producers its edges name.
    // TODO(#816): a bare `import '<producer file>'` passes; the policy test still refuses it.
    for (const [file, names] of allowed) {
      const inSubArea = nested.some((area) => file.startsWith(`${area}/`))
      if (!file.startsWith(`${owner}/`) || inSubArea) continue
      patterns.push({
        regex: `^${specifiers(dir, file)}$`,
        allowImportNames: [...names].sort(),
        allowTypeImports: true,
        message: `Only the fragments its fragments edges name come from ${file}.`,
      })
    }
  }
  if (migrated.has(module) && !repository) {
    patterns.push({
      regex: `^${specifiers(dir, `${module === '(root)' ? '' : `${module}/`}schema.ts`)}$`,
      allowTypeImports: true,
      message: `Only ${module}'s *.repository.ts files use its table values.`,
    })
  }
  return patterns
}

function block(files, ignores, patterns) {
  return {
    files,
    ignores,
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    // A file the directory rule covers, whose allowances leave nothing to refuse, turns it off.
    rules: { [RULE]: patterns.length > 0 ? ['error', { patterns }] : 'off' },
  }
}

/** One rule entry per directory and kind of file, since flat config replaces a rule's options. */
export default function dataLayerConfig(root) {
  const map = JSON.parse(readFileSync(join(root, MAP_FILE), 'utf8'))
  const dirs = directories(root)
  const subAreas = new Set(
    dirs.filter((dir) => dir.includes('/') && existsSync(join(root, SOURCE, dir, 'schema.ts'))),
  )
  const moduleOf = (dir) => {
    if (!dir) return '(root)'
    const parts = dir.split('/')
    let module = parts[0]
    for (let depth = 2; depth <= parts.length; depth += 1) {
      const candidate = parts.slice(0, depth).join('/')
      if (subAreas.has(candidate)) module = candidate
    }
    return module
  }
  // Every module's statements are in its repositories, so the rules cover every module.
  const migrated = new Set(['', ...dirs].map(moduleOf))
  const aliases = transactionAliases(root, dirs)
  const glob = (dir, name) => `${SOURCE}/${dir ? `${dir}/` : ''}${name}`

  const configs = []
  for (const dir of dirs) {
    const module = moduleOf(dir)
    for (const repository of [true, false]) {
      const patterns = layerPatterns({
        dir,
        repository,
        module,
        migrated,
        subAreas,
        allowed: new Map(),
        aliases,
      })
      if (patterns.length === 0) continue
      const ignores = repository
        ? ['**/*.test.ts']
        : [
            '**/*.repository.ts',
            '**/*.test.ts',
            ...(dir === 'db' ? [glob(dir, 'database.ts')] : []),
          ]
      configs.push(block([glob(dir, repository ? '*.repository.ts' : '*.ts')], ignores, patterns))
    }
  }

  // A listed fragment consumer may import its producer's repository file.
  const allowedByFile = new Map()
  for (const entry of map.fragments ?? []) {
    const producer = entry.producer.file.replace(/^src\//, '')
    const producerDir = posix.dirname(producer) === '.' ? '' : posix.dirname(producer)
    if (!/[^/]\.repository\.ts$/.test(producer) || !migrated.has(moduleOf(producerDir))) continue
    for (const consumer of entry.consumers ?? []) {
      if (!allowedByFile.has(consumer.file)) allowedByFile.set(consumer.file, new Map())
      const byProducer = allowedByFile.get(consumer.file)
      if (!byProducer.has(producer)) byProducer.set(producer, new Set())
      byProducer.get(producer).add(entry.producer.name)
    }
  }
  // A joined statement, or a fragment producer, may use the foreign table constants its entry names.
  const constantsByFile = new Map()
  for (const entry of [
    ...(map.joined ?? []),
    ...(map.fragments ?? []).map((fragment) => ({
      file: fragment.producer.file,
      constants: fragment.constants,
    })),
  ]) {
    if (!entry.constants?.length) continue
    if (!constantsByFile.has(entry.file)) constantsByFile.set(entry.file, new Set())
    entry.constants.forEach((name) => constantsByFile.get(entry.file).add(name))
  }
  for (const file of new Set([...allowedByFile.keys(), ...constantsByFile.keys()])) {
    const allowed = allowedByFile.get(file) ?? new Map()
    const relative = file.replace(/^src\//, '')
    const dir = posix.dirname(relative) === '.' ? '' : posix.dirname(relative)
    const repository = /[^/]\.repository\.ts$/.test(relative)
    const patterns = layerPatterns({
      dir,
      repository,
      module: moduleOf(dir),
      migrated,
      subAreas,
      allowed,
      aliases,
      constants: constantsByFile.get(file),
    })
    configs.push(block([`${SOURCE}/${relative}`], [], patterns))
  }
  return configs
}
