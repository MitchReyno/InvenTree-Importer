## ADDED Requirements

### Requirement: A runner build and load stay exact

Each build SHALL tag the images the runner is built from with tags no other build uses, and SHALL remove them once the runner is built. The guest SHALL receive the exact runner image the run built or found current, even if the runner tag has moved since. A run SHALL hold the image under a tag of its own until the load is done. No build, pin or transfer tag SHALL remain on either engine after the load.

#### Scenario: Two checkouts build at once

- **GIVEN** two checkouts with different sources building the runner on one Docker engine at the same time
- **WHEN** each loads its runner into its VM
- **THEN** each guest runs the runner built from its own checkout's sources, labelled with that checkout's digest

#### Scenario: Runner tag moved before the load

- **GIVEN** a run that has built or checked its runner image
- **WHEN** another build moves the runner tag before the load
- **THEN** the guest receives the image the run built or checked, under the runner tag

### Requirement: The runner digest covers what the build contexts send

The runner's source digest SHALL cover the files each build context in its chain sends under the paths its stages copy, whether or not Git ignores them. The context's ignore file SHALL be the one BuildKit uses: the Dockerfile's own, else the context root's. Links, permission bits and directories SHALL count as COPY reproduces them, and files hard-linked together SHALL count as linked. Extended attributes are not covered.

#### Scenario: A Git-ignored file the build copies

- **GIVEN** a file that Git ignores but the app build context sends and a runner stage copies
- **WHEN** only that file changes
- **THEN** the digest changes, and `pnpm dev` refreshes the runner

#### Scenario: A file the build context leaves out

- **GIVEN** a file under a copied path that the context's `.dockerignore` excludes, such as a `__pycache__` file
- **WHEN** it changes
- **THEN** the digest is unchanged

### Requirement: Runner inputs the digest can't reproduce are refused

The runner's source digest SHALL refuse an input whose effect on the build it can't reproduce, rather than leave it out: a COPY source whose path goes through a link, a Dockerfile or ignore file that is a link or not a regular file, a wildcard, variable, quoted or escaped COPY source, a RUN mount, a heredoc, an ONBUILD trigger, a FROM expression it cannot resolve, an escape character other than `\`, and an ignore pattern with an escaped letter or digit.

#### Scenario: A Dockerfile that is a link

- **GIVEN** a runner Dockerfile that is a symbolic link
- **WHEN** the digest is computed
- **THEN** it fails with `runner_digest_unsupported_link` rather than hashing the link

