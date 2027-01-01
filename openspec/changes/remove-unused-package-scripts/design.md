# Design assessment

## Context and grounding

A removal. Only `agents:reap` has behaviour behind it: `tooling/dev.cjs` starts the session worker with `INTAKE_AGENT_RECOVER_ONLY=1`, and the worker exits after the startup check.

## Goals and constraints

See [proposal.md](proposal.md). The startup check must stay as it is, and so must the test that a slot confirmed late is released.

## Decisions and alternatives

### Remove the Docker question with the mode

`developmentNeedsDocker` answered no only for a reap check on an external database. Without that mode it is always yes, so the launcher asks Docker every time and the function goes. Keeping a function that always returns true was rejected.

### Move the late-confirmation cover to a normal start

`stale-slots.functional.test.ts` confirmed a held slot through the removed mode. The same guest exchange now answers the next normal start, which must log the release, free the slot and leave the session interrupted.

One assertion can't move: that the release itself interrupts the session, before the start's own sweep. `held-capacity.service.integration.test.ts` covers that on PostgreSQL.

### Leave completed plan records alone

BI-028 and BI-029 name `test:intake:pg`. Steps still to do now give `pnpm --filter @invimport/intake-server test:pg`. Completed ones keep the command that was run.

## State, authority and failure behavior

No stored state changes. A slot that can't be confirmed still stops startup with `agent_reap_confirmation_required`.

## Verification strategy

- Unit and tooling tests for the launcher and worker configuration.
- `stale-slots.functional.test.ts` for the startup release, through a real worker process.
- A search for each removed name.

Core flows touched: None. No flow in the register uses the removed mode.

## Migration, rollout and recovery

None. Someone who used `pnpm agents:reap` runs `pnpm dev`.

## Risks and open decisions

None.
