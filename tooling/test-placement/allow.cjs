'use strict'

// The `// test-placement-allow: <capability> <reason>` exceptions, read the same way by the runtime
// guard and the static check. Only `//` lines in the file's leading comments count, with the
// capability and the reason on the same line; a directive anywhere else grants nothing.

const CAPABILITIES = ['process', 'network', 'fs-write']

const DIRECTIVE = /^\/\/\s*test-placement-allow:(.*)$/
const WELL_FORMED = /^[ \t]+([a-z-]+)[ \t]+(\S.*)$/

/** The allowances in a file's leading comments, and the directives there that are malformed. */
function headerAllowances(source) {
  const allowances = []
  const problems = []
  let inBlockComment = false
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    const line = rawLine.trim()
    if (inBlockComment) {
      inBlockComment = !line.includes('*/')
      continue
    }
    if (line === '' || (index === 0 && line.startsWith('#!'))) {
      continue
    }
    if (line.startsWith('/*')) {
      inBlockComment = !line.includes('*/')
      continue
    }
    if (!line.startsWith('//')) {
      break
    }
    const directive = DIRECTIVE.exec(line)
    if (!directive) {
      continue
    }
    const parts = WELL_FORMED.exec(directive[1])
    if (!parts) {
      problems.push(
        `line ${index + 1}: test-placement-allow needs a capability and a reason on the same line`,
      )
    } else if (!CAPABILITIES.includes(parts[1])) {
      problems.push(
        `line ${index + 1}: test-placement-allow names unknown capability "${parts[1]}"`,
      )
    } else {
      allowances.push({ capability: parts[1], reason: parts[2].trim(), line: index + 1 })
    }
  }
  return { allowances, problems }
}

module.exports = { CAPABILITIES, headerAllowances }
