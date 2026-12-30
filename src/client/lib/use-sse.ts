import { useEffect, useRef, useState } from "react";
import type { SseStateChangedPayload } from "../../shared/api.js";
import type { ActivityEvent } from "../../shared/types.js";

export type SseConnectionStatus = "connected" | "reconnecting" | "disconnected";

export interface UseSseOptions {
  onActivity?: (event: ActivityEvent) => void;
  onStateChanged?: (payload: SseStateChangedPayload) => void;
  enabled?: boolean;
}

export interface UseSseResult {
  status: SseConnectionStatus;
  lastEventAt: string | null;
}

const MIN_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

export function useSse(options: UseSseOptions = {}): UseSseResult {
  const { onActivity, onStateChanged, enabled = true } = options;
  const [status, setStatus] = useState<SseConnectionStatus>(
    enabled ? "reconnecting" : "disconnected",
  );
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  const activityCallbackRef = useRef(onActivity);
  const stateCallbackRef = useRef(onStateChanged);

  useEffect(() => {
    activityCallbackRef.current = onActivity;
  }, [onActivity]);

  useEffect(() => {
    stateCallbackRef.current = onStateChanged;
  }, [onStateChanged]);

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") {
      setStatus("disconnected");
      return;
    }

    let disposed = false;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;
    let retryAttempt = 0;
    let wasDisconnected = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const detachAndClose = () => {
      if (!source) return;
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleError);
      source.removeEventListener("ping", handlePing);
      source.removeEventListener("activity", handleActivity as EventListener);
      source.removeEventListener("state_changed", handleStateChanged as EventListener);
      source.close();
      source = null;
    };

    const markConnectedAndReconcile = () => {
      retryAttempt = 0;
      setStatus("connected");
      if (wasDisconnected) {
        wasDisconnected = false;
        stateCallbackRef.current?.({
          entity: "system",
          action: "updated",
          timestamp: new Date().toISOString(),
        });
      }
    };

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== null) return;
      const baseDelay = Math.min(MAX_RETRY_DELAY_MS, MIN_RETRY_DELAY_MS * 2 ** retryAttempt);
      retryAttempt += 1;
      const jitter = Math.floor(Math.random() * 250);
      setStatus("reconnecting");
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        if (!disposed) {
          connect();
        }
      }, baseDelay + jitter);
    };

    const handleOpen = () => {
      markConnectedAndReconcile();
    };

    const handleError = () => {
      wasDisconnected = true;
      if (source && source.readyState === EventSource.CLOSED) {
        detachAndClose();
        scheduleReconnect();
      } else {
        setStatus("reconnecting");
      }
    };

    const handlePing = () => {
      markConnectedAndReconcile();
      setLastEventAt(new Date().toISOString());
    };

    const handleActivity = (rawEvent: MessageEvent<string>) => {
      markConnectedAndReconcile();
      setLastEventAt(new Date().toISOString());
      try {
        const parsed = JSON.parse(rawEvent.data) as ActivityEvent;
        activityCallbackRef.current?.(parsed);
      } catch {
        // Ignore malformed SSE payload rather than breaking stream listener.
      }
    };

    const handleStateChanged = (rawEvent: MessageEvent<string>) => {
      markConnectedAndReconcile();
      setLastEventAt(new Date().toISOString());
      try {
        const parsed = JSON.parse(rawEvent.data) as SseStateChangedPayload;
        stateCallbackRef.current?.(parsed);
      } catch {
        // Ignore malformed SSE payload rather than breaking stream listener.
      }
    };

    const connect = () => {
      if (disposed) return;
      detachAndClose();
      setStatus("reconnecting");
      source = new EventSource("/api/events/stream");
      source.addEventListener("open", handleOpen);
      source.addEventListener("error", handleError);
      source.addEventListener("ping", handlePing);
      source.addEventListener("activity", handleActivity as EventListener);
      source.addEventListener("state_changed", handleStateChanged as EventListener);
    };

    connect();

    return () => {
      disposed = true;
      clearRetryTimer();
      detachAndClose();
      setStatus("disconnected");
    };
  }, [enabled]);

  return { status, lastEventAt };
}
