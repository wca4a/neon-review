# neon-review

An agent skill for **Claude Code** and **OpenAI Codex** that invokes **Gemini 4 Neon** (`gemini-4-neon`) via the [Google Antigravity CLI (`agy`)](https://antigravity.google/docs) as an independent, read-only code reviewer—inspired by [`openai/codex-plugin-cc`](https://github.com/openai/codex-plugin-cc).

## Why?

When an agent reviews its own code inside the same conversation and model family, it tends to agree with its own assumptions. `neon-review` delegates reviews to a separate model family and fresh process running in Antigravity's read-only **Plan Mode** (`--mode plan`), enforcing a strict JSON schema so findings come back grounded, severity-sorted, and actionable.

## Features

- **Standard Code Review (`review`)** — Catches correctness bugs, regressions, edge cases, security issues, and concurrency hazards without style nitpicks.
- **Adversarial Review (`adversarial-review`)** — Skeptical, challenge-oriented review that probes design choices, hidden assumptions, and failure paths under stress.
- **Read-Only Repo Inspection** — Inlines small/medium git diffs directly in the prompt and offloads large diffs (>64 KB) to a context file with `--add-dir`, while running Neon in Antigravity's read-only Plan Mode (`--mode plan --sandbox`) with session-only read-only permissions (`--settings`) that allow arbitrary read-only inspection commands while denying writes and mutating operations.
- **Foreground & Background Execution** — Works identically in Claude Code and Codex with `--wait`, `--background`, `status`, `result`, and `cancel`.
- **Strict Review-Only Contract** — Enforces verbatim findings presentation and stops to ask before any fixes are applied.

## Prerequisites

1. **Node.js 18+** and **Git**
2. **Google Antigravity CLI (`agy`)** authenticated with an account that has access to `gemini-4-neon`:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy          # sign in with your Google account
agy models   # confirm gemini-4-neon is listed
```

## Installation

### Option 1: Using `skills` CLI

```bash
npx skills add wca4a/neon-review
```

### Option 2: Manual install (shared by Claude Code and Codex)

```bash
git clone https://github.com/wca4a/neon-review.git ~/.agents/skills/neon-review

mkdir -p ~/.claude/skills ~/.codex/skills
ln -sfn ../../.agents/skills/neon-review ~/.claude/skills/neon-review
ln -sfn ../../.agents/skills/neon-review ~/.codex/skills/neon-review
```

Verify your environment:

```bash
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs setup
```

## Usage

### In Claude Code

```text
/neon-review
/neon-review --wait
/neon-review adversarial --base main focus on auth and race conditions
/neon-review --background
/neon-review status
/neon-review result
/neon-review cancel
```

### In OpenAI Codex

Ask naturally or reference `$neon-review`:

```text
use $neon-review to review my uncommitted changes
run an adversarial neon-review against main focusing on data integrity
check neon-review status
show the latest neon-review result
```

### Direct CLI

```bash
# Check installation & authentication
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs setup

# Standard review (auto-detects dirty working tree or branch diff vs default branch)
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs review --wait

# Adversarial review against a specific base branch with custom focus
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs adversarial-review --wait --base main --effort xhigh "focus on auth and partial failures"

# Detached background review + job control
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs review --background
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs status
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs result
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs cancel
```

## Configuration

| Flag | Env Var | Default | Notes |
| --- | --- | --- | --- |
| `--model <id>` | `NEON_REVIEW_MODEL` | `gemini-4-neon` | Aliases: `neon`, `carbon`, `hydrogen`, `argon` |
| `--effort <level>` | `NEON_REVIEW_EFFORT` | `high` | `low`, `medium`, `high`, `xhigh`, `max` |
| `--base <ref>` | — | auto-detected | Compare branch against `<ref>` |
| `--scope <mode>` | — | `auto` | `auto`, `working-tree`, or `branch` |
| `--timeout <dur>` | — | none | Passed to `agy --print-timeout` (e.g. `5m`) |
| — | `NEON_REVIEW_AGY_BIN` | auto-detected | Explicit path to the `agy` binary |

## Repository Layout

```text
.
├── SKILL.md                           # Cross-agent skill definition (Claude Code + Codex)
├── prompts/
│   ├── review.md                      # Standard code review prompt
│   └── adversarial-review.md          # Challenge-oriented adversarial review prompt
├── schemas/
│   ├── readonly-settings.json         # Session-only read-only permissions for headless agy
│   └── review-output.schema.json      # Enforced JSON output schema
└── scripts/
    ├── neon-companion.mjs             # CLI entrypoint & background worker
    └── lib/
        ├── agy.mjs                    # agy discovery, invocation & JSON envelope parsing
        ├── args.mjs                   # Argument parser
        ├── git.mjs                    # Git target resolution & bounded diff collection
        ├── jobs.mjs                   # Background job state & process control
        └── render.mjs                 # Severity-sorted markdown renderer
```

## License

MIT — see [LICENSE](LICENSE).
