import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MAX_UNTRACKED_BYTES = 24 * 1024;
const MAX_TOTAL_CONTEXT_BYTES = 240 * 1024;

function isProbablyText(buffer) {
  const sampleLength = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLength; i += 1) {
    if (buffer[i] === 0) {
      return false;
    }
  }
  return true;
}

function runGit(cwd, args) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });
}

function runGitChecked(cwd, args) {
  const result = runGit(cwd, args);
  if (result.error) {
    if (result.error.code === "ENOENT") {
      throw new Error("git is not installed. Install Git and retry.");
    }
    throw result.error;
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    throw new Error(stderr || `git ${args.join(" ")} failed with exit code ${result.status}`);
  }
  return result;
}

export function ensureGitRepository(cwd) {
  const result = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (result.error && result.error.code === "ENOENT") {
    throw new Error("git is not installed. Install Git and retry.");
  }
  if (result.status !== 0) {
    throw new Error("This command must run inside a Git repository.");
  }
  return result.stdout.trim();
}

export function getRepoRoot(cwd) {
  return runGitChecked(cwd, ["rev-parse", "--show-toplevel"]).stdout.trim();
}

export function getCurrentBranch(cwd) {
  return runGitChecked(cwd, ["branch", "--show-current"]).stdout.trim() || "HEAD";
}

export function detectDefaultBranch(cwd) {
  const symbolic = runGit(cwd, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (symbolic.status === 0) {
    const remoteHead = symbolic.stdout.trim();
    if (remoteHead.startsWith("refs/remotes/origin/")) {
      return remoteHead.replace("refs/remotes/origin/", "");
    }
  }

  for (const candidate of ["main", "master", "trunk"]) {
    const local = runGit(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`]);
    if (local.status === 0) {
      return candidate;
    }
    const remote = runGit(cwd, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${candidate}`]);
    if (remote.status === 0) {
      return `origin/${candidate}`;
    }
  }

  throw new Error(
    "Unable to detect the repository default branch. Pass --base <ref> or use --scope working-tree."
  );
}

export function getWorkingTreeState(cwd) {
  const staged = runGitChecked(cwd, ["diff", "--cached", "--name-only"])
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
  const unstaged = runGitChecked(cwd, ["diff", "--name-only"])
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
  const untracked = runGitChecked(cwd, ["ls-files", "--others", "--exclude-standard"])
    .stdout.trim()
    .split("\n")
    .filter(Boolean);

  return {
    staged,
    unstaged,
    untracked,
    isDirty: staged.length > 0 || unstaged.length > 0 || untracked.length > 0
  };
}

export function resolveReviewTarget(cwd, options = {}) {
  const repoRoot = ensureGitRepository(cwd);
  const requestedScope = options.scope ?? "auto";
  const baseRef = options.base ?? null;
  const state = getWorkingTreeState(repoRoot);
  const supportedScopes = new Set(["auto", "working-tree", "branch"]);

  if (baseRef) {
    return {
      mode: "branch",
      label: `branch diff against ${baseRef}`,
      baseRef,
      explicit: true
    };
  }

  if (!supportedScopes.has(requestedScope)) {
    throw new Error(
      `Unsupported review scope "${requestedScope}". Use one of: auto, working-tree, branch, or pass --base <ref>.`
    );
  }

  if (requestedScope === "working-tree") {
    return {
      mode: "working-tree",
      label: "working tree diff",
      explicit: true
    };
  }

  if (requestedScope === "branch") {
    const detectedBase = detectDefaultBranch(repoRoot);
    return {
      mode: "branch",
      label: `branch diff against ${detectedBase}`,
      baseRef: detectedBase,
      explicit: true
    };
  }

  if (state.isDirty) {
    return {
      mode: "working-tree",
      label: "working tree diff",
      explicit: false
    };
  }

  const detectedBase = detectDefaultBranch(repoRoot);
  return {
    mode: "branch",
    label: `branch diff against ${detectedBase}`,
    baseRef: detectedBase,
    explicit: false
  };
}

function formatSection(title, body) {
  return [`## ${title}`, "", body && body.trim() ? body.trim() : "(none)", ""].join("\n");
}

function formatUntrackedFile(cwd, relativePath) {
  const absolutePath = path.join(cwd, relativePath);
  let stat;
  try {
    stat = fs.statSync(absolutePath);
  } catch {
    return `### ${relativePath}\n(skipped: unreadable file)`;
  }

  if (!stat.isFile()) {
    return `### ${relativePath}\n(skipped: not a regular file)`;
  }

  if (stat.size > MAX_UNTRACKED_BYTES) {
    return `### ${relativePath}\n(skipped: ${stat.size} bytes exceeds ${MAX_UNTRACKED_BYTES} byte inline limit — inspect directly in repository)`;
  }

  const buffer = fs.readFileSync(absolutePath);
  if (!isProbablyText(buffer)) {
    return `### ${relativePath}\n(skipped: binary file)`;
  }

  return [`### ${relativePath}`, "```", buffer.toString("utf8").trimEnd(), "```"].join("\n");
}

function truncateContextIfNeeded(content) {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= MAX_TOTAL_CONTEXT_BYTES) {
    return { content, truncated: false, byteLength: bytes };
  }

  const slice = Buffer.from(content, "utf8").subarray(0, MAX_TOTAL_CONTEXT_BYTES).toString("utf8");
  const notice = [
    "",
    `[TRUNCATED: diff context exceeded ${MAX_TOTAL_CONTEXT_BYTES} bytes (${bytes} bytes total).`,
    "Use your read-only repository tools (git diff / file reads) to inspect the remaining files and surrounding callers directly.]"
  ].join("\n");

  return {
    content: `${slice}\n${notice}`,
    truncated: true,
    byteLength: bytes
  };
}

function collectWorkingTreeContext(repoRoot, state) {
  const status = runGitChecked(repoRoot, ["status", "--short", "--untracked-files=all"]).stdout.trim();
  const stagedDiff = runGitChecked(repoRoot, [
    "diff",
    "--cached",
    "--binary",
    "--no-ext-diff",
    "--submodule=diff"
  ]).stdout;
  const unstagedDiff = runGitChecked(repoRoot, [
    "diff",
    "--binary",
    "--no-ext-diff",
    "--submodule=diff"
  ]).stdout;
  const untrackedBody = state.untracked.map((file) => formatUntrackedFile(repoRoot, file)).join("\n\n");

  const hasChanges =
    state.staged.length > 0 ||
    state.unstaged.length > 0 ||
    state.untracked.length > 0 ||
    Boolean(stagedDiff.trim()) ||
    Boolean(unstagedDiff.trim());

  const rawContent = [
    formatSection("Git Status", status),
    formatSection("Staged Diff", stagedDiff),
    formatSection("Unstaged Diff", unstagedDiff),
    formatSection("Untracked Files", untrackedBody)
  ].join("\n");

  const bounded = truncateContextIfNeeded(rawContent);
  const changedFileCount = new Set([...state.staged, ...state.unstaged, ...state.untracked]).size;

  return {
    mode: "working-tree",
    hasChanges,
    changedFileCount,
    summary: `Reviewing ${state.staged.length} staged, ${state.unstaged.length} unstaged, and ${state.untracked.length} untracked file(s).`,
    ...bounded
  };
}

function collectBranchContext(repoRoot, baseRef) {
  const mergeBase = runGitChecked(repoRoot, ["merge-base", "HEAD", baseRef]).stdout.trim();
  const commitRange = `${mergeBase}..HEAD`;
  const currentBranch = getCurrentBranch(repoRoot);
  const logOutput = runGitChecked(repoRoot, ["log", "--oneline", "--decorate", commitRange]).stdout.trim();
  const diffStat = runGitChecked(repoRoot, ["diff", "--stat", commitRange]).stdout.trim();
  const changedFiles = runGitChecked(repoRoot, ["diff", "--name-only", commitRange])
    .stdout.trim()
    .split("\n")
    .filter(Boolean);
  const diff = runGitChecked(repoRoot, [
    "diff",
    "--binary",
    "--no-ext-diff",
    "--submodule=diff",
    commitRange
  ]).stdout;

  const hasChanges = Boolean(logOutput) || Boolean(diff.trim());
  const rawContent = [
    formatSection("Commit Log", logOutput),
    formatSection("Diff Stat", diffStat),
    formatSection("Branch Diff", diff)
  ].join("\n");

  const bounded = truncateContextIfNeeded(rawContent);

  return {
    mode: "branch",
    baseRef,
    mergeBase,
    hasChanges,
    changedFileCount: changedFiles.length,
    summary: `Reviewing branch ${currentBranch} against ${baseRef} from merge-base ${mergeBase.slice(0, 10)}.`,
    ...bounded
  };
}

export function collectReviewContext(cwd, target) {
  const repoRoot = getRepoRoot(cwd);
  const state = getWorkingTreeState(repoRoot);
  const currentBranch = getCurrentBranch(repoRoot);
  const details =
    target.mode === "working-tree"
      ? collectWorkingTreeContext(repoRoot, state)
      : collectBranchContext(repoRoot, target.baseRef);

  return {
    cwd: repoRoot,
    repoRoot,
    branch: currentBranch,
    target,
    ...details
  };
}
