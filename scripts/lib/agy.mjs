import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MODEL = process.env.NEON_REVIEW_MODEL || "gemini-4-neon";
export const DEFAULT_EFFORT = process.env.NEON_REVIEW_EFFORT || "high";

export const MODEL_ALIASES = new Map([
  ["neon", "gemini-4-neon"],
  ["carbon", "gemini-4-carbon"],
  ["hydrogen", "gemini-4-hydrogen"],
  ["argon", "gemini-4-argon"]
]);

export const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

export function normalizeModel(model) {
  if (!model || !String(model).trim()) {
    return DEFAULT_MODEL;
  }
  const raw = String(model).trim();
  return MODEL_ALIASES.get(raw.toLowerCase()) ?? raw;
}

export function normalizeEffort(effort) {
  if (!effort || !String(effort).trim()) {
    return DEFAULT_EFFORT;
  }
  const normalized = String(effort).trim().toLowerCase();
  if (!VALID_EFFORTS.has(normalized)) {
    throw new Error(
      `Unsupported effort "${effort}". Use one of: low, medium, high, xhigh, max.`
    );
  }
  return normalized;
}

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveAgyBinary() {
  if (process.env.NEON_REVIEW_AGY_BIN) {
    const explicit = process.env.NEON_REVIEW_AGY_BIN;
    return isExecutableFile(explicit) ? explicit : null;
  }

  const which = spawnSync("which", ["agy"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }

  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "agy"),
    path.join(home, ".antigravity", "bin", "agy"),
    path.join(home, ".gemini", "antigravity", "bin", "agy"),
    path.join(home, "Library", "Application Support", "Antigravity", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy"
  ];

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function checkAgySetup(cwd, targetModel = DEFAULT_MODEL) {
  const binary = resolveAgyBinary();
  if (!binary) {
    return {
      available: false,
      binary: null,
      version: null,
      authenticated: false,
      modelAvailable: false,
      modelsDetail: "agy CLI not found on PATH or standard install locations."
    };
  }

  const versionResult = spawnSync(binary, ["--version"], {
    cwd,
    encoding: "utf8",
    timeout: 15000
  });
  const versionText = (versionResult.stdout || versionResult.stderr || "").trim().split("\n")[0] || "installed";

  const modelsResult = spawnSync(binary, ["models"], {
    cwd,
    encoding: "utf8",
    timeout: 20000
  });
  const modelsOutput = `${modelsResult.stdout || ""}\n${modelsResult.stderr || ""}`.trim();
  const authErrorPattern = /not (logged|signed) in|authenticate|login|unauthorized|unauthenticated/i;
  const authenticated = modelsResult.status === 0 && !authErrorPattern.test(modelsOutput);
  const modelAvailable = authenticated && modelsOutput.toLowerCase().includes(targetModel.toLowerCase());

  return {
    available: true,
    binary,
    version: versionText,
    authenticated,
    modelAvailable,
    modelsDetail: authenticated
      ? modelAvailable
        ? `${targetModel} is available via \`agy models\`.`
        : `Authenticated, but "${targetModel}" was not explicitly listed in \`agy models\` output.`
      : modelsOutput.split("\n").slice(0, 3).join(" | ") || "Run `agy` interactively once to sign in."
  };
}

function tryParseJson(text) {
  if (typeof text !== "string") {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try extracting a fenced JSON block or outermost JSON object.
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // continue
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function extractReviewPayload(rawStdout) {
  const trimmed = String(rawStdout ?? "").trim();
  if (!trimmed) {
    return {
      parsed: null,
      envelope: null,
      rawOutput: "",
      parseError: "agy exited without producing any stdout output."
    };
  }

  const top = tryParseJson(trimmed);
  if (!top || typeof top !== "object" || Array.isArray(top)) {
    return {
      parsed: null,
      envelope: null,
      rawOutput: trimmed,
      parseError: "Output was not valid JSON."
    };
  }

  // Case 1: agy --output-format json envelope with structured_output
  if (top.structured_output !== undefined && top.structured_output !== null) {
    const structured =
      typeof top.structured_output === "string"
        ? tryParseJson(top.structured_output)
        : top.structured_output;
    if (structured && typeof structured === "object" && !Array.isArray(structured)) {
      return {
        parsed: structured,
        envelope: top,
        rawOutput: typeof top.response === "string" ? top.response : trimmed,
        parseError: null
      };
    }
  }

  // Case 2: direct review JSON object
  if (typeof top.verdict === "string" && Array.isArray(top.findings)) {
    return {
      parsed: top,
      envelope: null,
      rawOutput: trimmed,
      parseError: null
    };
  }

  // Case 3: envelope whose response / result / output field holds JSON text
  for (const key of ["response", "result", "output", "text"]) {
    const candidate = top[key];
    if (typeof candidate === "string") {
      const inner = tryParseJson(candidate);
      if (inner && typeof inner === "object" && !Array.isArray(inner)) {
        return {
          parsed: inner,
          envelope: top,
          rawOutput: candidate,
          parseError: null
        };
      }
    } else if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      if (typeof candidate.verdict === "string") {
        return {
          parsed: candidate,
          envelope: top,
          rawOutput: trimmed,
          parseError: null
        };
      }
    }
  }

  return {
    parsed: null,
    envelope: top,
    rawOutput: typeof top.response === "string" ? top.response : trimmed,
    parseError: "JSON envelope did not contain a valid review payload under `structured_output` or `response`."
  };
}

export function buildAgyArgs({ model, effort, schemaPath, settingsPath, addDirs = [], promptText, timeout }) {
  const args = [
    "--model",
    model,
    "--effort",
    effort,
    "--mode",
    "plan",
    "--sandbox",
    "--output-format",
    "json",
    "--json-schema",
    schemaPath
  ];

  if (settingsPath) {
    args.push("--settings", settingsPath);
  }

  for (const dir of addDirs) {
    if (dir) {
      args.push("--add-dir", dir);
    }
  }

  if (timeout) {
    args.push("--print-timeout", String(timeout));
  }

  args.push("-p", promptText);
  return args;
}

export function runAgyReview({
  cwd,
  model,
  effort,
  schemaPath,
  settingsPath,
  addDirs = [],
  promptText,
  timeout,
  logFile
}) {
  const binary = resolveAgyBinary();
  if (!binary) {
    throw new Error(
      "Antigravity CLI (`agy`) is not installed or not on PATH. Install with `curl -fsSL https://antigravity.google/cli/install.sh | bash` and run `agy` to sign in."
    );
  }

  const args = buildAgyArgs({ model, effort, schemaPath, settingsPath, addDirs, promptText, timeout });

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env
    });

    let stdout = "";
    let stderr = "";

    const logStream = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      if (logStream) {
        logStream.write(text);
      }
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (logStream) {
        logStream.write(text);
      }
    });

    child.on("error", (error) => {
      if (logStream) {
        logStream.end();
      }
      reject(error);
    });

    child.on("close", (code, signal) => {
      if (logStream) {
        logStream.end();
      }
      resolve({
        status: code ?? (signal ? 1 : 0),
        signal,
        stdout,
        stderr,
        binary,
        args
      });
    });
  });
}
