#!/usr/bin/env node

const mode = process.env.FAKE_AGENT_MODE || "json";
const provider = process.env.VESPER_PROVIDER || "unknown";
const model = process.env.VESPER_MODEL || "";
const argv = process.argv.slice(2);

function extractPrompt(args) {
  for (const arg of args) {
    if (arg.startsWith("--print=")) {
      return arg.slice("--print=".length);
    }
    if (arg.startsWith("-p=")) {
      return arg.slice("-p=".length);
    }
  }
  const dashDashIdx = args.indexOf("--");
  if (dashDashIdx !== -1 && args[dashDashIdx + 1] !== undefined) {
    return args[dashDashIdx + 1];
  }
  const pIndex = args.indexOf("-p");
  if (pIndex !== -1 && args[pIndex + 1] !== undefined) {
    return args[pIndex + 1];
  }
  const execIndex = args.indexOf("exec");
  if (execIndex !== -1 && args[execIndex + 1] !== undefined) {
    return args[execIndex + 1];
  }
  return args[0] || "";
}

const prompt = extractPrompt(argv);

if (mode === "error") {
  process.stderr.write(`Simulated agent CLI failure for provider=${provider}\n`);
  process.exit(2);
}

if (mode === "slow") {
  const sleepMs = Number.parseInt(process.env.FAKE_AGENT_SLEEP_MS || "2000", 10);
  setTimeout(() => {
    process.stdout.write(
      JSON.stringify({
        summary: "Completed after sleep",
        provider,
        model,
        args: argv,
      }),
    );
    process.exit(0);
  }, sleepMs);
} else if (mode === "text") {
  process.stdout.write(`Plain text analysis for prompt: ${prompt}\n`);
  process.exit(0);
} else if (mode === "fenced_json") {
  const payload = {
    summary: "Fenced JSON response",
    provider,
    model,
    promptPreview: prompt.slice(0, 80),
  };
  process.stdout.write(
    `Analysis complete.\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\`\n`,
  );
  process.exit(0);
} else if (mode === "embedded_json") {
  const payload = {
    summary: "Embedded JSON response",
    provider,
    status: "ok",
  };
  process.stdout.write(`Agent status report: ${JSON.stringify(payload)} Done.\n`);
  process.exit(0);
} else {
  const payload = {
    summary: `Executed ${provider} analysis successfully`,
    provider,
    model,
    args: argv,
    promptPreview: prompt.slice(0, 120),
    passed: true,
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(0);
}
