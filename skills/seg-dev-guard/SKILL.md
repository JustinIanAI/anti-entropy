---
name: seg-dev-guard
description: Non-blocking top-down VerifyTree entropy check during coding and before commit via seg CLI.
---
Before committing, run `seg check --target staged --format json`. Review top-level `root_causes` and `ambiguous_obligations`; keep runtime state out of Git and never edit `.seg/` baselines to mask architectural drift.
