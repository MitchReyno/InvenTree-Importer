'use strict'
const { parseArgs } = require('node:util')
const { repositoryRoot } = require('../impact-analysis/git.cjs')
const { analyse, render } = require('./report.cjs')
const { trees } = require('./snapshot.cjs')
try {
  const flag = { type: 'boolean' }
  const revision = { type: 'string' }
  const { values } = parseArgs({
    options: {
      report: flag,
      json: flag,
      staged: flag,
      base: revision,
      head: revision,
      ci: flag,
      add: { type: 'string', multiple: true },
    },
  })
  if (
    (values.ci && (values.base || values.staged || values.head)) ||
    (values.staged && values.head) ||
    (values.add && (values.ci || values.head || values.staged))
  ) {
    throw new Error('Choose one snapshot mode')
  }
  const report = analyse(trees(repositoryRoot(process.cwd()), { ...values, additions: values.add }))
  console.log(values.json ? JSON.stringify(report) : render(report, values.report))
  if (!values.report && report.failures.length) {
    process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
