'use strict'

function intakeKind(file) {
  if (file.endsWith('.functional.serial.test.ts')) {
    return 'serial'
  }
  for (const kind of ['functional', 'integration', 'policy']) {
    if (file.endsWith('.' + kind + '.test.ts')) {
      return kind
    }
  }
  return 'unit'
}

function directoryLayout(file) {
  return /^tests\/(unit|policy|integration|functional|system)\/(local|pg|process|serial)\//.test(
    file,
  )
}

module.exports = { intakeKind, directoryLayout }
