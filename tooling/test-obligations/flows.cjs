'use strict'

// The core flows: each one's tests, its specs, and what a change may not take away. See
// TESTING.md, "Core flows".

const { existsSync, lstatSync, readdirSync, realpathSync } = require('node:fs')
const { join, posix } = require('node:path')

const { packageOf } = require('./inventory.cjs')
const { projectOfTest } = require('./levels.cjs')
const { FLOW_SIDES, REGISTER } = require('./register.cjs')

const SPECS = 'openspec/specs'
// What the journeys' runner collects under its test directory.
const JOURNEY = /^e2e\/journeys\/(?:.+\/)?[^/]+\.(?:spec|test)\.ts$/

// The gap-list kind of each side, and the kinds of test that can prove it.
const FLOW_KINDS = { server: 'server-flow-test', ui: 'ui-flow-test' }
const PROVES = { server: ['integration', 'functional', 'journey'], ui: ['feature', 'journey'] }
const TAKES = {
  server: 'an integration test, a functional test or an end-to-end journey',
  ui: 'a feature test or an end-to-end journey',
}

// The projects that run each kind of flow test.
const PROJECT_KINDS = {
  'intake-server': {
    integration: 'integration',
    functional: 'functional',
    'functional-serial': 'functional',
  },
  frontend: { feature: 'feature' },
}

/** The kind of flow test a repository-relative path is, or null when it is none. */
function flowTestKind(path) {
  if (JOURNEY.test(path)) {
    return 'journey'
  }
  const owner = packageOf(path)
  const kinds = owner === null ? undefined : PROJECT_KINDS[owner.name]
  return kinds?.[projectOfTest(owner.name, owner.file)] ?? null
}

/** The capabilities the tree has a spec for. */
function specDirectories(root) {
  const directory = join(root, SPECS)
  if (!existsSync(directory)) {
    return []
  }
  const entries = readdirSync(directory, { withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory()).map(({ name }) => name)
}

/** What is wrong with the tests one flow names. */
function testProblems(root, flow) {
  const problems = []
  const kinds = { server: [], ui: [] }
  for (const side of FLOW_SIDES.filter((name) => flow[name] !== undefined)) {
    for (const path of flow[side]) {
      const kind = flowTestKind(path)
      if (posix.normalize(path) !== path || path.startsWith('/')) {
        problems.push(`${path} is not a plain path from the repository's root`)
      } else if (!isFile(root, path)) {
        problems.push(`${path} does not exist`)
      } else if (!PROVES[side].includes(kind)) {
        problems.push(`${path} cannot prove the ${side} side. It takes ${TAKES[side]}`)
      } else {
        kinds[side].push(kind)
      }
    }
  }
  const isProved = flow.server !== undefined && flow.server.length > 0 && problems.length === 0
  if (flow.process && isProved && !kinds.server.includes('functional')) {
    problems.push('the flow crosses a process, so its server side needs a functional test')
  }
  return problems
}

// A link is no test, nor is a file under a linked directory: a runner may skip it.
function isFile(root, path) {
  const file = join(root, path)
  return (
    existsSync(file) &&
    lstatSync(file).isFile() &&
    realpathSync(file) === join(realpathSync(root), path)
  )
}

/**
 * The flows that came to cross a process since the comparison with no functional test to show
 * for it. A gap written for the flow's server side was for a flow that crossed none.
 */
function newlyCrossing(register, base) {
  const before = new Map(base.flows.map((flow) => [flow.id, flow]))
  const isFunctional = (path) => flowTestKind(path) === 'functional'
  return register.flows
    .filter((flow) => flow.process && before.get(flow.id)?.process === false)
    .filter((flow) => !(flow.server ?? []).some(isFunctional))
    .map((flow) => ({
      rule: 'flow-test',
      file: flow.id,
      message:
        'the flow now crosses a process, which it did not at the comparison. Name the functional test that proves it',
    }))
}

/** What is wrong between the register's flows and the spec directories. */
function specProblems(root, register) {
  const problems = []
  const report = (file, message) => problems.push({ rule: 'flow-spec', file, message })
  const specs = new Set(specDirectories(root))
  const inFlows = new Set(register.flows.flatMap((flow) => flow.specs))
  const reasoned = new Set(register.specsWithoutFlow.map(({ spec }) => spec))
  for (const flow of register.flows) {
    for (const spec of flow.specs.filter((name) => !specs.has(name))) {
      report(flow.id, `names ${spec}, and ${SPECS}/${spec} is not a directory`)
    }
  }
  for (const spec of [...reasoned].filter((name) => !specs.has(name))) {
    report(`${SPECS}/${spec}`, 'listed in specsWithoutFlow, and is not a directory')
  }
  for (const spec of specs) {
    if (inFlows.has(spec) && reasoned.has(spec)) {
      report(`${SPECS}/${spec}`, 'named by a flow and listed in specsWithoutFlow. Keep one')
    } else if (!inFlows.has(spec) && !reasoned.has(spec)) {
      report(
        `${SPECS}/${spec}`,
        `no flow names this capability. Name it in a flow of ${REGISTER}, or in specsWithoutFlow with the reason`,
      )
    }
  }
  return problems
}

/** What is wrong with the retired list on its own: what each entry says must hold now. */
function retiredProblems(register) {
  const problems = []
  const report = (file, message) => problems.push({ rule: 'flow-retired', file, message })
  const flows = new Map(register.flows.map((flow) => [flow.id, flow]))
  for (const { id, side, replacedBy } of register.retiredFlows) {
    const flow = flows.get(id)
    if (!flows.has(replacedBy)) {
      report(id, `replaced by ${replacedBy}, which is not a flow of the register`)
    } else if (side === undefined && flow !== undefined) {
      report(id, 'retired, and still a flow of the register. Keep one')
    } else if (side === 'process' && flow?.process === true) {
      report(id, 'its process mark is retired, and the flow still has it. Keep one')
    } else if (side !== undefined && side !== 'process' && flow?.[side] !== undefined) {
      report(id, `its ${side} side is retired, and the flow still has it. Keep one`)
    }
  }
  return problems
}

/** What the comparison's register held that this one lacks and does not retire. */
function removedProblems(register, base) {
  const problems = []
  const fix = `move it to retiredFlows in ${REGISTER} with a reason and the flow that replaces it`
  const report = (file, what) =>
    problems.push({
      rule: 'flow-removed',
      file,
      message: `the comparison's register held ${what}. Keep it, or ${fix}`,
    })
  const flows = new Map(register.flows.map((flow) => [flow.id, flow]))
  const retired = new Set(register.retiredFlows.map(({ id, side }) => `${id} ${side ?? ''}`))
  for (const before of base.flows) {
    const flow = flows.get(before.id)
    if (flow === undefined) {
      if (!retired.has(`${before.id} `)) {
        report(before.id, 'this flow')
      }
      continue
    }
    for (const side of FLOW_SIDES) {
      const isGone = before[side] !== undefined && flow[side] === undefined
      if (isGone && !retired.has(`${before.id} ${side}`)) {
        report(before.id, `this flow's ${side} side`)
      }
    }
    if (before.process && !flow.process && !retired.has(`${before.id} process`)) {
      report(before.id, "this flow's process mark")
    }
  }
  return problems
}

/**
 * The register's flows read against the tree: the `problems` with them, and the `unmet` sides,
 * each a side that names no test, as a gap-list entry. `base` is the comparison's register, or
 * null when there is none to read.
 */
function flowFindings(root, register, base) {
  const problems = [...specProblems(root, register), ...retiredProblems(register)]
  if (base !== null) {
    problems.push(...removedProblems(register, base), ...newlyCrossing(register, base))
  }
  const unmet = []
  for (const flow of register.flows) {
    for (const message of testProblems(root, flow)) {
      problems.push({ rule: 'flow-test', file: flow.id, message })
    }
    for (const side of FLOW_SIDES.filter((name) => flow[name]?.length === 0)) {
      const why = `the flow's ${side} side names no test`
      unmet.push({ file: `flows/${flow.id}`, kind: FLOW_KINDS[side], why })
    }
  }
  return { problems, unmet }
}

module.exports = { FLOW_KINDS, flowFindings, flowTestKind }
