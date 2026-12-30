# Contributor guidance

Read [CONTRIBUTING.md](CONTRIBUTING.md), [CLAUDE.md](CLAUDE.md) and
[ARCHITECTURE.md](ARCHITECTURE.md) before making changes.

If a maintainer has supplied an ignored `AGENTS.local.md` in this checkout,
read it for local working procedures. It is optional: building, testing and
contributing must work without it. Never commit local instructions or secrets.

## Issue approval and delivery

Every feature, rule change, bug fix, dependency change, refactor, test and
documentation update starts with an approved GitHub issue. These rules apply
to people, coding assistants, scheduled jobs and delegated tasks. A chat,
local prototype or open pull request does not authorize implementation.

1. Search for duplicates. Propose a missing task with `status:proposal` and
   stop before implementation. Describe the need, current and desired behaviour,
   acceptance tests, compatibility, rollout, recovery and exclusions. A scoped
   idea can move to `status:backlog`. Only the owner or authorized delegate
   approves scope, assigns a milestone and priority, and sets `status:ready`.
2. Work only on open, unassigned, unblocked ready issues created by the owner
   or authorized delegate. Take one at a time, `prio:1` before `prio:2` before
   `prio:3`, oldest first within each priority. Never manage, comment on, review,
   merge or modify external submissions or items labelled `external` as an agent.
   The owner handles them. External contributors should agree on a task first.
3. Recheck eligibility, assign yourself, replace ready with `status:in-progress`
   and verify the claim before editing. If scope, permissions, money, tax or
   business rules are uncertain, ask one concrete question on the eligible issue,
   replace the active status with `status:blocked` and stop that work. Do not
   guess, grant yourself permissions or approve your own proposal.
4. Use one `<type>/<number>-<short-slug>` branch and one pull request per issue.
   Include a standalone `Closes #N` line and copy the acceptance checklist.
   Mark only verified items. Record decisions, test results, gaps and recovery
   steps. Set `status:review` on submission. A reviewed integration batch can
   aggregate work using one closing line per included issue.
5. Check the latest revision and issue again before merge. Run the required
   tests, add regression coverage for fixes and resolve review comments.
   Require independent review for money, access, security, integrations,
   migrations or automation permissions. Never bypass approvals or protections.
   Changes to agent rules, ownership files or branch rules need an explicit issue.
6. Keep one status and one priority. Use `status:staging` for pending or ongoing
   staging verification. Use `status:released` only after verifying delivery
   and recording evidence. Track release separately even if GitHub closes an
   issue on merge. For documentation, verify the default branch. For hosted
   changes, verify production. For mobile, verify the intended distribution.
   Merging does not authorize deployment, communication or financial actions.

Write GitHub content in English. Use synthetic examples only. Never include
store names, customer or personal names, contact details, account identifiers,
raw logs, credentials, private links or identifying screenshots. Describe tasks
without naming an intended person or agent. Keep sensitive security reports
in the designated private channel. Never copy private operations material into
a public contribution. Check the full diff, metadata and attachments before posting.

The read-only **Verify approved issue** check uses the repository variable
`ISSUE_APPROVER_IDS` for the owner and explicitly authorized issue authors.
Maintainers manage this list separately. After correcting issue metadata,
rerun the check. It cannot determine whether code meets the need or spot
every disclosure. Review the issue, changes and release evidence manually.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
