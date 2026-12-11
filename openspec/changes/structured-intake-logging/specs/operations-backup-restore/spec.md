# Capability delta

## MODIFIED Requirements

### Requirement: Operations web drain

On SIGTERM or SIGINT the web process SHALL log `web_draining`, terminate its live-update sockets, close its database pool and exit normally. Startup, drain and refusal records SHALL be structured records with fixed event codes. A startup refusal record MAY also carry the refusing error's full record, with auth tokens, keys and connection-string passwords redacted, as the `server-logging` capability defines.

#### Scenario: Shutdown with an open socket

- **GIVEN** a running web process with an open live-update socket
- **WHEN** it receives SIGTERM
- **THEN** the socket closes and the process exits with code 0.

#### Scenario: Startup refused with its cause

- **GIVEN** a database URL whose server refuses the connection
- **WHEN** the web process starts
- **THEN** it writes `web_startup_refused` with its fixed code and the error's record, the URL's password appears only as a redaction marker, and the process exits non-zero
