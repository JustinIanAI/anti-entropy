---
name: seg-review-lens
description: Code review anti-entropy lens folding symptoms into top-level architecture blueprints for PR comments.
---
During PR code review, run `seg review-lens --pr <N> --format json`. Adjudicate `ambiguous_obligations` against PR goals, verify anchors via `seg verify-citations`, and post top `root_causes` + `remediation_blueprint` as a non-blocking PR note.
