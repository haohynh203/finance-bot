import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { CrashGuard, reloadOnStaleFiles } from "./components/CrashGuard";
import { ConfirmProvider } from "./hooks/confirm";
import { ToastProvider } from "./hooks/toast";
import "./fonts.css";
import "./index.css";
import { ApiError } from "./lib/api";

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status > 0 && e.status < 500),
    },
  },
});

reloadOnStaleFiles();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashGuard>
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <ToastProvider>
            <ConfirmProvider>
              <App />
            </ConfirmProvider>
          </ToastProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </CrashGuard>
  </StrictMode>,
);
