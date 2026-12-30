# Capability delta

## MODIFIED Requirements

### Requirement: Unexpected request errors are recorded under the client's ID

When a route fails unexpectedly and the server attempts an `internal_error` answer, it SHALL write one `request_failed` record at `error` with the request ID that response would carry as `correlation_id`, the route pattern and the error record, even if the client has gone. A command refused because stored data is damaged SHALL write the same record, although its answer is a 4xx or, for a credential command, a 503. Any other refusal the route answers deliberately, such as a 4xx with a domain code, SHALL NOT produce `request_failed`.

#### Scenario: An unexpected failure

- **GIVEN** a route whose repository call throws a database error
- **WHEN** the client receives 500 `internal_error` with a `correlation_id`
- **THEN** exactly one `request_failed` record has that ID, the route pattern and the error's full record

#### Scenario: A deliberate refusal

- **GIVEN** a write to an archived batch
- **WHEN** the route answers 409 with its refusal code
- **THEN** the request's only record is `request_completed` with status 409

#### Scenario: A refusal caused by damaged data

- **GIVEN** an approval whose stored plan no longer matches its digest
- **WHEN** the route answers 409 `stored_data_damaged`
- **THEN** exactly one `request_failed` record has the response's `correlation_id` and the route pattern, and its error's cause names the check that failed
