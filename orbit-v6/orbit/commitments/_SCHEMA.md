# Commitments & deadlines

A deadline record may only be created from an explicit user statement
("the demo is due Friday", "invoice on the 15th"). Each record must state
where and when it was said. If the source is unknown, ask — never guess.

```yaml
---
id: orbit-commitment-NNNN
type: commitment
status: open                  # open | done | missed | dropped
stated_on: YYYY-MM-DD
source: telegram:9023380742
project: null                 # optional project id
due: YYYY-MM-DD               # only if the user gave a date
---
```
