'use strict'

// The `// test-placement-allow: <capability> <reason>` exceptions, read the same way by the runtime
// guard and the static check. Only `//` lines in the file's leading comments count, with the
// capability and the reason on the same line; a directive anywhere else grants nothing.

const CAPABILITIES = ['process', 'network', 'fs-write']

const DIRECTIVE = /^\/\/\s*test-placement-allow:(.*)$/
const WELL_FORMED = /^[ \t]+([a-z-]+)[ \t]+(\S.*)$/

/**
 * A header line with its block comments removed, carrying whether a block comment is still open.
 * Code after a comment that closes on the line stays, so it ends the header.
 */
function withoutBlockComments(line, inBlockComment) {
  let rest = line
  let open = inBlockComment
  let kept = ''
  while (rest.length > 0) {
    if (open) {
      const close = rest.indexOf('*/')
      if (close < 0) {
        return { text: kept.trim(), open: true }
      }
      rest = rest.slice(close + 2)
      open = false
    } else if (rest.trimStart().startsWith('/*')) {
      rest = rest.trimStart().slice(2)
      open = true
    } else {
      kept += rest
      rest = ''
    }
  }
  return { text: kept.trim(), open }
}

/** The allowances in a file's leading comments, and the directives there that are malformed. */
function headerAllowances(source) {
  const allowances = []
  const problems = []
  let inBlockComment = false
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    if (index === 0 && rawLine.startsWith('#!')) {
      continue
    }
    const { text: line, open } = withoutBlockComments(rawLine.trim(), inBlockComment)
    inBlockComment = open
    if (line === '') {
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
