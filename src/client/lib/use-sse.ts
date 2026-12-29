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

    setStatus("reconnecting");
    const source = new EventSource("/api/events/stream");

    const handleOpen = () => {
      setStatus("connected");
    };

    const handleError = () => {
      if (source.readyState === EventSource.CLOSED) {
        setStatus("disconnected");
      } else {
        setStatus("reconnecting");
      }
    };

    const handleActivity = (rawEvent: MessageEvent<string>) => {
      setStatus("connected");
      const now = new Date().toISOString();
      setLastEventAt(now);
      try {
        const parsed = JSON.parse(rawEvent.data) as ActivityEvent;
        activityCallbackRef.current?.(parsed);
      } catch {
        // Ignore malformed SSE payload rather than breaking stream listener.
      }
    };

    const handleStateChanged = (rawEvent: MessageEvent<string>) => {
      setStatus("connected");
      const now = new Date().toISOString();
      setLastEventAt(now);
      try {
        const parsed = JSON.parse(rawEvent.data) as SseStateChangedPayload;
        stateCallbackRef.current?.(parsed);
      } catch {
        // Ignore malformed SSE payload rather than breaking stream listener.
      }
    };

    source.addEventListener("open", handleOpen);
    source.addEventListener("error", handleError);
    source.addEventListener("activity", handleActivity as EventListener);
    source.addEventListener("state_changed", handleStateChanged as EventListener);

    return () => {
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleError);
      source.removeEventListener("activity", handleActivity as EventListener);
      source.removeEventListener("state_changed", handleStateChanged as EventListener);
      source.close();
      setStatus("disconnected");
    };
  }, [enabled]);

  return { status, lastEventAt };
}
