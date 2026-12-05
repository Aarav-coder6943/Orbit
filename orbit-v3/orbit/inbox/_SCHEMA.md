# Inbox

Captured facts not yet classified into a project, commitment or interest.

Every file here MUST carry `source` and `captured` in its frontmatter:

```yaml
---
id: orbit-capture-NNNN
type: capture
captured: YYYY-MM-DD
source: telegram:9023380742 | conversation | web:<url> | file:<name>
project: null                 # set to project id once classified
---
```

Classification rule: move the content into the right record and delete the
inbox file, or set `project:` when it belongs to an existing project.
Never invent details that were not in the source.
