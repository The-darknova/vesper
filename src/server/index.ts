import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadVesperEnv } from "./config/env.js";

loadVesperEnv();

const parsedPort = Number.parseInt(process.env.PORT ?? "3001", 10);
const port =
  Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535 ? parsedPort : 3001;
const hostname = process.env.VESPER_HOST || "127.0.0.1";

const instance = createApp({ startScheduler: true });

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`Unhandled promise rejection: ${detail}\n`);
});

process.on("uncaughtException", (error) => {
  const detail = error.stack ?? error.message;
  process.stderr.write(`Uncaught exception: ${detail}\n`);
  shutdown("uncaughtException");
});

const server = serve(
  {
    fetch: instance.app.fetch,
    port,
    hostname,
  },
  (info) => {
    process.stdout.write(
      `Vesper listening on http://${hostname}:${info.port} (recovered bots=${instance.recovery.recoveredBots}, runs=${instance.recovery.recoveredRuns}, tasks=${instance.recovery.recoveredTasks})\n`,
    );
  },
);

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`Received ${signal}; shutting down Vesper...\n`);
  instance.scheduler.stop();
  instance.telemetry.closeStreams();
  server.close(() => {
    instance.close();
    process.exit(0);
  });
  (server as { closeAllConnections?: () => void }).closeAllConnections?.();
  setTimeout(() => {
    instance.close();
    process.exit(1);
  }, 5_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
