import { formatDuration } from "./jobs.mjs";

function severityRank(severity) {
  switch (severity) {
    case "critical":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    default:
      return 3;
  }
}

function formatLineRange(finding) {
  if (!finding.line_start) {
    return "";
  }
  if (!finding.line_end || finding.line_end === finding.line_start) {
    return `:${finding.line_start}`;
  }
  return `:${finding.line_start}-${finding.line_end}`;
}

export function validateReviewResultShape(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return "Expected a top-level JSON object.";
  }
  if (typeof data.verdict !== "string" || !data.verdict.trim()) {
    return "Missing string `verdict`.";
  }
  if (typeof data.summary !== "string" || !data.summary.trim()) {
    return "Missing string `summary`.";
  }
  if (!Array.isArray(data.findings)) {
    return "Missing array `findings`.";
  }
  if (!Array.isArray(data.next_steps)) {
    return "Missing array `next_steps`.";
  }
  return null;
}

function normalizeFinding(finding, index) {
  const source = finding && typeof finding === "object" && !Array.isArray(finding) ? finding : {};
  const lineStart = Number.isInteger(source.line_start) && source.line_start > 0 ? source.line_start : null;
  const lineEnd =
    Number.isInteger(source.line_end) && source.line_end > 0 && (!lineStart || source.line_end >= lineStart)
      ? source.line_end
      : lineStart;
  const confidence =
    typeof source.confidence === "number" && Number.isFinite(source.confidence)
      ? Math.min(1, Math.max(0, source.confidence))
      : null;

  return {
    severity: typeof source.severity === "string" && source.severity.trim() ? source.severity.trim().toLowerCase() : "low",
    title: typeof source.title === "string" && source.title.trim() ? source.title.trim() : `Finding ${index + 1}`,
    body: typeof source.body === "string" && source.body.trim() ? source.body.trim() : "No details provided.",
    file: typeof source.file === "string" && source.file.trim() ? source.file.trim() : "unknown",
    line_start: lineStart,
    line_end: lineEnd,
    confidence,
    recommendation: typeof source.recommendation === "string" ? source.recommendation.trim() : ""
  };
}

export function renderSetupReport(report) {
  const lines = [
    "# Neon Reviewer Setup",
    "",
    `Status: ${report.ready ? "ready" : "needs attention"}`,
    "",
    "Checks:",
    `- node: ${report.node}`,
    `- git: ${report.git}`,
    `- agy CLI: ${report.agy.available ? `${report.agy.version} (${report.agy.binary})` : "not installed"}`,
    `- agy auth: ${report.agy.authenticated ? "authenticated" : "not authenticated"}`,
    `- target model (${report.model}): ${report.agy.modelsDetail}`,
    ""
  ];

  if (report.nextSteps.length > 0) {
    lines.push("Next steps:");
    for (const step of report.nextSteps) {
      lines.push(`- ${step}`);
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderReviewResult(extracted, meta) {
  const headerLines = [
    `# Neon ${meta.reviewLabel}`,
    "",
    `Model: ${meta.model} (effort: ${meta.effort})`,
    `Target: ${meta.targetLabel}`
  ];

  if (meta.focus) {
    headerLines.push(`Focus: ${meta.focus}`);
  }

  if (!extracted.parsed) {
    const lines = [
      ...headerLines,
      "",
      "Neon did not return valid structured JSON.",
      "",
      `- Parse error: ${extracted.parseError}`
    ];

    const deniedActions = extracted.envelope?.denied_actions;
    if (Array.isArray(deniedActions) && deniedActions.length > 0) {
      const formatted = deniedActions
        .map((item) => `${item.action || "unknown"}${item.display_name ? ` (${item.display_name})` : ""}`)
        .join(", ");
      lines.push(`- Denied actions: ${formatted}`);
    }

    if (meta.stderr) {
      lines.push("", "stderr:", "", "```text", meta.stderr.trim(), "```");
    }
    if (extracted.rawOutput) {
      lines.push("", "Raw output:", "", "```text", extracted.rawOutput.trim(), "```");
    }

    return `${lines.join("\n").trimEnd()}\n`;
  }

  const validationError = validateReviewResultShape(extracted.parsed);
  if (validationError) {
    const lines = [
      ...headerLines,
      "",
      "Neon returned JSON with an unexpected review shape.",
      "",
      `- Validation error: ${validationError}`
    ];
    if (extracted.rawOutput) {
      lines.push("", "Raw output:", "", "```text", extracted.rawOutput.trim(), "```");
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }

  const data = extracted.parsed;
  const findings = data.findings
    .map((finding, index) => normalizeFinding(finding, index))
    .sort((left, right) => severityRank(left.severity) - severityRank(right.severity));

  const lines = [
    ...headerLines,
    `Verdict: ${data.verdict.trim()}`,
    "",
    data.summary.trim(),
    ""
  ];

  if (findings.length === 0) {
    lines.push("No material findings.");
  } else {
    lines.push("Findings:");
    for (const finding of findings) {
      const lineSuffix = formatLineRange(finding);
      const confidenceSuffix =
        finding.confidence !== null ? ` [confidence: ${Math.round(finding.confidence * 100)}%]` : "";
      lines.push(`- [${finding.severity}] ${finding.title} (${finding.file}${lineSuffix})${confidenceSuffix}`);
      lines.push(`  ${finding.body}`);
      if (finding.recommendation) {
        lines.push(`  Recommendation: ${finding.recommendation}`);
      }
    }
  }

  const nextSteps = data.next_steps
    .filter((step) => typeof step === "string" && step.trim())
    .map((step) => step.trim());

  if (nextSteps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of nextSteps) {
      lines.push(`- ${step}`);
    }
  }

  const envelope = extracted.envelope;
  if (envelope?.conversation_id) {
    lines.push("", `Antigravity session ID: ${envelope.conversation_id}`);
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderStatusReport(jobs, singleJob = null) {
  if (singleJob) {
    const duration = formatDuration(singleJob.createdAt, singleJob.finishedAt || undefined);
    const lines = [
      "# Neon Review Job Status",
      "",
      `- Job: ${singleJob.id}`,
      `- Kind: ${singleJob.kind}`,
      `- Status: ${singleJob.status}`,
      `- Model: ${singleJob.model} (effort: ${singleJob.effort})`,
      `- Target: ${singleJob.targetLabel}`
    ];
    if (duration) {
      lines.push(`- ${singleJob.status === "running" || singleJob.status === "queued" ? "Elapsed" : "Duration"}: ${duration}`);
    }
    if (singleJob.logFile) {
      lines.push(`- Log: ${singleJob.logFile}`);
    }
    if (singleJob.errorMessage) {
      lines.push(`- Error: ${singleJob.errorMessage}`);
    }
    if (singleJob.status === "completed") {
      lines.push(`- Result: run \`result ${singleJob.id}\``);
    } else if (singleJob.status === "running" || singleJob.status === "queued") {
      lines.push(`- Cancel: run \`cancel ${singleJob.id}\``);
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }

  const lines = ["# Neon Review Status", ""];
  if (jobs.length === 0) {
    lines.push("No Neon review jobs recorded for this repository yet.");
    return `${lines.join("\n")}\n`;
  }

  const active = jobs.filter((job) => job.status === "running" || job.status === "queued");
  const recent = jobs.filter((job) => job.status !== "running" && job.status !== "queued").slice(0, 8);

  if (active.length > 0) {
    lines.push("Active jobs:");
    for (const job of active) {
      lines.push(
        `- ${job.id} | ${job.status} | ${job.kind} | ${job.targetLabel} (${formatDuration(job.createdAt)})`
      );
    }
    lines.push("");
  }

  if (recent.length > 0) {
    lines.push("Recent jobs:");
    for (const job of recent) {
      lines.push(
        `- ${job.id} | ${job.status} | ${job.kind} | ${job.targetLabel} (${formatDuration(job.createdAt, job.finishedAt)})`
      );
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderCancelReport(job) {
  return [
    "# Neon Review Cancel",
    "",
    `Cancelled ${job.id} (${job.kind} — ${job.targetLabel}).`,
    ""
  ].join("\n");
}
