import type { SubprocessRunner } from "../../shared/contracts.js";
import { NodeSubprocessRunner } from "../adapters/process.js";
import type { TelemetryService, TelemetryStreamEvent } from "./telemetry.js";

const ALERT_EVENT_TYPES = new Set([
  "task_waiting_approval",
  "policy_blocked",
  "task_final_failed",
  "checker_failed",
]);

function escapePangoMarkup(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Optional local desktop alert listener using `notify-send` when
 * VESPER_DESKTOP_NOTIFICATIONS=true.
 */
export class DesktopNotifier {
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly telemetry: TelemetryService,
    private readonly runner: SubprocessRunner = new NodeSubprocessRunner(),
  ) {}

  start(): void {
    if (this.unsubscribe) return;
    if (process.env.VESPER_DESKTOP_NOTIFICATIONS?.trim().toLowerCase() !== "true") {
      return;
    }
    this.unsubscribe = this.telemetry.subscribe((ev) => {
      void this.handleEvent(ev);
    });
  }

  stop(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  private async handleEvent(ev: TelemetryStreamEvent): Promise<void> {
    if (ev.event !== "activity") return;
    if (!ALERT_EVENT_TYPES.has(ev.data.eventType)) return;
    const title = `Vesper: ${ev.data.eventType.replaceAll("_", " ")}`;
    const body = escapePangoMarkup(ev.data.message.slice(0, 200));
    try {
      await this.runner.runCommand("notify-send", ["-a", "Vesper", "--", title, body], {
        timeoutMs: 2_000,
      });
    } catch {
      // Best-effort notification only.
    }
  }
}
