# Design assessment

## Context and grounding

[The proposal](proposal.md) has the evidence. Nothing is stored and nothing new is sent. The risk is in the order of events, so the tests concentrate there.

## Goals and constraints

- No unsaved work disappears unless the operator saves or discards it.
- A form nothing can be saved from never looks as if it can.
- A clean form goes as soon as its subject does.

## Decisions and alternatives

### D1. One rule in one hook

`useKeptForm(view, report)` takes what the form is drawn with, or null when there is nothing to edit. It gives back what to draw: the view, or the last one while the form has unsaved work. The form reports its work through it, so the hook and the page can't disagree about it.

`KeptForm` adds what every form needs around that: it is disabled, a notice says why, **Discard this change** drops it, and the focus goes to the record's title when the form goes. `BoughtAs` uses the hook itself, because its heading and its reads are not part of the form.

| Form                                     | Goes when                                                    |
| ---------------------------------------- | ------------------------------------------------------------ |
| A new Part's fields, with its parameters | The Part is no longer a new one                              |
| A company part                           | The Part is no longer a new one                              |
| A parameter on its own                   | It was removed, or the Part is no longer a new one           |
| A parameter in its Part's form           | It was removed                                               |
| Another company or template              | No Part has it chosen                                        |
| Stock details                            | The lot was retired or excluded                              |
| Bought as                                | The lot goes on no order, or there is nothing left to choose |
| Starting a new Part                      | A Part was chosen or started                                 |
| A proposed company                       | Its Part has one in that role, or is no longer a new one     |
| A catalogue draft                        | It is no longer a draft                                      |
| A datasheet fetch not confirmed          | It is no longer offered                                      |

A Part's form is one form. Kept for one unsaved field, it stays whole, the untouched parameters included.

A flag's reason already stays when its flag goes, and the server leaves a retired lot's flags out. So `LotFlags` only had to stay on the page for a retired lot, and to close its flags as soon as the batch says so.

### D2. A kept form is drawn as it last was

It keeps the batch it was last drawn with. Drawn over the newer one, most forms would find nothing to show, and some would ask about values that no longer exist. It takes one thing from the newer batch, the records read from InvenTree. Those are only ever added, and a record picked just before the form closed arrives with them.

The batch and Records are read apart, and either can come first. A form drawn over the batch therefore also needs its subject to be in that batch. Records still listing it isn't enough: the form would be drawn with nothing to show its work in, and then kept like that. So each form checks the batch for what Records lists it for: a Part that uses the company or template, the draft, or a Part or lot still without what was proposed or asked for. Only a datasheet to fetch isn't in the batch. A Part whose last lot is excluded is still in the batch, so its forms wait for Records to drop it. Nothing can be saved in the meantime.

If the subject comes back, the form carries on over the new values and asks about any that changed, as it would have.

Discarding lets go of the form for good. A request it still has running ends later, and what the form reports then is ignored.

Where another thing can take the subject's place in the same record, the form keeps the first one's work from the second. Only a datasheet can: the second is drawn once the first is discarded. Without this, its retry would have been offered under the other address.

### D3. A record that is gone says it once

A record the batch no longer has gives its forms nothing to edit, whatever their own conditions say. So those with unsaved work stay and the rest go. Records already shows one notice, and one button, for such a record, so its forms show none of their own. An agent's flag can't be settled from it either, nor one on a retired or excluded lot, though the server still would for an excluded one. That covers sending an unconfirmed one again.

### D4. Removing a parameter drops what was typed for it

With the rule in place, a parameter removed in its own row would stay there for what was typed. The operator asked for it to go, so their own removal drops the draft once it is saved. A refused one keeps it.

### D5. The answer form in Review

`DecisionPanel` pins the question being answered. A pinned question with nothing typed now follows the newest Processing read: to a moved revision while open, or away once it isn't. With no read, nothing changes. The focus goes to the lot's heading, because **Discard unsaved answer** leaves it in the form that closes.

## State, authority and failure behavior

Nothing is stored. The server refuses a save for something that has gone, as before.

## Verification strategy

- **Component:** each form in the table, with unsaved work and without, through its subject going, the notice, the discard and the focus. Each was seen to fail with the rule taken out.
- **Sequence:** the random test of the two bulk forms now also has Records list a company or template that only an agent's value uses.
- **Browser:** a Part's form and a retired lot's by keyboard against the mock, in an isolated setup. The answer form needs an agent's question, which that setup has none of, so its component tests cover it.

Core flows touched: None. Nothing that is saved or sent changes.

## Migration, rollout and recovery

None needed.

## Risks and open decisions

- **Review still closes a lot that another tab retires**, and the unsaved work in its panel with it. That is #1905, found here.
- **A choice inside an open form can go too.** With a drafted template chosen and the draft retired elsewhere, what was typed under it is hidden. That is #1908, found in review. The form's own subject is still there, so this rule doesn't cover it.
- Open decisions: none.
