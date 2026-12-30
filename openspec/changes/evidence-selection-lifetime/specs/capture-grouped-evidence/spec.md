## ADDED Requirements

### Requirement: A file selection belongs to what the operator saw

A selection of files SHALL hold only files in the batch, and SHALL be sent at the revision the operator selected it on, reloaded it on, or made with a command of their own sent at that revision. A reload SHALL count only for the selection it started on. A saved move SHALL clear only the selection it moved.

#### Scenario: A selected file is deleted elsewhere

- **GIVEN** two selected files, one of them deleted by a request whose answer was lost, and the other deleted elsewhere since
- **WHEN** the operator retries the delete
- **THEN** nothing is left selected

#### Scenario: Select while a saved move is read again

- **GIVEN** a move that is saved, and the read after it still running
- **WHEN** the operator selects another file
- **THEN** that file stays selected when the read finishes

#### Scenario: Change the selection during a reload

- **GIVEN** a selection being reloaded after a change made elsewhere
- **WHEN** the operator selects other files before the reload finishes, and then moves them
- **THEN** the move is refused as a conflict, and the files stay selected

### Requirement: Undo of a move never overwrites a later change

After a saved move of files that came from one place, a toast SHALL offer Undo. Undo SHALL be refused, moving nothing, when the batch's media has been edited or added to since the move. The page SHALL then say so and keep those of the files still in the batch selected. If the files are already back, Undo SHALL do nothing. Undo of a move SHALL NOT be offered while files are selected.

#### Scenario: The file was moved again elsewhere

- **GIVEN** a file the operator moved from one group to another, and that someone else has moved to a third since
- **WHEN** the operator chooses Undo
- **THEN** the file stays in the third group, and the page says that files in the batch changed after the move, so it wasn't undone
