'use strict'
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { join } = require('node:path')
const { parseArgs, isDeepStrictEqual } = require('node:util')
const { snapshot, parse, render } = require('./planning.cjs')
const { api, repo, workflow, allocate, slugCheck } = require('./allocation.cjs')
const { changePaths } = require('./model.cjs')
const sequence = require('./sequence.json')
function optionsFor(values) {
  return ['schema', 'description', 'goal', 'store'].flatMap((key) =>
    key in values ? ['--' + key, values[key]] : [],
  )
}
function native(cwd, args) {
  return execFileSync('openspec', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}
function mainOwners(get, config) {
  const tree = get('git/trees/main?recursive=1')
  // Refuse a checkout whose cutover has not reached main, or whose sequence drifted.
  const policy = Buffer.from(JSON.stringify(config, null, 2) + '\n')
  const digest = createHash('sha1')
    .update('blob ' + policy.length + '\0')
    .update(policy)
    .digest('hex')
  if (
    tree.truncated ||
    tree.tree.find((entry) => entry.path === 'tooling/openspec/sequence.json')?.sha !== digest ||
    tree.tree.find((entry) => entry.path === workflow)?.sha !== config.definition
  ) {
    throw Error('Unverified main tree')
  }
  return tree.tree
    .filter(
      (entry) =>
        entry.type === 'tree' &&
        /^openspec\/changes\/(archive\/\d{4}-\d\d-\d\d-)?[^/]+$/.test(entry.path),
    )
    .map((entry) => entry.path.replace(/^openspec\/changes\/(archive\/\d{4}-\d\d-\d\d-)?/, ''))
}
function conflicts(name, slug, id) {
  return (
    name.replace(/^bi-\d+-/, '') === slug || Boolean(id && name.startsWith(id.toLowerCase() + '-'))
  )
}
function stage(root, values) {
  const folder = fs.mkdtempSync(join(root, 'openspec', '.new-'))
  try {
    const project = join(folder, 'openspec')
    fs.mkdirSync(join(project, 'changes'), { recursive: true })
    for (const file of ['config.yaml', 'config.yml', 'schemas']) {
      const source = join(root, 'openspec', file)
      if (fs.existsSync(source)) {
        fs.cpSync(source, join(project, file), { recursive: true })
      }
    }
    native(folder, ['new', 'change', 'validate-options', ...optionsFor(values)])
    return folder
  } catch (error) {
    fs.rmSync(folder, { recursive: true })
    throw error
  }
}
async function create(root, slug, values, config = sequence, services = {}) {
  slugCheck(slug)
  const resume =
    values.request !== undefined || values['run-id'] !== undefined
      ? { request: values.request, runId: values['run-id'] }
      : undefined
  if (values['no-bi']) {
    if (resume) {
      throw Error('Cannot resume without BI')
    }
    return native(root, ['new', 'change', slug, ...optionsFor(values)])
  }
  if (values.store !== undefined || !config) {
    throw Error('Allocation disabled for this store or before cutover')
  }
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: root,
    encoding: 'utf8',
  })
    .trim()
    .replace(/\.git$/, '')
  const home = JSON.parse(native(root, ['list', '--json'])).root
  if (
    !['git@github.com:' + repo, 'https://github.com/' + repo].includes(origin) ||
    home?.source !== 'nearest' ||
    home.path !== fs.realpathSync(root)
  ) {
    throw Error('Foreign project')
  }
  const get = services.get ?? api
  const lock = join(root, 'openspec', '.claim-' + slug)
  fs.mkdirSync(lock)
  let folder
  try {
    const local = changePaths(root).filter((row) => conflicts(row.name, slug))
    if (local.length) {
      const row = local[0]
      if (resume && local.length === 1 && !row.historical) {
        const data = parse(snapshot(join(root, row.path, '.openspec.yaml')))
        if (
          isDeepStrictEqual(data.allocation, resume) &&
          row.name === data.id.toLowerCase() + '-' + slug
        ) {
          return row.name
        }
      }
      throw Error('Existing local owner')
    }
    if (mainOwners(get, config).some((name) => conflicts(name, slug))) {
      throw Error('Existing main owner')
    }
    folder = stage(root, values)
    const planning = await allocate(slug, config, resume, services)
    const name = planning.id.toLowerCase() + '-' + slug
    native(folder, ['new', 'change', name, ...optionsFor(values)])
    const path = join(folder, 'openspec/changes', name)
    const file = join(path, '.openspec.yaml')
    const source = snapshot(file)
    if (Object.keys(parse(source)).length) {
      throw Error('Unexpected scaffold')
    }
    fs.writeFileSync(file, render(source, planning))
    const names = [...mainOwners(get, config), ...changePaths(root).map((row) => row.name)]
    if (names.some((owner) => conflicts(owner, slug, planning.id))) {
      throw Error('Claim conflict')
    }
    const destination = join(root, 'openspec/changes', name)
    execFileSync('python3', ['-I', join(__dirname, 'publish.py'), path, destination])
    return name
  } finally {
    if (folder) {
      fs.rmSync(folder, { recursive: true })
    }
    fs.rmdirSync(lock)
  }
}
if (require.main === module) {
  const string = { type: 'string' }
  const { values, positionals } = parseArgs({
    options: {
      schema: string,
      description: string,
      goal: string,
      store: string,
      request: string,
      'run-id': string,
      'no-bi': { type: 'boolean' },
    },
    allowPositionals: true,
  })
  if (positionals.length !== 1) {
    throw Error('Specify one slug')
  }
  create(process.cwd(), positionals[0], values).then(console.log)
}
module.exports = { create }
