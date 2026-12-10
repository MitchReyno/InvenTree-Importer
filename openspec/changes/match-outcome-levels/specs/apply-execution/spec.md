# Capability delta

## ADDED Requirements

### Requirement: Apply Match levels under an existing Part

A `bench-effects-plan/6` plan SHALL run only under `owned-fake-effects/6` or `inventree-effects/3`. Its creates of a manufacturer Part or supplier Part under an existing Part SHALL run only from the plan's level bindings. Before each create, the executor SHALL read all the Part's manufacturer or supplier Parts again, and SHALL send nothing when one has an equal MPN or SKU or when the read can't be proved complete.

#### Scenario: The supplier Part appears before dispatch

- **GIVEN** a `/6` plan that creates the Mouser supplier Part 603-RC0603FR-0710KL under RES-0144
- **WHEN** someone adds it in InvenTree as `603-rc0603fr-07 10kl` after approval
- **THEN** the create is refused before any request, and the stock step that needs it doesn't run

### Requirement: Match levels leave earlier plans as approved

A plan approved under a version before `bench-effects-plan/6` SHALL keep its bytes and run as it was approved, with no level effect. On a deployment without the sixth version, preparation SHALL plan as before and SHALL show a level to be created as not created.

#### Scenario: A plan approved before the cutover

- **GIVEN** a `bench-effects-plan/5` plan approved for packet B before the target moved to `bench-effects/6`
- **WHEN** the plan runs
- **THEN** it runs on its own build as approved, and no manufacturer or supplier Part is created for packet B's levels

#### Scenario: A deployment without the sixth version

- **GIVEN** a target whose deployment holds `owned-fake-effects/5`, and packet B whose outcome names its supplier Part as to be created
- **WHEN** packet B is prepared
- **THEN** preparation plans packet B as before, and the preparation tree says the supplier Part won't be created on this deployment
