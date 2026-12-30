import { useCallback, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { droplinkRuntime } from "./lib/droplinkRuntime";
import { SimpleDropPage } from "./pages/SimpleDropPage";
import { useAppStore } from "./stores/appStore";

const queryClient = new QueryClient();
let bootstrapPromise: Promise<void> | null = null;

export function App() {
  const setServerWaking = useAppStore((s) => s.setServerWaking);
  const setConnectionError = useAppStore((s) => s.setConnectionError);

  const connect = useCallback(async () => {
    const wakingTimer = window.setTimeout(() => {
      if (!useAppStore.getState().wsConnected) {
        setServerWaking(true);
      }
    }, 4_000);

    try {
      if (!bootstrapPromise) {
        bootstrapPromise = droplinkRuntime.ensureGuestSessionAndBootstrap().finally(() => {
          bootstrapPromise = null;
        });
      }
      await bootstrapPromise;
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
