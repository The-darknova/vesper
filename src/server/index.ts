import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadVesperEnv } from "./config/env.js";

loadVesperEnv();

const parsedPort = Number.parseInt(process.env.PORT ?? "3001", 10);
const port =
  Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535 ? parsedPort : 3001;
const hostname = process.env.VESPER_HOST || "127.0.0.1";

const instance = createApp({ startScheduler: true });

let shuttingDown = false;
let server: ReturnType<typeof serve> | null = null;

function shutdown(signal: string, exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`Received ${signal}; shutting down Vesper...\n`);
  instance.scheduler.stop();
  instance.telemetry.closeStreams();
  const activeServer = server;
  if (!activeServer) {
    instance.close();
    process.exit(exitCode);
  }
  activeServer.close(() => {
    instance.close();
    process.exit(exitCode);
  });
  (activeServer as { closeAllConnections?: () => void }).closeAllConnections?.();
  setTimeout(() => {
    instance.close();
    process.exit(1);
  }, 5_000).unref();
}

process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`Unhandled promise rejection: ${detail}\n`);
});

process.on("uncaughtException", (error) => {
  const detail = error.stack ?? error.message;
  process.stderr.write(`Uncaught exception: ${detail}\n`);
  shutdown("uncaughtException", 1);
});

server = serve(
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

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));
