import { useCallback, useEffect, useRef, useState } from "react";
import type { OverviewResponse } from "../shared/api.js";
import type { ActivityEvent } from "../shared/types.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { type AppRoute, Layout } from "./components/Layout.js";
import { apiClient } from "./lib/api-client.js";
import { useSse } from "./lib/use-sse.js";
import { FleetPage } from "./pages/FleetPage.js";
import { KanbanPage } from "./pages/KanbanPage.js";
import { OrchestrationPage } from "./pages/OrchestrationPage.js";
import { OverviewPage } from "./pages/OverviewPage.js";

function parseRoute(pathname: string): AppRoute {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/fleet") return "/fleet";
  if (clean === "/orchestration") return "/orchestration";
  if (clean === "/kanban") return "/kanban";
  return "/";
}

const REFRESH_COALESCE_MS = 150;
const REFRESH_MAX_WAIT_MS = 600;

export function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== "undefined" ? parseRoute(window.location.pathname) : "/",
  );
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const refreshTimerRef = useRef<number | null>(null);
  const maxWaitTimerRef = useRef<number | null>(null);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const overviewReqIdRef = useRef(0);

  const fetchOverview = useCallback(async (showSpinner = false) => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;
    const reqId = ++overviewReqIdRef.current;

    if (showSpinner) {
      setOverviewLoading(true);
    }

    try {
      setOverviewError(null);
      const data = await apiClient.getOverview(controller.signal);
      if (reqId === overviewReqIdRef.current) {
        setOverview(data);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (reqId === overviewReqIdRef.current) {
        setOverviewError(
          err instanceof Error ? err.message : "Failed to fetch overview telemetry.",
        );
      }
    } finally {
      if (reqId === overviewReqIdRef.current) {
        setOverviewLoading(false);
      }
    }
  }, []);

  const triggerGlobalRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    if (maxWaitTimerRef.current !== null) {
      window.clearTimeout(maxWaitTimerRef.current);
      maxWaitTimerRef.current = null;
    }
    setRefreshSignal((prev) => prev + 1);
    void fetchOverview(false);
  }, [fetchOverview]);

  const scheduleCoalescedRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      triggerGlobalRefresh();
    }, REFRESH_COALESCE_MS);

    if (maxWaitTimerRef.current === null) {
      maxWaitTimerRef.current = window.setTimeout(() => {
        triggerGlobalRefresh();
      }, REFRESH_MAX_WAIT_MS);
    }
  }, [triggerGlobalRefresh]);

  useEffect(() => {
    void fetchOverview(true);
    return () => {
      overviewAbortRef.current?.abort();
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
      if (maxWaitTimerRef.current !== null) {
        window.clearTimeout(maxWaitTimerRef.current);
      }
    };
  }, [fetchOverview]);

  useEffect(() => {
    const handlePopState = () => {
      setRoute(parseRoute(window.location.pathname));
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const navigate = useCallback((nextRoute: AppRoute) => {
    if (typeof window !== "undefined") {
      const current = parseRoute(window.location.pathname);
      if (current !== nextRoute) {
        window.history.pushState({}, "", nextRoute);
      }
      window.scrollTo({ top: 0, behavior: "instant" });
    }
    setRoute(nextRoute);
  }, []);

  const handleSseActivity = useCallback((event: ActivityEvent) => {
    setOverview((prev) => {
      if (!prev) return prev;
      const deduped = prev.recentEvents.filter((item) => item.id !== event.id);
      return {
        ...prev,
        recentEvents: [event, ...deduped].slice(0, 100),
      };
    });
  }, []);

  const { status: sseStatus, lastEventAt } = useSse({
    onActivity: handleSseActivity,
    onStateChanged: scheduleCoalescedRefresh,
  });

  return (
    <Layout
      currentRoute={route}
      onNavigate={navigate}
      sseStatus={sseStatus}
      lastEventAt={lastEventAt}
      kpis={overview?.kpis ?? null}
    >
      <ErrorBoundary key={route}>
        {route === "/" && (
          <OverviewPage
            overview={overview}
            loading={overviewLoading}
            error={overviewError}
            onRefresh={() => void fetchOverview(true)}
          />
        )}
        {route === "/fleet" && (
          <FleetPage refreshSignal={refreshSignal} onMutated={triggerGlobalRefresh} />
        )}
        {route === "/orchestration" && (
          <OrchestrationPage refreshSignal={refreshSignal} onMutated={triggerGlobalRefresh} />
        )}
        {route === "/kanban" && (
          <KanbanPage
            refreshSignal={refreshSignal}
            onMutated={triggerGlobalRefresh}
            bots={overview?.bots ?? []}
            recentEvents={overview?.recentEvents ?? []}
          />
        )}
      </ErrorBoundary>
    </Layout>
  );
}
