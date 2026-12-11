# Projects

One markdown file per project. File name: `<slug>.md` (lowercase, hyphenated).

Required YAML frontmatter:

```yaml
---
id: orbit-project-NNNN        # sequential, never reused
type: project
status: active                # active | paused | done | archived
created: YYYY-MM-DD
updated: YYYY-MM-DD
deadlines: []                 # [{date, label, stated_on, source}] — explicit statements only
tags: []
---
```

Body sections (omit empty ones): **Goal**, **Next action**, **Notes**,
**History** (append-only log of meaningful changes with dates).
