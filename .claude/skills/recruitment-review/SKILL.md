---
name: recruitment-review
description: Review the football recruitment engine with the read-only recruitment-reviewer subagent and turn its findings into prioritised recommendations.
argument-hint: "[all | changes | ranking | identity | evidence | transfers | tests | <path>]"
disable-model-invocation: true
---

# Recruitment review

Requested scope: $ARGUMENTS

This is a review only. Don't edit files, connect to a database, call an external API, start the application, run ingestion or e2e commands, commit or push.

## 1. Settle the scope

| Argument | Scope |
| --- | --- |
| none or `all` | All five of the subagent's review areas |
| `changes` | Uncommitted recruitment changes; if there are none, the branch's commits since `main`; on `main`, the latest commit |
| `ranking`, `identity`, `evidence`, `transfers`, `tests` | That one area |
| a path | That file or folder, plus its callers and specs |

If the argument fits none of these, treat it as a description of what to review and state how you read it.

For every scope, note the current commit (`git rev-parse --short HEAD`) and `git status --short`. For `changes`, also collect the changed files and the diff with read-only git commands, limited to `src/football/`, `src/agent/tools/football/`, `db/` and `test/`. If nothing relevant changed, say so and stop.

## 2. Delegate the investigation

Start the `recruitment-reviewer` subagent once, with the Agent tool. Don't investigate in its place. If it isn't available, stop and say so rather than substituting another agent.

It doesn't see this conversation and can't run git, so its prompt must contain:

- the scope, and the review areas it covers;
- for `changes`: the changed files and the relevant diff hunks, and a request to separate problems the change introduced from older ones;
- anything the user asked it to focus on;
- a request to use its own output format.

Give it facts, not your suspicions or expected findings: its value is an independent view. Wait for its report, and never guess at the result.

## 3. Check the findings

Open the cited lines of every Critical, High and Suspected finding, and of any other that looks doubtful. Then:

- keep it if the code supports it;
- change the severity if the scenario is less or more serious than stated, and say so;
- drop it if the code, a caller or an existing test contradicts it, and record why;
- leave it as Suspected if reading can't settle it.

Merge findings with one root cause. If an area in scope wasn't covered, send the subagent one follow-up for that area.

## 4. Prioritise

| Priority | Use for |
| --- | --- |
| P0: fix now | Confirmed Critical findings |
| P1: fix next | Confirmed High findings |
| P2: plan | Medium findings, and Suspected Critical or High ones, whose first action is to confirm them |
| P3: optional | Low findings |

Within a priority, put wrong results before missing tests, and small fixes before large ones.

## 5. Report

```
# Recruitment review: <scope> at <commit>

<Two or three sentences: overall verdict, number of findings by priority, the most important action.>

## Recommendations

### P0-1 <Action to take>
- Severity / status:
- Location: path:line
- Why it matters: the scenario and its effect on a recommendation
- Action: the change, any version constant to bump, and the test to add

## Test gaps
| Behaviour | Missing test | Suggested file |

## Dropped or changed findings
<What the subagent reported, and why you disagree. "None" if none.>

## Not verified
<What reading alone couldn't settle, and the command or check that would. Mark any that need approval for live calls or database access.>
```

Leave out empty priorities. If there are no findings, say so plainly and list what was reviewed.

Finish by offering to implement specific recommendations. Don't start without the user's go-ahead.
