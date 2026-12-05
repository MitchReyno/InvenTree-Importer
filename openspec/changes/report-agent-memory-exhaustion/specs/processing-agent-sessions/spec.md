## ADDED Requirements

### Requirement: Memory exhaustion is its own failure

When the kernel kills a Claude VM tool worker's CLI for memory, the failed turn SHALL keep `agent_turn_failed` with `agent_memory_exhausted` as its cause, in the `resources` category, with guidance about memory rather than the provider. The worker SHALL recognize it as a `SIGKILL` the app did not send while the container's out-of-memory kill count rose. Other exits SHALL keep their codes.

#### Scenario: The CLI is killed for memory

- **GIVEN** a Claude VM tool session whose worker container reaches its memory limit, and the kernel kills the CLI
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, and its summary and recovery speak of memory rather than provider availability.
- **AND** a coordinator from before this change stores it as a generic failed turn and still frees its slot.

#### Scenario: The final report is lost

- **GIVEN** a CLI killed for memory whose guest connection drops before its final report, so the coordinator recovers the outcome from the guest's turn journal
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a generic failed turn without the memory cause.

#### Scenario: A write to the dying CLI fails first

- **GIVEN** the app is writing an operator message to the CLI's input when the kernel kills the CLI for memory
- **WHEN** the write fails and the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, not as a delivery or input failure.

#### Scenario: A kill that is not for memory

- **GIVEN** a CLI that ends by `SIGKILL` while the container's out-of-memory kill count is unchanged, or that exits with a non-zero code, or a session on a host with no cgroup count
- **WHEN** the turn fails
- **THEN** the CLI's failure is `agent_process_failed`, and the session adapter and the guest's report map it as before, for example to a failed turn caused by `agent_process_failed`, or to an unavailable resume when a resumed CLI exits before it starts.

#### Scenario: The app stopped the CLI

- **GIVEN** a turn the app cancels or reaps, ending the CLI with `SIGKILL`
- **WHEN** the turn settles
- **THEN** its existing cancellation or failure code is kept.

### Requirement: File-delivered images steer the agent to the app's image tools

When a VM tool session receives an image as a temporary file, from `fetch_evidence`, an image tool or an ask preview, the result SHALL tell the agent to look at the file with its image/file tool and not to load it into scripts or image libraries, because the session's memory is limited. It SHALL name the app's tools for zooming and cropping: `fetch_evidence` with a region, and `inspect_region` where the stage has it.

#### Scenario: A photo delivered as a file

- **GIVEN** file delivery
- **WHEN** an authorized `fetch_evidence` succeeds
- **THEN** the result's guidance tells the agent to view the file, not to process it in a script, and to zoom or crop with `fetch_evidence` regions or `inspect_region`.
