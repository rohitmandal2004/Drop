import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient, droplinkRuntime } from "./lib/droplinkRuntime";
import { SimpleDropPage } from "./pages/SimpleDropPage";
import { useAppStore } from "./stores/appStore";

const queryClient = new QueryClient();
let guestSessionInFlight: Promise<void> | null = null;

export function App() {
  const accessToken = useAppStore((s) => s.accessToken);
  const currentDevice = useAppStore((s) => s.currentDevice);
  const setAuth = useAppStore((s) => s.setAuth);

  useEffect(() => {
    if (useAppStore.getState().accessToken) return;
    if (!guestSessionInFlight) {
      guestSessionInFlight = apiClient
        .createGuestSession()
        .then((guest) => {
          if (!useAppStore.getState().accessToken) {
            setAuth({
              token: guest.accessToken,
              userId: guest.userId,
              email: "Guest Device",
            });
          }
        })
        .finally(() => {
          guestSessionInFlight = null;
        });
    }
    void guestSessionInFlight.catch(() => {});
  }, [setAuth]);

  useEffect(() => {
    if (accessToken && !currentDevice) {
      void droplinkRuntime.bootstrapDeviceAndSignaling().catch(() => {});
    }
  }, [accessToken, currentDevice]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<SimpleDropPage />} />
          <Route path="/dashboard" element={<SimpleDropPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
