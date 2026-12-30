# Notes

## Departures from the first rule

- "Newest" follows when an attempt took the lot, not the attempt number. Group attempts are numbered on the group's first lot.
- An amendment counts only while Match holds it. Currentness alone doesn't record that Match dropped or the operator refused one.
- An identity of markings alone replaces only markings. Taking its schema as its kind would have hidden the identity Match still uses.
- An output of a retired lot stays readable, as stale, while its attempt is current. The rule first hid it, but an existing test keeps a retired lot's history readable, and nothing is offered from it either way.

## Review

Round 1, on the change over #1687's head, found four problems, all fixed here: a confirmed fill planned from a replaced output, markings alone replacing an identity, accepted stock details losing their credit, and a run count missing from the test kit's table. A search for other code that reads staleness by itself then found `finishedIn`, fixed the same way. The Images review already followed the rule.

Round 2, on `29f756135`, found three, all fixed: a batch with no lead whose lots all wait planned none of the values Records shows, replaced markings came back once their replacement was stale, and a credit scenario overstated the rule.
