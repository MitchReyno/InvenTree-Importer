# remove-unused-legacy-code

Sweep the codebase for unused legacy code and remove it. Until real batches exist, drop pre-change database rows instead of keeping a path that can still read them; [AGENTS.md](../../../AGENTS.md#database-contents) states the rule. Once real batches exist, keep a compatibility path only where a migration cannot preserve records that continuing functionality needs. Placeholder only, no proposal or implementation planned yet.
