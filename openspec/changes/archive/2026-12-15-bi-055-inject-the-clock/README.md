# bi-055-inject-the-clock

Intake-server services and domain code take an injected clock, only entry points create the real one, and an ESLint rule with a shrinking legacy list refuses direct time reads elsewhere
