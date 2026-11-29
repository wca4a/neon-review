#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { normalizeArgv, parseArgs } from "./lib/args.mjs";
import {
  checkAgySetup,
  extractReviewPayload,
  normalizeEffort,
  normalizeModel,
  resolveAgyBinary,
  runAgyReview
} from "./lib/agy.mjs";
import { collectReviewContext, ensureGitRepository, resolveReviewTarget } from "./lib/git.mjs";
import {
  cancelJobProcess,
  generateJobId,
  getJobContextPath,
  getJobLogPath,
  listJobs,
  nowIso,
  readJob,
  reconcileJob,
  writeJob
} from "./lib/jobs.mjs";
import {
  renderCancelReport,
  renderReviewResult,
  renderSetupReport,
  renderStatusReport
} from "./lib/render.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(SCRIPT_PATH), "..");
const SCHEMA_PATH = path.join(ROOT_DIR, "schemas", "review-output.schema.json");
const READONLY_SETTINGS_PATH = path.join(ROOT_DIR, "schemas", "readonly-settings.json");
const MAX_INLINE_CONTEXT_BYTES = 64 * 1024;

function printUsage() {
  console.log(
    [
      "Usage:",
      "  node neon-companion.mjs setup [--model <id>] [--json]",
      "  node neon-companion.mjs review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--model <id>] [--effort <low|medium|high|xhigh|max>] [--timeout <duration>] [--json] [--cwd <dir>] [focus ...]",
      "  node neon-companion.mjs adversarial-review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--model <id>] [--effort <low|medium|high|xhigh|max>] [--timeout <duration>] [--json] [--cwd <dir>] [focus ...]",
      "  node neon-companion.mjs status [job-id] [--json] [--cwd <dir>]",
      "  node neon-companion.mjs result [job-id] [--json] [--cwd <dir>]",
      "  node neon-companion.mjs cancel [job-id] [--json] [--cwd <dir>]"
    ].join("\n")
  );
}

function loadPromptTemplate(name) {
  return fs.readFileSync(path.join(ROOT_DIR, "prompts", `${name}.md`), "utf8");
}

function interpolateTemplate(template, variables) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : ""
  );
}

function resolveCwd(options) {
  return options.cwd ? path.resolve(process.cwd(), options.cwd) : process.cwd();
}

function output(payload, rendered, asJson) {
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    process.stdout.write(rendered.endsWith("\n") ? rendered : `${rendered}\n`);
  }
}

function checkBinaryVersion(cmd, args = ["--version"]) {
  const result = spawnSync(cmd, args, { encoding: "utf8", timeout: 10000 });
  if (result.error || result.status !== 0) {
    return "not installed";
  }
  return (result.stdout || result.stderr || "").trim().split("\n")[0] || "installed";
}

function handleSetup(argv) {
  const { options } = parseArgs(normalizeArgv(argv), {
    valueFlags: ["model", "cwd"],
    booleanFlags: ["json"],
    aliasMap: { C: "cwd", m: "model" }
  });

  const cwd = resolveCwd(options);
  const model = normalizeModel(options.model);
  const nodeVersion = process.version;
  const gitVersion = checkBinaryVersion("git", ["--version"]);
  const agy = checkAgySetup(cwd, model);

  const nextSteps = [];
  if (!agy.available) {
    nextSteps.push("Install Antigravity CLI: `curl -fsSL https://antigravity.google/cli/install.sh | bash`");
    nextSteps.push("Open a new shell (or add `agy` to your PATH), then run `agy` once to sign in with your Google Account.");
  } else if (!agy.authenticated) {
    nextSteps.push("Run `agy` interactively once in your terminal to complete Google Account sign-in.");
  } else if (!agy.modelAvailable) {
    nextSteps.push(`Run \`agy models\` to verify the exact model ID for your account tier, or override with \`--model <id>\` / \`NEON_REVIEW_MODEL\`.`);
  }

  const report = {
    ready: gitVersion !== "not installed" && agy.available && agy.authenticated,
    node: nodeVersion,
    git: gitVersion,
    model,
    agy,
    nextSteps
  };

  output(report, renderSetupReport(report), Boolean(options.json));
  if (!report.ready) {
    process.exitCode = 1;
  }
}

async function executeJob(repoRoot, job) {
  const logFile = job.logFile || getJobLogPath(repoRoot, job.id);
  const startedJob = writeJob(repoRoot, {
    ...job,
    status: "running",
    pid: process.pid,
    startedAt: nowIso(),
    logFile
  });

  try {
    const addDirs = startedJob.contextFile ? [path.dirname(startedJob.contextFile)] : [];
    const run = await runAgyReview({
      cwd: repoRoot,
      model: startedJob.model,
      effort: startedJob.effort,
      schemaPath: SCHEMA_PATH,
      settingsPath: READONLY_SETTINGS_PATH,
      addDirs,
      promptText: startedJob.promptText,
      timeout: startedJob.timeout,
      logFile
    });

    if (startedJob.contextFile) {
      try {
        fs.rmSync(startedJob.contextFile, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }

    const extracted = extractReviewPayload(run.stdout);
    const rendered = renderReviewResult(extracted, {
      reviewLabel: startedJob.reviewLabel,
      model: startedJob.model,
      effort: startedJob.effort,
      targetLabel: startedJob.targetLabel,
      focus: startedJob.focus,
      stderr: run.stderr
    });

    const succeeded = run.status === 0 && Boolean(extracted.parsed);
    const finalJob = {
      id: startedJob.id,
      kind: startedJob.kind,
      reviewLabel: startedJob.reviewLabel,
      status: succeeded ? "completed" : "failed",
      model: startedJob.model,
      effort: startedJob.effort,
      targetLabel: startedJob.targetLabel,
      focus: startedJob.focus,
      createdAt: startedJob.createdAt,
      startedAt: startedJob.startedAt,
      finishedAt: nowIso(),
      logFile,
      exitCode: run.status,
      conversationId: extracted.envelope?.conversation_id ?? null,
      usage: extracted.envelope?.usage ?? null,
      parsed: extracted.parsed,
      parseError: extracted.parseError,
      errorMessage: succeeded
        ? null
        : (run.stderr || extracted.parseError || `agy exited with status ${run.status}`).trim(),
      rendered
    };

    writeJob(repoRoot, finalJob);
    return finalJob;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failedJob = {
      id: startedJob.id,
      kind: startedJob.kind,
      reviewLabel: startedJob.reviewLabel,
      status: "failed",
      model: startedJob.model,
      effort: startedJob.effort,
      targetLabel: startedJob.targetLabel,
      focus: startedJob.focus,
      createdAt: startedJob.createdAt,
      startedAt: startedJob.startedAt,
      finishedAt: nowIso(),
      logFile,
      errorMessage: message,
      rendered: `# Neon ${startedJob.reviewLabel}\n\nReview failed: ${message}\n`
    };
    writeJob(repoRoot, failedJob);
    return failedJob;
  }
}

async function handleReview(kind, argv) {
  const { options, positionals } = parseArgs(normalizeArgv(argv), {
    valueFlags: ["base", "scope", "model", "effort", "timeout", "cwd"],
    booleanFlags: ["wait", "background", "json"],
    aliasMap: { C: "cwd", m: "model", e: "effort", b: "base" }
  });

  if (options.wait && options.background) {
    throw new Error("Pass either --wait or --background, not both.");
  }

  const cwd = resolveCwd(options);
  const repoRoot = ensureGitRepository(cwd);
  const model = normalizeModel(options.model);
  const effort = normalizeEffort(options.effort);
  const target = resolveReviewTarget(repoRoot, {
    base: options.base,
    scope: options.scope
  });

  const context = collectReviewContext(repoRoot, target);
  const isAdversarial = kind === "adversarial-review";
  const reviewLabel = isAdversarial ? "Adversarial Review" : "Code Review";
  const focus = positionals.join(" ").trim();

  if (!context.hasChanges) {
    const emptyPayload = {
      status: "empty",
      kind,
      model,
      effort,
      targetLabel: target.label,
      message: `Nothing to review for ${target.label}.`
    };
    output(
      emptyPayload,
      `# Neon ${reviewLabel}\n\nTarget: ${target.label}\n\nNothing to review — no changes found for this target.\n`,
      Boolean(options.json)
    );
    return;
  }

  if (!resolveAgyBinary()) {
    throw new Error(
      "Antigravity CLI (`agy`) is not installed or not on PATH. Run `node neon-companion.mjs setup` for installation steps."
    );
  }

  const jobId = generateJobId(isAdversarial ? "adv" : "rev");
  const logFile = getJobLogPath(repoRoot, jobId);

  const contextBody = [
    `Repository root: ${repoRoot}`,
    `Branch: ${context.branch}`,
    `Target: ${target.label}`,
    `Summary: ${context.summary}`,
    "",
    context.content
  ].join("\n");

  let contextFile = null;
  let contextSection;
  if (Buffer.byteLength(contextBody, "utf8") <= MAX_INLINE_CONTEXT_BYTES) {
    contextSection = ["<repository_context>", contextBody, "</repository_context>"].join("\n");
  } else {
    contextFile = getJobContextPath(repoRoot, jobId);
    fs.writeFileSync(contextFile, contextBody, "utf8");
    contextSection = [
      "<repository_context>",
      `Repository root: ${repoRoot}`,
      `Branch: ${context.branch}`,
      `Target: ${target.label}`,
      `Summary: ${context.summary}`,
      "",
      `The full collected diff and untracked files (${Buffer.byteLength(contextBody, "utf8")} bytes) were written to:`,
      contextFile,
      "Read that file using your file-reading tool, and inspect any surrounding repository files directly as needed.",
      "</repository_context>"
    ].join("\n");
  }

  const templateName = isAdversarial ? "adversarial-review" : "review";
  const basePrompt = interpolateTemplate(loadPromptTemplate(templateName), {
    TARGET_LABEL: target.label,
    BRANCH_NAME: context.branch,
    CHANGE_SUMMARY: context.summary,
    USER_FOCUS: focus || "None provided — evaluate all material risks in this change."
  });
  const promptText = `${basePrompt.trimEnd()}\n\n${contextSection}\n`;

  const initialJob = {
    id: jobId,
    kind,
    reviewLabel,
    status: "queued",
    model,
    effort,
    targetLabel: target.label,
    focus: focus || null,
    changedFileCount: context.changedFileCount,
    createdAt: nowIso(),
    logFile,
    contextFile,
    timeout: options.timeout || null,
    promptText
  };

  writeJob(repoRoot, initialJob);

  if (options.background) {
    const child = spawn(
      process.execPath,
      [SCRIPT_PATH, "_run-job", jobId, "--cwd", repoRoot],
      {
        cwd: repoRoot,
        detached: true,
        stdio: "ignore",
        env: process.env
      }
    );

    writeJob(repoRoot, {
      ...initialJob,
      pid: child.pid
    });
    child.unref();

    const bgPayload = {
      status: "queued",
      jobId,
      pid: child.pid,
      kind,
      model,
      effort,
      targetLabel: target.label,
      logFile
    };
    const rendered = [
      `# Neon ${reviewLabel} Started`,
      "",
      `- Job ID: ${jobId}`,
      `- Model: ${model} (effort: ${effort})`,
      `- Target: ${target.label} (${context.changedFileCount} file(s))`,
      `- Check status: \`node "${SCRIPT_PATH}" status ${jobId}\``,
      `- Fetch result: \`node "${SCRIPT_PATH}" result ${jobId}\``,
      `- Cancel: \`node "${SCRIPT_PATH}" cancel ${jobId}\``
    ].join("\n");

    output(bgPayload, rendered, Boolean(options.json));
    return;
  }

  const finished = await executeJob(repoRoot, initialJob);
  output(finished, finished.rendered, Boolean(options.json));
  if (finished.status !== "completed") {
    process.exitCode = 1;
  }
}

async function handleRunJob(argv) {
  const { options, positionals } = parseArgs(argv, {
    valueFlags: ["cwd"],
    aliasMap: { C: "cwd" }
  });
  const jobId = positionals[0];
  if (!jobId) {
    throw new Error("Missing job ID for _run-job.");
  }
  const repoRoot = ensureGitRepository(resolveCwd(options));
  const job = readJob(repoRoot, jobId);
  if (!job) {
    throw new Error(`Job "${jobId}" not found.`);
  }
  await executeJob(repoRoot, job);
}

function handleStatus(argv) {
  const { options, positionals } = parseArgs(normalizeArgv(argv), {
    valueFlags: ["cwd"],
    booleanFlags: ["json"],
    aliasMap: { C: "cwd" }
  });
  const repoRoot = ensureGitRepository(resolveCwd(options));
  const jobId = positionals[0];

  if (jobId) {
    const job = reconcileJob(repoRoot, readJob(repoRoot, jobId));
    if (!job) {
      throw new Error(`No Neon review job found with ID "${jobId}".`);
    }
    output(job, renderStatusReport([], job), Boolean(options.json));
    return;
  }

  const jobs = listJobs(repoRoot);
  output({ jobs }, renderStatusReport(jobs), Boolean(options.json));
}

function handleResult(argv) {
  const { options, positionals } = parseArgs(normalizeArgv(argv), {
    valueFlags: ["cwd"],
    booleanFlags: ["json"],
    aliasMap: { C: "cwd" }
  });
  const repoRoot = ensureGitRepository(resolveCwd(options));
  const jobId = positionals[0];

  let job;
  if (jobId) {
    job = reconcileJob(repoRoot, readJob(repoRoot, jobId));
    if (!job) {
      throw new Error(`No Neon review job found with ID "${jobId}".`);
    }
  } else {
    const jobs = listJobs(repoRoot);
    job = jobs.find((entry) => entry.status === "completed" || entry.status === "failed") || jobs[0];
    if (!job) {
      throw new Error("No Neon review jobs found for this repository.");
    }
  }

  if (job.status === "queued" || job.status === "running") {
    output(job, renderStatusReport([], job), Boolean(options.json));
    return;
  }

  const rendered =
    job.rendered ||
    `# Neon ${job.reviewLabel || "Review"}\n\nJob ${job.id} finished with status "${job.status}".\n${job.errorMessage || ""}\n`;

  output(job, rendered, Boolean(options.json));
  if (job.status !== "completed") {
    process.exitCode = 1;
  }
}

function handleCancel(argv) {
  const { options, positionals } = parseArgs(normalizeArgv(argv), {
    valueFlags: ["cwd"],
    booleanFlags: ["json"],
    aliasMap: { C: "cwd" }
  });
  const repoRoot = ensureGitRepository(resolveCwd(options));
  const jobId = positionals[0];

  let job;
  if (jobId) {
    job = reconcileJob(repoRoot, readJob(repoRoot, jobId));
  } else {
    job = listJobs(repoRoot).find((entry) => entry.status === "running" || entry.status === "queued");
  }

  if (!job) {
    throw new Error(jobId ? `No job found with ID "${jobId}".` : "No active Neon review job to cancel.");
  }

  if (job.status !== "running" && job.status !== "queued") {
    throw new Error(`Job ${job.id} is already ${job.status}.`);
  }

  cancelJobProcess(job);
  const cancelled = writeJob(repoRoot, {
    ...job,
    status: "cancelled",
    finishedAt: nowIso(),
    errorMessage: "Cancelled by user."
  });

  output(cancelled, renderCancelReport(cancelled), Boolean(options.json));
}

async function main() {
  const [rawSubcommand, ...rest] = process.argv.slice(2);
  if (!rawSubcommand || rawSubcommand === "-h" || rawSubcommand === "--help" || rawSubcommand === "help") {
    printUsage();
    return;
  }

  const subcommand = rawSubcommand.toLowerCase();
  if (subcommand === "setup") {
    handleSetup(rest);
  } else if (subcommand === "review") {
    await handleReview("review", rest);
  } else if (subcommand === "adversarial-review" || subcommand === "adversarial") {
    await handleReview("adversarial-review", rest);
  } else if (subcommand === "status") {
    handleStatus(rest);
  } else if (subcommand === "result") {
    handleResult(rest);
  } else if (subcommand === "cancel") {
    handleCancel(rest);
  } else if (subcommand === "_run-job") {
    await handleRunJob(rest);
  } else {
    throw new Error(`Unknown subcommand "${rawSubcommand}". Run with --help for usage.`);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = 1;
});
