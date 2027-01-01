'use strict'

// The report of under-covered files, by suite and level, from the lcov files `pnpm coverage`
// leaves. Nothing fails on it. See TESTING.md, "What a change ships".

const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const { LEVELS, LEVEL_NAMES } = require('./levels.cjs')

const MIN_LINES_PERCENT = 80
const MIN_BRANCHES_PERCENT = 70

const COUNT_KEYS = { LF: 'lines', LH: 'linesHit', BRF: 'branches', BRH: 'branchesHit' }

/** Each complete record of an lcov report: its file and its line and branch counts. */
function fileFigures(text) {
  const files = []
  let record = null
  for (const line of text.split('\n')) {
    const split = line.indexOf(':')
    const key = line.slice(0, split)
    if (key === 'SF') {
      record = { file: line.slice(split + 1), lines: 0, linesHit: 0, branches: 0, branchesHit: 0 }
    } else if (line === 'end_of_record' && record !== null) {
      files.push(record)
      record = null
    } else if (record !== null && Object.hasOwn(COUNT_KEYS, key)) {
      record[COUNT_KEYS[key]] = Number(line.slice(split + 1))
    }
  }
  return files
}

const percent = (hit, found) => (hit / found) * 100

function isUnder({ lines, linesHit, branches, branchesHit }) {
  return (
    percent(linesHit, lines) < MIN_LINES_PERCENT ||
    (branches > 0 && percent(branchesHit, branches) < MIN_BRANCHES_PERCENT)
  )
}

function figureText({ lines, linesHit, branches, branchesHit }) {
  const ofLines = `${percent(linesHit, lines).toFixed(1)}% of lines`
  return branches === 0
    ? ofLines
    : `${ofLines}, ${percent(branchesHit, branches).toFixed(1)}% of branches`
}

/** The report's lines for the lcov files under `directory`, laid out as `<suite>/<level>/lcov.info`. */
function coverageReport(directory) {
  const lines = [
    `Files under ${MIN_LINES_PERCENT}% of lines or ${MIN_BRANCHES_PERCENT}% of branches (a report; nothing fails on it):`,
  ]
  for (const suite of Object.keys(LEVELS)) {
    const reports = LEVEL_NAMES.map((level) => join(directory, suite, level, 'lcov.info'))
    if (!reports.some((report) => existsSync(report))) {
      lines.push(`${suite}: not measured`)
      continue
    }
    LEVEL_NAMES.forEach((level, index) => {
      if (!existsSync(reports[index])) {
        lines.push(`${suite}, ${level} level: not measured`)
        return
      }
      const measured = fileFigures(readFileSync(reports[index], 'utf8')).filter(
        (file) => file.lines > 0,
      )
      const under = measured.filter(isUnder)
      lines.push(`${suite}, ${level} level: ${under.length} of ${measured.length} files under`)
      for (const file of under) {
        lines.push(`  ${file.file}  ${figureText(file)}`)
      }
    })
  }
  return lines
}

module.exports = { MIN_BRANCHES_PERCENT, MIN_LINES_PERCENT, coverageReport, fileFigures }
