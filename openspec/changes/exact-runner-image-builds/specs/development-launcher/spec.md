## ADDED Requirements

### Requirement: A runner build and load stay exact

Each build SHALL tag the images the runner is built from with tags no other build uses, and SHALL remove them once the runner is built. The guest SHALL receive, by image ID, the runner image the run built or found current, even if the runner tag has moved since. No build or transfer tag SHALL remain on either engine after the load.

#### Scenario: Two checkouts build at once

- **GIVEN** two checkouts with different sources building the runner on one Docker engine at the same time
- **WHEN** each loads its runner into its VM
- **THEN** each guest runs the runner built from its own checkout's sources, labelled with that checkout's digest

#### Scenario: Runner tag moved before the load

- **GIVEN** a run that has built or checked its runner image
- **WHEN** another build moves the runner tag before the load
- **THEN** the guest receives the image the run built or checked, under the runner tag

### Requirement: The runner digest covers what the build contexts send

The runner's source digest SHALL cover the files each build context in its chain sends under the paths its stages copy, whether or not Git ignores them. The context's ignore file SHALL be the one BuildKit uses: the Dockerfile's own, else the context root's. Links, permission bits and directories SHALL count as COPY reproduces them, and a COPY source that is itself a link SHALL count as what it points to.

#### Scenario: A Git-ignored file the build copies

- **GIVEN** a file that Git ignores but the app build context sends and a runner stage copies
- **WHEN** only that file changes
- **THEN** the digest changes, and `pnpm dev` refreshes the runner

#### Scenario: A file the build context leaves out

- **GIVEN** a file under a copied path that the context's `.dockerignore` excludes, such as a `__pycache__` file
- **WHEN** it changes
- **THEN** the digest is unchanged
