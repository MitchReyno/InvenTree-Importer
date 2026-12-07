# Implementation notes

Departures from the plan, surprises and decisions the design left open, recorded as the work happens. Routine verification and review outcomes are in each PR's description.

## Before implementation: where the plan was still moving

The plan was merged after 21 review rounds. The last 17 found nothing critical, but every one of them still found one or two important issues, and the later ones all concerned the same area: the order of steps around a turn's outcome, mostly on the VM path. Each fix exposed a finer timing question rather than closing the area, so the plan stopped converging there and was merged on the judgement that implementation and its tests would settle it better than more planning.

Treat these parts of the design as the least settled, and expect to find further cases while building them (PR-A for the host side, PR-C for the VM side):

- the outcome is latched before any capture work or wait, and capture finalization runs after the latch as optional pending work that shutdown discards;
- the separate trailing `{ raw_output }` frame, the 500 ms wait for it at each hop, and dropping only the capture when it is late, malformed or cut off;
- who owns the socket after the terminal result is returned, so that routine cleanup and `turnControl.abort()` don't discard a valid trailer, while worker shutdown still can;
- stderr that ends early (a refusal, cancellation or reap), where an unresolved partial secret has to be masked.

The tests that pin these are 2.2.11 and 2.2.15 in Task 2 and the trailer, ownership and shutdown cases in Task 4. Write them first and keep them; they are the safety net the plan relies on. If the code suggests a simpler shape that keeps the same guarantee (a known outcome is never changed by capture, and capture never leaks text), prefer it, and record the departure here. If BI-032's turn-end codec has landed, building the trailer into it once is likely simpler than handling it at each hop.
