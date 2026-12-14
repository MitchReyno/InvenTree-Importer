'use strict'

// One switch for the intake server's subject placement rules: the register of tests under
// `tests/` and the refusal of app assembly in unit and policy files. The static check and ESLint
// both read it, so the two turn on together. See intake-server/TESTING.md, "Layout and scripts".
module.exports = { subjectPlacement: false }
