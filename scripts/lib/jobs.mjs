import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STATE_ROOT = path.join(os.homedir(), ".cache", "neon-review");

export function nowIso() {
  return new Date().toISOString();
}

export function getRepoStateDir(repoRoot) {
  const base = path.basename(repoRoot).replace(/[^a-zA-Z0-9._-]+/g, "-") || "repo";
  const hash = crypto.createHash("sha256").update(repoRoot).digest("hex").slice(0, 12);
  const dir = path.join(STATE_ROOT, `${base}-${hash}`);
  fs.mkdirSync(path.join(dir, "jobs"), { recursive: true });
  return dir;
}

export function generateJobId(prefix = "review") {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `${prefix}-${stamp}-${rand}`;
}

export function getJobPath(repoRoot, jobId) {
  return path.join(getRepoStateDir(repoRoot), "jobs", `${jobId}.json`);
}

export function getJobLogPath(repoRoot, jobId) {
  return path.join(getRepoStateDir(repoRoot), "jobs", `${jobId}.log`);
}

export function getJobContextPath(repoRoot, jobId) {
  return path.join(getRepoStateDir(repoRoot), "jobs", `${jobId}.context.md`);
}

export function writeJob(repoRoot, job) {
  const filePath = getJobPath(repoRoot, job.id);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(job, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
  return job;
}

export function readJob(repoRoot, jobId) {
  const filePath = getJobPath(repoRoot, jobId);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
}

export function reconcileJob(repoRoot, job) {
  if (!job) {
    return null;
  }
  if ((job.status === "queued" || job.status === "running") && job.pid && !isProcessAlive(job.pid)) {
    const updated = {
      ...job,
      status: "failed",
      finishedAt: job.finishedAt || nowIso(),
      errorMessage: job.errorMessage || "Background worker exited unexpectedly before writing final result."
    };
    writeJob(repoRoot, updated);
    return updated;
  }
  return job;
}

export function listJobs(repoRoot) {
  const jobsDir = path.join(getRepoStateDir(repoRoot), "jobs");
  if (!fs.existsSync(jobsDir)) {
    return [];
  }

  const jobs = [];
  for (const entry of fs.readdirSync(jobsDir)) {
    if (!entry.endsWith(".json")) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(jobsDir, entry), "utf8"));
      jobs.push(reconcileJob(repoRoot, parsed));
    } catch {
      // Ignore corrupt job files.
    }
  }

  return jobs.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export function formatDuration(startIso, endIso = nowIso()) {
  if (!startIso) {
    return "";
  }
  const ms = Math.max(0, Date.parse(endIso) - Date.parse(startIso));
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

export function cancelJobProcess(job) {
  if (!job?.pid || !isProcessAlive(job.pid)) {
    return false;
  }
  try {
    process.kill(-job.pid, "SIGTERM");
    return true;
  } catch {
    try {
      process.kill(job.pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  }
}
