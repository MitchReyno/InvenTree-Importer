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

module.exports = { intakeKind }
