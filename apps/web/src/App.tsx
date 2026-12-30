import { useCallback, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { droplinkRuntime } from "./lib/droplinkRuntime";
import { SimpleDropPage } from "./pages/SimpleDropPage";
import { useAppStore } from "./stores/appStore";

const queryClient = new QueryClient();
let bootstrapPromise: Promise<void> | null = null;

function jitteredDelayMs(attempt: number): number {
  const base = Math.min(10_000, 1_500 * 2 ** attempt);
  const jitter = Math.floor(Math.random() * 1_200);
  return base + jitter;
}

export function App() {
  const setServerWaking = useAppStore((s) => s.setServerWaking);
  const setConnectionError = useAppStore((s) => s.setConnectionError);

  const connect = useCallback(async () => {
    const wakingTimer = window.setTimeout(() => {
      if (!useAppStore.getState().wsConnected) {
        setServerWaking(true);
      }
    }, 4_000);

    const maxAttempts = 3;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          if (!bootstrapPromise) {
            bootstrapPromise = droplinkRuntime.ensureGuestSessionAndBootstrap().finally(() => {
              bootstrapPromise = null;
            });
          }
          await bootstrapPromise;
          return;
        } catch (err) {
          if (attempt === maxAttempts - 1) {
            throw err;
          }
          setServerWaking(true);
          await new Promise((r) => setTimeout(r, jitteredDelayMs(attempt)));
        }
      }
    } catch (err) {
      setServerWaking(false);
      setConnectionError(
        err instanceof Error
          ? err.message
          : "Unable to reach DropLink signaling server."
      );
    } finally {
      window.clearTimeout(wakingTimer);
    }
  }, [setConnectionError, setServerWaking]);

  useEffect(() => {
    void connect();

    const handleUnload = () => {
      droplinkRuntime.disconnect();
    };
    const handlePageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted && !useAppStore.getState().wsConnected) {
        void connect();
      }
    };
    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("beforeunload", handleUnload);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [connect]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<SimpleDropPage onRetryConnect={connect} />} />
          <Route path="/dashboard" element={<SimpleDropPage onRetryConnect={connect} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
