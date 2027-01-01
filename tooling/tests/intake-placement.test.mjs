import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { PACKAGES, checkPackages, scriptRunnerArguments } from '../test-placement/check.cjs'
import { intakePolicy } from '../test-placement/intake-guard.mjs'
import nodeProjects from '../test-placement/node-projects.cjs'

// The real intake server's kinds and tiers, on a fixture directory.
const INTAKE = PACKAGES.find((pkg) => pkg.name === 'intake-server')

const { vitestProjects } = nodeProjects

const intake = resolve(import.meta.dirname, '../../intake-server')
const scripts = JSON.parse(readFileSync(join(intake, 'package.json'))).scripts
const guard = resolve(intake, '../tooling/test-placement/guard.mjs')
const spawn = "cp.execFileSync(process.execPath,['-e',''])"
const directive = '// test-placement-allow: process starts an owned child'
const unit = 'src/a/x.test.ts'
const functional = 'tests/a/x.functional.test.ts'
const integration = 'src/a/x.integration.test.ts'

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'intake-placement-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  return root
}

function run(t, file, body, { contracts, header = '', extra = '', script } = {}) {
  const source = `${header}
 import {test,before} from 'node:test'
 import fs from 'node:fs'
 import os from 'node:os'
 import net from 'node:net'
 import cp from 'node:child_process'
 import {once} from 'node:events'
 import {DatabaseSync} from 'node:sqlite'
 import {Worker} from 'node:worker_threads'
 const scratch=os.tmpdir()+'/file'
 ${extra}
 test('probe',async t=>{${body}})
 `
  const root = tree(t, {
    [(contracts ? 'contracts/' : 'intake-server/') + file]: source,
    'intake-server/package.json': JSON.stringify({
      name: '@invimport/intake-server',
      type: 'module',
    }),
    'intake-server/tests/support/global-setup.ts': `import cp from 'node:child_process'; export function globalSetup(){${spawn}; console.log('setup ran')}`,
    'scratch/marker': '',
  })
  const cwd = join(root, contracts ? 'contracts' : 'intake-server')
  const env = { ...process.env, TMPDIR: join(root, 'scratch') }
  delete env.NODE_TEST_CONTEXT
  const args = script
    ? scriptRunnerArguments(scripts[script], intake, [file]).map((arg) =>
        arg === '--test-timeout=120000' ? '--test-timeout=150' : arg,
      )
    : ['--test', '--import', guard, file]
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 10000 })
  assert.ifError(result.error)
  const output = result.stdout + result.stderr
  return { output, status: result.status, root, cwd }
}

/** Makes `scratch` the temporary folder of this process until the test ends. */
function useScratch(t, scratch) {
  const before = process.env.TMPDIR
  t.after(() => {
    if (before === undefined) {
      delete process.env.TMPDIR
    } else {
      process.env.TMPDIR = before
    }
  })
  process.env.TMPDIR = scratch
}

function passes(result) {
  assert.equal(result.status, 0, result.output)
  assert.match(result.output, /probe/)
}

function refuses(result, reason) {
  assert.notEqual(result.status, 0, result.output)
  assert.match(result.output, new RegExp('test_placement_guard: ' + reason))
}

const listen = `const s=net.createServer(c=>c.end()); t.after(()=>s.close());`
const connect = `const c=net.connect(target);await once(c,'connect');c.destroy()`
for (const host of ['127.0.0.1', '::1', 'localhost', 'socket']) {
  test('unit connects to its own ' + host, (t) => {
    const socket = host === 'socket'
    passes(
      run(
        t,
        unit,
        `${listen}s.listen(${socket ? 'scratch' : "0,'" + host + "'"}); await once(s,'listening'); const target=${socket ? 'scratch' : "{port:s.address().port,host:'" + host + "'}"};${connect}`,
      ),
    )
  })
}
const outside = "fs.writeFileSync('outside','x')"
const foreign = "const c=net.connect(1,'127.0.0.1');c.on('error',()=>{});c.destroy()"
for (const [name, body, reason] of [
  ['package write', outside, 'fs-write'],
  ['package SQLite', "new DatabaseSync('db').close()", 'fs-write'],
  ['another port', foreign, 'network'],
  ['another socket', "net.connect(scratch).on('error',()=>{})", 'network'],
  ['external host', "net.connect(1,'192.0.2.1').destroy()", 'network'],
  ['outside socket', listen + "s.listen('outside'); await once(s,'listening')", 'network'],
  [
    'dns',
    "await import('node:dns/promises').then(d=>d.lookup('invalid.invalid')).catch(()=>{})",
    'network',
  ],
  ['spawn', spawn, 'process'],
]) {
  test('unit refuses ' + name, (t) => refuses(run(t, unit, body), reason))
}
test('unit writes temporary files and SQLite through real and logical paths', (t) => {
  passes(
    run(
      t,
      unit,
      "fs.writeFileSync(scratch,'ok');new DatabaseSync(fs.realpathSync(os.tmpdir())+'/db').close()",
    ),
  )
})
test('unit may write a scratch file that another call creates while the guard looks for it', (t) => {
  // Runs `appears` once, straight after the guard's first look at `scratch` found nothing.
  const during = (appears) => `
    const real=fs.realpathSync.native
    const looked=real(os.tmpdir())+'/file'
    let appeared=false
    fs.realpathSync.native=(path,...rest)=>{
      try{return real(path,...rest)}catch(error){
        if(String(path)===looked&&!appeared){appeared=true;${appears}}
        throw error
      }
    }
    t.after(()=>{fs.realpathSync.native=real})
    await fs.promises.writeFile(scratch,'mine')
    if(!appeared)throw Error('nothing appeared')`
  passes(run(t, unit, during("fs.writeFileSync(scratch,'other')")))
  refuses(run(t, unit, during("fs.symlinkSync(process.cwd()+'/absent',scratch)")), 'fs-write')
})

test('unit cannot write through a dangling symlink', (t) => {
  for (const target of ["process.cwd()+'/absent'", "os.tmpdir()+'/absent'"]) {
    const write = `fs.symlinkSync(${target},scratch);fs.writeFileSync(scratch,'x')`
    refuses(run(t, unit, write), 'fs-write')
  }
})

test('unit may remove a scratch symlink but cannot write through it into the package', (t) => {
  const link = 'fs.symlinkSync(process.cwd(),scratch)'
  passes(run(t, unit, link + ';fs.unlinkSync(scratch)'))
  refuses(run(t, unit, link + ";fs.writeFileSync(scratch+'/outside','x')"), 'fs-write')
})

// Each goes up through `scratch`, which reads as the scratch folder but is the folder above its target.
for (const [call, write] of [
  ['writeFileSync', "fs.writeFileSync(scratch+'/../x','x')"],
  ['writeFileSync with a Buffer', "fs.writeFileSync(Buffer.from(scratch+'/../x'),'x')"],
  ['a relative path', "process.chdir(os.tmpdir());fs.writeFileSync('file/../x','x')"],
  ['a missing folder', "fs.mkdirSync(scratch+'/../absent/../x',{recursive:true})"],
  ['mkdirSync', "fs.mkdirSync(scratch+'/../x/y',{recursive:true})"],
  ['renameSync', "fs.renameSync(os.tmpdir()+'/marker',scratch+'/../x')"],
  ['cpSync', "fs.cpSync(os.tmpdir()+'/marker',scratch+'/../x')"],
  ['symlinkSync', "fs.symlinkSync('x',scratch+'/../x')"],
  ['unlinkSync', "fs.unlinkSync(scratch+'/../x')"],
  ['rmSync', "fs.rmSync(scratch+'/../a',{recursive:true})"],
  ['rmSync of the folder above', "fs.rmSync(scratch+'/..',{recursive:true})"],
  ['SQLite', "new DatabaseSync(scratch+'/../x').close()"],
]) {
  test('unit cannot go up through a link out of the scratch folder: ' + call, (t) => {
    refuses(run(t, unit, `fs.symlinkSync(process.cwd()+'/src/a',scratch);${write}`), 'fs-write')
  })
}
test('unit cannot follow a link whose own target goes up through a link', (t) => {
  // `inner/../a/x.test.ts` exists in the package, and in both folders it could mean in the other.
  const body = (inner) => `
    for(const folder of ['/a','/up/deep','/up/a'])fs.mkdirSync(os.tmpdir()+folder,{recursive:true})
    for(const file of ['/a','/up/a'])fs.writeFileSync(os.tmpdir()+file+'/x.test.ts','')
    fs.symlinkSync(${inner},os.tmpdir()+'/inner')
    fs.symlinkSync('inner/../a/x.test.ts',scratch)
    fs.writeFileSync(scratch,'x')`
  refuses(run(t, unit, body("process.cwd()+'/src/a'")), 'fs-write')
  passes(run(t, unit, body("os.tmpdir()+'/up/deep'")))
})

test('unit cannot listen on a socket up through a link out of the scratch folder', (t) => {
  const link = "fs.symlinkSync(process.cwd()+'/src/a',scratch)"
  const body = `${listen}${link};s.listen(scratch+'/../s');await once(s,'listening')`
  refuses(run(t, unit, body), 'network')
})

// `inner` and `outer` lead two folders down, in the scratch folder and beside it.
for (const [made, allowed] of [
  ['new/../x', true],
  ['a/b/../../x', true],
  ['inner/../x', true],
  ['inner/new/../x', true],
  ['inner/new/../../x', true],
  ['new/../inner/x', true],
  ['../scratch/x', true],
  ['new/../../x', false],
  ['../new/../scratch/x', false],
  ['outer/../x', false],
  ['outer/new/../x', false],
  ['new/../outer/x', false],
  ['outer/new/../../../scratch/x', false],
]) {
  test(`unit may make a folder by ${made} only if all it makes is in scratch`, (t) => {
    const root = realpathSync(tree(t, { 'scratch/in/deep/f': '', 'out/deep/f': '' }))
    const scratch = join(root, 'scratch')
    symlinkSync(join(scratch, 'in/deep'), join(scratch, 'inner'))
    symlinkSync(join(root, 'out/deep'), join(scratch, 'outer'))
    const before = new Set(readdirSync(root, { recursive: true }))
    useScratch(t, scratch)
    const args = [scratch + '/' + made, { recursive: true }]
    const permitted = intakePolicy('/intake-server/' + unit).permits('fs-write', 'fs.mkdir', args)
    mkdirSync(...args)
    const inside = readdirSync(root, { recursive: true })
      .filter((entry) => !before.has(entry))
      .every((entry) => realpathSync(join(root, entry)).startsWith(scratch + sep))

    assert.equal(inside, allowed)
    assert.equal(permitted, allowed)
  })
}

test('unit may rename or remove a scratch link wherever it leads, whatever its folder holds, by path, URL or Buffer', (t) => {
  const body = `
    const { pathToFileURL } = await import('node:url')
    fs.symlinkSync(process.cwd(),os.tmpdir()+'/.entry')
    for (const as of [String, pathToFileURL, Buffer.from]) {
      fs.symlinkSync(process.cwd(),scratch)
      fs.renameSync(as(scratch),as(scratch+'2'))
      fs.unlinkSync(as(scratch+'2'))
    }`
  passes(run(t, unit, body))
  refuses(run(t, unit, 'fs.unlinkSync(new URL(import.meta.url))'), 'fs-write')
  refuses(run(t, unit, 'fs.renameSync(new URL(import.meta.url),scratch)'), 'fs-write')
  refuses(run(t, unit, "fs.renameSync(os.tmpdir()+'/marker','outside')"), 'fs-write')
})

// macOS refuses such a name itself.
test('unit paths are followed by their bytes', { skip: process.platform === 'darwin' }, (t) => {
  const write = (link) => `
    const name=Buffer.concat([Buffer.from(scratch),Buffer.from([255])])
    ${link}
    fs.writeFileSync(name,'x')`
  passes(run(t, unit, write('')))
  refuses(run(t, unit, write("fs.symlinkSync(process.cwd()+'/package.json',name)")), 'fs-write')
})

test('unit cannot copy over a link outside the scratch folder, or through one that leads out', (t) => {
  const root = realpathSync(tree(t, { 'scratch/real': '', 'scratch/victim': '', 'out/deep/f': '' }))
  const scratch = join(root, 'scratch')
  symlinkSync(join(scratch, 'real'), join(root, 'out/victim'))
  symlinkSync(join(root, 'out/deep'), join(scratch, 'link'))
  useScratch(t, scratch)
  const copies = (to) =>
    intakePolicy('/intake-server/' + unit).permits('fs-write', 'fs.cpSync', ['from', to])

  assert.equal(copies(join(root, 'out/victim')), false)
  assert.equal(copies(scratch + '/link/../victim'), false)
  assert.equal(copies(join(scratch, 'link')), false)
  assert.equal(copies(join(scratch, 'victim')), true)
  assert.equal(copies(pathToFileURL(join(scratch, 'new'))), true)
})

test('unit may go up through a folder, or a link that stays in the scratch folder', (t) => {
  passes(
    run(
      t,
      unit,
      `
    const up=os.tmpdir()+'/up'
    fs.mkdirSync(up+'/deep/below',{recursive:true})
    fs.writeFileSync(up+'/deep/../plain','x')
    fs.symlinkSync(up+'/deep',scratch)
    fs.writeFileSync(scratch+'/../linked','x')
    fs.writeFileSync(scratch+'/../../top','x')
    fs.rmSync(scratch+'/../deep/below',{recursive:true})
    if(fs.existsSync(up+'/deep/below'))throw Error('not removed')
    const made=[...fs.readdirSync(up),...fs.readdirSync(os.tmpdir())].sort().join()
    if(made!=='deep,file,linked,marker,plain,top,up')throw Error(made)
  `,
    ),
  )
})

test('unit cannot remove what a scratch link leads to by ending its path with a slash', (t) => {
  const link = "fs.symlinkSync(process.cwd()+'/src',scratch)"
  for (const end of ['/', '/.']) {
    refuses(run(t, unit, `${link};fs.rmSync(scratch+'${end}',{recursive:true})`), 'fs-write')
  }
  passes(run(t, unit, "fs.mkdirSync(scratch);fs.rmSync(scratch+'/',{recursive:true})"))
  // Nor the scratch folder itself, which other tests share.
  refuses(run(t, unit, "fs.rmSync(os.tmpdir()+'/',{recursive:true})"), 'fs-write')
})

test('unit cannot copy files that Node puts outside the scratch folder', (t) => {
  // With a filter, Node shortens `link/../..` itself when it names each file. It writes over one
  // that exists without a call the guard watches.
  const copy = (to) => `
    const [from,deep]=[os.tmpdir()+'/from',os.tmpdir()+'/up/deep']
    for(const folder of [from,deep,os.tmpdir()+'/intake-server'])fs.mkdirSync(folder,{recursive:true})
    fs.writeFileSync(from+'/package.json','{}')
    fs.symlinkSync(deep,scratch)
    fs.cpSync(from,${to}+'/intake-server',{recursive:true,filter:()=>true})`
  refuses(run(t, unit, copy("scratch+'/../..'")), 'fs-write')
  passes(run(t, unit, copy("os.tmpdir()+'/up/..'")))
})

test('unit descriptors and handles retain the scratch file identity', (t) => {
  passes(
    run(
      t,
      unit,
      `
    const fd=fs.openSync(scratch,'w')
    try {fs.writeSync(fd,'ok')} finally {fs.closeSync(fd)}
    const handle=await fs.promises.open(scratch,'a')
    try {await handle.writeFile('ok')} finally {await handle.close()}
  `,
    ),
  )
})

test('unit UDP sends require an owned destination', (t) => {
  const udp =
    "const d=(await import('node:dgram')).createSocket('udp4');t.after(()=>d.close());d.bind(0,'127.0.0.1');await once(d,'listening');"
  passes(run(t, unit, udp + "d.send('x',d.address().port,'127.0.0.1'); await once(d,'message')"))
  refuses(run(t, unit, udp + "d.send('x',1,'127.0.0.1')"), 'network')
})

test('unit cannot replace its process through the global or the named import', (t) => {
  const header = "import { execve } from 'node:process'"
  for (const call of ['process.execve', 'execve']) {
    refuses(run(t, unit, `try{${call}('/usr/bin/true',['true'],{})}catch{}`, { header }), 'process')
  }
})

test('integration permits database transport and writes but refuses a child', (t) => {
  const pg = createRequire(join(intake, 'package.json')).resolve('pg')
  // A PostgreSQL startup response with AuthenticationOk and ReadyForQuery.
  const handshake = `import pg from ${JSON.stringify(pg)}
 const server=net.createServer(socket=>socket.once('data',()=>socket.write(Buffer.from('5200000008000000005a0000000549','hex'))))
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const client=new pg.Client({host:'127.0.0.1',port:server.address().port,user:'test',database:'test',ssl:false})
 try {await client.connect()} finally {await client.end(); server.close()}`
  passes(run(t, integration, outside, { extra: handshake }))
  refuses(run(t, integration, spawn), 'process')
})
test('intake refuses directives even on integration tests', (t) => {
  passes(run(t, 'src/x.test.ts', spawn, { contracts: true, header: directive }))
  const result = run(t, integration, spawn, { header: directive })
  const report = checkPackages([{ ...INTAKE, directory: result.cwd, subjectPlacement: false }])
  assert.ok(report.findings.some((f) => f.rule === 'intake-allow'))
  refuses(result, 'process')
})
test('functional needs a child or worker unless skipped', (t) => {
  passes(run(t, functional, spawn))
  passes(run(t, functional, "await once(new Worker('',{eval:true}),'exit')"))
  passes(run(t, functional, 't.skip()'))
  refuses(run(t, functional, ''), 'functional file started no process')
})
test('functional counts real starts, including a nonzero exit, but not a missing executable', (t) => {
  const missing = 'cp.spawnSync(scratch)'
  refuses(run(t, functional, missing), 'functional file started no process')
  refuses(
    run(t, functional, "await once(cp.spawn(scratch),'error')"),
    'functional file started no process',
  )
  passes(run(t, functional, "await once(cp.spawn(process.execPath,['-e','']),'exit')"))
  passes(
    run(
      t,
      functional,
      "try { cp.execFileSync(process.execPath,['-e','process.exit(2)']) } catch {}",
    ),
  )
  passes(
    run(
      t,
      functional,
      "await (await import('node:util')).promisify(cp.execFile)(process.execPath,['-e',''])",
    ),
  )
  refuses(
    run(t, functional, "try { new Worker('invalid') } catch {}"),
    'functional file started no process',
  )
})
test('a functional file can spawn through the mounted script, which sweeps nothing', (t) => {
  const result = run(t, functional, spawn, {
    script: 'test:functional:mounted',
  })
  passes(result)
  assert.doesNotMatch(result.output, /setup ran/)
})

test('each intake selector guards its cases and hooks at two minutes', () => {
  const selectors = Object.values(scripts).filter((s) => s.startsWith('tsx --test '))
  // Only the files that also run inside app images are on the built-in runner.
  assert.equal(selectors.length, 1)
  assert.equal(selectors[0], scripts['test:functional:mounted'])
  for (const script of selectors) {
    assert.match(script, /--test-timeout=120000 /)
    assert.ok(script.includes('--test-reporter=../tooling/test-placement/suite-reporter.mjs '))
    assert.match(script, /--import ..\/tooling\/test-placement\/guard.mjs/)
  }

  // The other scripts run Vitest projects, which carry the same deadline, guard and one-suite
  // rule.
  for (const name of ['test', 'test:unit', 'test:policy']) {
    assert.match(scripts[name], /^vitest run --project /)
  }
  // The sharded scripts start the same Vitest projects through the duration assignment.
  assert.equal(scripts['test:pg'], 'node scripts/run-duration-shard.cjs integration')
  assert.equal(
    scripts['test:functional:parallel'],
    'node scripts/run-duration-shard.cjs functional',
  )
  assert.match(
    scripts['test:functional:serial'],
    /^INTAKE_TEST_NO_SWEEP=1 vitest run --project functional-serial --no-file-parallelism && /,
  )
  const projects = vitestProjects('intake-server').map((project) => project.test)
  assert.deepEqual(
    projects.map((project) => project.name),
    ['unit', 'policy', 'integration', 'functional', 'functional-serial'],
  )
  for (const project of projects) {
    assert.equal(project.testTimeout, 120_000)
    assert.equal(project.hookTimeout, 120_000)
    // The guard loads first, then the file that keeps uncaptured logging quiet.
    assert.equal(project.setupFiles.length, 2)
    assert.match(project.setupFiles[0], /test-placement\/vitest-guard\.mjs$/)
    assert.equal(project.setupFiles[1], 'tests/support/quiet-logs.ts')
    assert.match(project.execArgv.join(' '), /test-placement\/install\.mjs/)
    assert.equal(project.env.TEST_RUNNER_ONE_SUITE, '1')
  }
})
for (const hook of [true, false]) {
  test("the mounted script's deadline applies to " + (hook ? 'before' : 'case'), (t) => {
    const wait = 'new Promise(resolve=>setTimeout(resolve,600))'
    const result = run(t, functional, hook ? '' : 'await ' + wait, {
      script: 'test:functional:mounted',
      extra: hook ? 'before(()=>' + wait + ')' : '',
    })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /timed out|timeout/i)
  })
}

const namedSelectors = {
  test: '!(*.integration|*.functional|*.functional.serial)',
  'test:unit': '!(*.policy|*.integration|*.functional|*.functional.serial)',
  'test:policy': '*.policy',
  'test:pg': '*.integration',
  'test:functional:parallel': '*.functional',
  'test:functional:serial': '*.functional.serial',
}
const globs = (pattern) => ['src', 'tests'].map((root) => root + '/**/' + pattern + '.test.ts')
const namedScripts = Object.fromEntries(
  Object.entries(namedSelectors).map(([name, pattern]) => [
    name,
    'node --test ' +
      globs(pattern)
        .map((g) => "'" + g + "'")
        .join(' '),
  ]),
)

function checkTree(t, files, scripts = namedScripts) {
  const directory = tree(t, {
    'src/a/x.ts': 'export {}',
    'package.json': JSON.stringify({ scripts, imports: { '#test/*': './tests/*' } }),
    'tests/support/db.ts': "import pg from 'pg'; export default pg",
    'tests/support/process.ts': "import cp from 'node:child_process'; export default cp",
    ...files,
  })
  const result = checkPackages([
    {
      ...INTAKE,
      directory,
      subjectPlacement: false,
    },
  ])
  return { directory, findings: result.findings.map((f) => [f.rule, f.file]) }
}

test('intake refuses old kind and tier directories', (t) => {
  const file = ['tests', 'unit', 'local', 'a', 'sample.test.ts'].join('/')
  assert.ok(checkTree(t, { [file]: '' }).findings.some(([rule]) => rule === 'legacy-location'))
})
test('name selectors agree with Node in both roots', async (t) => {
  const { collectors, collectedPatterns } = await import('../test-placement/check.cjs')
  const files = {}
  for (const root of ['src', 'tests']) {
    for (const suffix of ['', '.policy', '.integration', '.functional', '.functional.serial']) {
      const file = root + '/a/x' + suffix + '.test.ts'
      files[file] =
        (suffix === '.integration' ? "import '../../tests/support/db.ts';" : '') +
        `import test from 'node:test';test('${file}',()=>{})`
    }
  }
  const { directory, findings } = checkTree(t, files)
  symlinkSync(join(intake, 'node_modules'), join(directory, 'node_modules'), 'dir')
  const patterns = collectedPatterns(directory, 'intake-server')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  for (const name of Object.keys(namedSelectors).filter((n) => n !== 'test')) {
    const result = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=tap', ...globs(namedSelectors[name])],
      { cwd: directory, env, encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const ran = [...result.stdout.matchAll(/^ok \d+ - (\S+)/gm)].map((m) => m[1]).sort()
    assert.ok(ran.length)
    assert.deepEqual(
      Object.keys(files)
        .filter((f) => collectors(patterns, f).includes(name))
        .sort(),
      ran,
    )
  }
  // The scripts still select every kind in both roots, but only functional ones belong under tests/.
  assert.deepEqual(findings, [
    ['belongs-in-src', 'tests/a/x.integration.test.ts'],
    ['belongs-in-src', 'tests/a/x.policy.test.ts'],
    ['belongs-in-src', 'tests/a/x.test.ts'],
  ])
})
test('wrong collector and missing collector are reported', (t) => {
  assert.deepEqual(checkTree(t, { [unit]: '' }, { test: namedScripts.test }).findings, [
    ['uncollected-test', unit],
  ])
  assert.deepEqual(checkTree(t, { [unit]: '' }, { 'test:policy': namedScripts.test }).findings, [
    ['wrong-tier-script', unit],
  ])
  assert.deepEqual(checkTree(t, { [unit]: '' }, {}).findings, [['uncollected-test', unit]])
  assert.deepEqual(checkTree(t, { [unit]: '' }, { 'test:pg': namedScripts.test }).findings, [
    ['wrong-tier-script', unit],
  ])
})
test('a mounted file is owned once, by the serial script that calls the mounted one', async (t) => {
  const { collectors, collectedPatterns } = await import('../test-placement/check.cjs')
  const [mounted, other] = nodeProjects.keptOnNodeTest('intake-server')
  const converted = 'tests/agents/converted.functional.test.ts'
  const serial = 'src/a/x.functional.serial.test.ts'
  const files = {
    [mounted]: "import cp from 'node:child_process'",
    [converted]: "import cp from 'node:child_process'",
    [serial]: "import cp from 'node:child_process'",
    'tests/placement.json': JSON.stringify([
      { file: mounted, reason: 'vm-mounted', why: 'runs in the guest' },
      { file: converted, reason: 'cross-area', areas: ['a', '.'], why: 'spans areas' },
    ]),
  }
  const real = {
    'test:functional:parallel': scripts['test:functional:parallel'],
    'test:functional:serial': scripts['test:functional:serial'],
    'test:functional:mounted': scripts['test:functional:mounted'],
  }
  const { directory, findings } = checkTree(t, files, real)
  const patterns = collectedPatterns(directory, 'intake-server')
  assert.deepEqual(collectors(patterns, mounted), ['test:functional:serial'])
  assert.deepEqual(collectors(patterns, converted), ['test:functional:parallel'])
  assert.deepEqual(collectors(patterns, serial), ['test:functional:serial'])
  assert.deepEqual(
    findings.filter(([rule]) => rule === 'wrong-tier-script' || rule === 'uncollected-test'),
    [],
  )

  // Without the call, nothing runs the mounted file; named in the parallel script too, two do.
  const uncalled = { ...real, 'test:functional:serial': 'vitest run --project functional-serial' }
  assert.deepEqual(
    checkTree(t, files, uncalled).findings.filter(([, file]) => file === mounted),
    [['uncollected-test', mounted]],
  )
  const twice = {
    ...real,
    'test:functional:parallel': real['test:functional:parallel'] + ' && node --test ' + mounted,
  }
  assert.deepEqual(
    checkTree(t, files, twice).findings.filter(([, file]) => file === mounted),
    [['wrong-tier-script', mounted]],
  )
  // A kept file the mounted script leaves out is run by nothing.
  assert.deepEqual(collectors(patterns, other), ['test:functional:serial'])
  const dropped = {
    ...real,
    'test:functional:mounted': real['test:functional:mounted'].replace(' ' + mounted, ''),
  }
  assert.deepEqual(
    checkTree(t, files, dropped).findings.filter(([, file]) => file === mounted),
    [['uncollected-test', mounted]],
  )
})
for (const root of ['src', 'tests']) {
  for (const alias of [false, true]) {
    test('support reach in ' + root + ' via ' + (alias ? 'alias' : 'relative path'), (t) => {
      const prefix = alias ? '#test/' : '../../tests/'
      const db = "import '" + prefix + "support/db.ts'"
      const child = "import '" + prefix + "support/process.ts'"
      const path = root + '/a/x'
      const check = (suffix, source) =>
        checkTree(t, { [path + suffix + '.test.ts']: source })
          .findings.map(([rule]) => rule)
          .filter((rule) => rule !== 'belongs-in-src')
      assert.deepEqual(check('.integration', db), [])
      assert.deepEqual(check('.integration', ''), ['pg-without-db'])
      assert.ok(check('.integration', db + ';' + child).includes('integration-reaches-process'))
      assert.ok(check('', db).includes('local-reaches-db'))
      assert.ok(check('.policy', child).includes('unit-imports-effectful-support'))
      assert.deepEqual(check('.functional', child), [])
    })
  }
}

test('inventory retains a failing parent after a passing child', (t) => {
  const directory = tree(t, {
    'sample.test.ts':
      "import test from 'node:test';test('parent',async t=>{await t.test('child',()=>{});throw Error('failed')})",
  })
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const reporter = resolve(dirname(guard), 'inventory-reporter.mjs')
  const result = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=' + reporter, 'sample.test.ts'],
    { cwd: directory, env, encoding: 'utf8' },
  )
  assert.equal(result.status, 1, result.stderr)
  assert.ok(result.stdout.trim(), result.stderr)
  assert.deepEqual(
    result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [
      { file: 'sample.test.ts', names: ['parent', 'child'], type: 'case', outcome: 'pass' },
      { file: 'sample.test.ts', names: ['parent'], type: 'case', outcome: 'fail' },
    ],
  )
})
