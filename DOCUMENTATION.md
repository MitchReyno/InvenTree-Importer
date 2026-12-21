# Writing documentation

**Purpose** — Help contributors find the right place for a fact and keep required reading useful.

**Include** — Decisions about ownership, scope, readability and verification for anyone editing or reviewing guidance.

**Exclude** — [Code conventions](CODE_GUIDELINES.md), [test selection](TESTING.md) and the [OpenSpec workflow](docs/openspec.md) have their own guides.

## Decide what needs changing

Correct inaccurate guidance in place. Remove the superseded explanation. Add a fact only when it helps a reader act, make a decision or preserve a constraint. Leave accurate, sufficient documentation alone.

A cosmetic control change rarely changes architecture. Moving a write from one service to another changes its owner. Update the boundary, its callers and any operator steps affected by the move in the same change.

| Reader's question                      | Owner                         | Leave out                                                 |
| -------------------------------------- | ----------------------------- | --------------------------------------------------------- |
| What must I do before acting?          | AGENTS.md                     | Detailed procedures                                       |
| How do I start?                        | README.md                     | Exhaustive reference material                             |
| Who owns this and what must stay true? | Architecture or module README | Feature inventories and routine implementation            |
| How should I write or test it?         | Coding or testing guide       | Individual fixes and CI internals                         |
| How do I perform this operation?       | Focused reference or runbook  | Unrelated operations                                      |
| What behaviour is required?            | Main OpenSpec specs           | Incidental implementation choices                         |
| What might change, and why?            | Active proposal and design    | Claims of delivery                                        |
| What departed from the plan?           | Change notes                  | Routine verification and evidence, which belong on the PR |

Check implementation claims against source and tests at the relevant revision. If a spec and implementation differ, trace the difference before editing either. Correct stale guidance, record unresolved defects through [known issues](docs/KNOWN_ISSUES.md), and resolve unclear intent before changing requirements.
Observed behaviour never grants authority for an external action.

## Put the scope where editors see it

Start each maintained guide immediately after its title with three paragraphs like the ones at the top of this guide. Use the bold labels **Purpose**, **Include** and **Exclude** in order. Aim for 40–80 words in total, tailored to the reader. Point excluded topics directly to their owner.

Use the prescribed format for specs, change records, skills and templates. Preserve generated, historical and third-party material.

## Place specialist knowledge near its owner

Choose the narrowest directory shared by the files that need the explanation. Move existing guidance there first. A source README can explain a lifecycle, an ordering constraint or why two operations cannot overlap.
A test README might explain which revisions a fake server advances, where the real behaviour lives and which failures the fake cannot exercise. Keep common tier selection in the testing guide.

Skip a directory that merely groups files, such as a folder of icons. File lists, repeated parent rules and details that fit a short comment do not warrant another page. Aim for 300–1,000 words where useful, with no minimum. Review a module guide over 1,500 words.

Link directly with a trigger such as “When changing retry behaviour, read the recovery guide.” Avoid chains of index pages. Combine thin guides. Keep both a local README and architecture guide only for distinct questions, and cross-link them.

## Write for the next decision

Lead with the answer. Put prerequisites and warnings before the action. Give each paragraph one point, use consistent names and cut introductions that repeat a heading. Use bullets for parallel choices, numbered steps for sequences and tables for comparisons.

Aim for fewer than **300 characters per source line** when it helps. Quality takes precedence. Keep a longer line when clearer. Length alone needs no warning, review finding or exception. Avoid mechanical reflow. Break naturally at sentences or clauses, indent continuations and preserve meaningful whitespace.

Describe what is true today and why. “Revalidate the entire plan because a partial comparison can miss an invalidated approval” is useful. A chronology of fixes belongs in Git or the change record.
Keep upgrade requirements, supported compatibility, recovery for existing deployments, workarounds linked to open issues and mandatory notices while they apply.

Point to live schemas, manifests, CLI help or generated references for changing facts. Explain how to use them. Prefer a sentence for simple relationships. Use Mermaid for a complex flow only when it clarifies a decision. Keep each diagram with its owner and update it with the behaviour.

## Check the result

1. Trace removals and moves through readers, links, anchors, examples and diagrams.
   - Delete orphaned sections or guides. Check the old and new directory paths.
   - Check that readers still encounter authority, credentials, irreversible steps, data ownership, consistency, idempotency, retries, recovery and applicable limits before acting.
2. Check raw and rendered Markdown, including nested steps and task lists. Preserve frontmatter, tables, HTML, code and intentional hard breaks.
3. Verify portable commands and synthetic examples against current contracts using dedicated offline fixtures where practical. Label pseudocode. Never execute arbitrary Markdown or use real credentials or inventory to test examples.

Before finishing, ask who needs this, what it enables, whether it belongs here, whether a better source exists, what repeats, what can go and what will still matter later. Use the answers to edit. No written questionnaire is required.

## Run the checks

Run `pnpm docs:check` for tracked working files against HEAD. Use `--add path/to/guide.md` for a new guide or `--staged` to check the index alone. Pre-commit runs `--staged`. Use `pnpm docs:report` for all findings and reading paths. Add `--base main --head HEAD` to compare commits or `--json` for structured output.

Check the [policy](tooling/docs/policy.json) before expanding a guide. New guides must meet their word budgets. Existing excess can shrink. Further growth above budget fails. A reviewed size exception names one exact path with a higher `max`, a `reason` and a `review` trigger.
Module size and editorial signals are advisory. Missing scope statements and broken local links or anchors fail the check even in unchanged guides.

Under “Required reading”, start each bullet with a bold trigger such as **Always**, **Documentation**, **Frontend** or **Frontend tests**, then link directly to the required files. Check the resulting paths against what readers actually need.
Keep specialist lookups conditional, such as reading the design system before changing layout.

The count includes visible Markdown and embedded HTML text. Fenced examples are reported separately. If a previous policy is invalid, repair it in the candidate. The checker identifies the recovery and measures the original files under the repaired rules without applying exceptions to the base.

CI checks the tested merge against its target parent and pushes against the preceding tip. Fetch missing history before comparing revisions. Only a push creating the initial commit uses an empty baseline.
