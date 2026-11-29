---
name: neon-review
description: Run an independent, read-only code review or adversarial design review using Gemini 4 Neon via the Antigravity CLI (`agy`). Use when the user asks for a Neon review, second opinion from Gemini/Neon, adversarial review by Neon, checking Neon review status/results, or setting up Neon as a reviewer in Claude Code or Codex.
user-invocable: true
argument-hint: "[review|adversarial|setup|status|result|cancel] [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--effort low|medium|high|xhigh|max] [focus ...]"
---

# Neon Reviewer (`gemini-4-neon` via `agy`)

Run an independent, read-only code review or challenge-oriented adversarial review using **Gemini 4 Neon** through the companion script in this skill directory (`scripts/neon-companion.mjs`), typically installed at:

```bash
~/.agents/skills/neon-review/scripts/neon-companion.mjs
```

*(If this skill was installed directly under `~/.claude/skills/neon-review` or `~/.codex/skills/neon-review`, use `<skill-dir>/scripts/neon-companion.mjs`.)*

Because this delegates to a separate model family and process (`agy --mode plan --model gemini-4-neon`), it provides an independent second opinion rather than reviewing your own changes in the same context.

---

## Core Guardrails (STRICT)

1. **Review-only**: NEVER edit files, apply patches, or auto-fix issues during or after running this skill.
2. **No substitute reviews**: If `agy` is not installed, not authenticated, or fails, report the exact setup/error output and STOP. Do **NOT** fall back to writing your own review in place of Neon.
3. **Verbatim handoff**: Return the companion script's rendered output verbatim (preserving verdict, summary, severity-ordered findings, file paths, line numbers, confidence scores, and evidence boundaries). Do not paraphrase or dilute findings.
4. **Stop and ask before fixing**: After presenting Neon's findings, STOP and explicitly ask the user which findings (if any) they want fixed before touching any file.

---

## Subcommands & Intent Mapping

Map the user's request or slash-command arguments to the companion script:

| User intent / first argument | Companion subcommand |
| --- | --- |
| Default / `review` / "review my changes with neon" | `review` |
| `adversarial` / `adversarial-review` / "challenge my approach" / "stress test" | `adversarial-review` |
| `setup` / "check neon setup" / auth/install issues | `setup` |
| `status [job-id]` / "check neon review status" | `status` |
| `result [job-id]` / "show neon review result" | `result` |
| `cancel [job-id]` / "cancel neon review" | `cancel` |

Supported flags for `review` and `adversarial-review`:
- `--wait` or `--background` — foreground vs detached background execution
- `--base <ref>` — review branch commits since `<ref>` (e.g. `--base main`)
- `--scope auto|working-tree|branch` — target selection (`auto` prefers dirty working tree, otherwise diffs branch against default branch)
- `--model <id>` — defaults to `gemini-4-neon` (aliases: `neon`, `carbon`, `hydrogen`, `argon`; env: `NEON_REVIEW_MODEL`)
- `--effort <low|medium|high|xhigh|max>` — defaults to `high` (env: `NEON_REVIEW_EFFORT`)
- `--timeout <duration>` — optional `agy --print-timeout` (e.g. `5m`)
- Trailing text — optional focus instructions passed directly to Neon (e.g. `focus on auth and race conditions`)

---

## Execution Mode: Foreground (`--wait`) vs Background (`--background`)

For `review` and `adversarial-review`:

1. If the user explicitly passed `--wait` or `--background` (or explicitly asked to wait vs run in background), follow that choice directly without asking.
2. Otherwise, quickly estimate the change size first:
   - For working-tree / `auto` scope: run `git status --short --untracked-files=all`, `git diff --shortstat --cached`, and `git diff --shortstat`.
   - For explicit `--base <ref>` or `--scope branch`: run `git diff --shortstat <base>...HEAD`.
   - Treat untracked files as reviewable changes even when `git diff --shortstat` is empty.
   - If the change is small (roughly 1–3 files and modest diff), recommend **waiting in the foreground** (`--wait`).
   - For larger multi-file or branch-wide changes, recommend **running in the background** (`--background`).
   - Ask the user once whether to wait or run in the background (or proceed in the foreground if running in a non-interactive environment where asking isn't possible).

---

## Running the Companion Script

### Setup check
```bash
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs setup
```
If setup reports `agy` is missing or not authenticated, return the report verbatim and direct the user to run the printed install/login commands in their terminal. Do not improvise alternative auth flows.

### Standard review
```bash
# Foreground
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs review --wait [other flags / focus]

# Background (works identically in both Claude Code and Codex)
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs review --background [other flags / focus]
```

### Adversarial review
```bash
# Foreground
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs adversarial-review --wait [other flags / focus]

# Background
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs adversarial-review --background [other flags / focus]
```

### Background job management
```bash
# List active and recent Neon review jobs for this repo (or inspect one job)
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs status [job-id]

# Fetch rendered review output for the latest finished job (or a specific job)
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs result [job-id]

# Cancel an active background review
node ~/.agents/skills/neon-review/scripts/neon-companion.mjs cancel [job-id]
```

---

## Result Presentation

- **Foreground run**: Output the script's stdout verbatim. Do not add preambles that alter or soften findings. After the verbatim output, stop and ask which findings (if any) the user wants addressed.
- **Background run**: Output the script's confirmation (including Job ID) and remind the user they can check progress with `status` and retrieve findings with `result`.
- **Errors / malformed output**: Surface the script's exact error and stderr lines and stop without guessing.
