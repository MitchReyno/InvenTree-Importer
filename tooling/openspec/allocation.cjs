'use strict'
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const repo = 'MitchReyno/InvenTree-Importer'
const workflow = '.github/workflows/allocate-bi.yml'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function identifier(offset, number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    !Number.isSafeInteger(offset + number)
  ) {
    throw Error('Invalid sequence')
  }
  return 'BI-' + String(offset + number).padStart(3, '0')
}
function slugCheck(slug) {
  if (
    typeof slug !== 'string' ||
    slug.length > 128 ||
    !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug) ||
    /^bi-\d/.test(slug) ||
    slug === 'archive'
  ) {
    throw Error('Invalid slug')
  }
}
function proofCheck(proof) {
  if (
    !proof ||
    Object.keys(proof).sort().join() !== 'request,runId' ||
    typeof proof.request !== 'string' ||
    !uuid.test(proof.request) ||
    typeof proof.runId !== 'string' ||
    !/^[1-9]\d*$/.test(proof.runId)
  ) {
    throw Error('Invalid allocation receipt')
  }
}
function api(path, body) {
  const args = [
    'api',
    '--hostname',
    'github.com',
    '-H',
    'X-GitHub-Api-Version: 2026-03-10',
    'repos/' + repo + '/' + path,
  ]
  if (body) {
    args.push('--method', 'POST', '--input', '-')
  }
  return JSON.parse(
    execFileSync('gh', args, {
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 32 * 1024 * 1024,
      input: JSON.stringify(body),
    }),
  )
}
function verifyRun(run, slug, proof, config, get) {
  proofCheck(proof)
  slugCheck(slug)
  if (
    !Number.isSafeInteger(config.workflowId) ||
    run.workflow_id !== config.workflowId ||
    run.repository?.full_name !== repo ||
    run.head_repository?.full_name !== repo ||
    String(run.id) !== proof.runId ||
    run.path !== workflow ||
    run.event !== 'workflow_dispatch' ||
    run.head_branch !== 'main' ||
    run.display_title !== 'BI ' + proof.request + ' ' + slug ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    !/^[a-f0-9]{40}$/.test(run.head_sha)
  ) {
    throw Error('Unverified allocation')
  }
  const file = get('contents/' + workflow + '?ref=' + run.head_sha)
  if (!config.definition || file.sha !== config.definition) {
    throw Error('Allocator definition changed')
  }
  return identifier(config.offset, run.run_number)
}
async function allocate(
  slug,
  config,
  resume,
  { get = api, wait = delay, log = console.error } = {},
) {
  slugCheck(slug)
  if (
    !config ||
    !Number.isSafeInteger(config.workflowId) ||
    config.workflowId <= 0 ||
    !config.definition
  ) {
    throw Error('Allocation disabled until cutover')
  }
  identifier(config.offset, 1)
  const request = resume?.request ?? randomUUID()
  log('BI ' + request + ' ' + slug)
  if (resume) {
    proofCheck(resume)
  }
  const runId =
    resume?.runId ??
    String(
      get('actions/workflows/' + config.workflowId + '/dispatches', {
        ref: 'main',
        inputs: { slug, request },
      }).workflow_run_id,
    )
  const allocation = { request, runId }
  proofCheck(allocation)
  log('Run ' + runId)
  for (let i = 0; i < 25; i++) {
    const run = get('actions/runs/' + runId)
    if (run.status === 'completed') {
      return { id: verifyRun(run, slug, allocation, config, get), allocation }
    }
    await wait(Math.min(1000 * 2 ** i, 10000))
  }
  throw Error('Timeout. Resume with --run-id ' + runId + ' --request ' + request)
}
module.exports = { identifier, allocate, api, repo, workflow, verifyRun, slugCheck, proofCheck }
