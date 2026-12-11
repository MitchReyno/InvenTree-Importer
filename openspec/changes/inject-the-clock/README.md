# inject-the-clock

The goal is for intake-server services and domain code to take an injected clock, with only entry points creating the real one, and an ESLint rule with a shrinking legacy list flagging direct time reads elsewhere. Placeholder only, no proposal or implementation planned yet.
