import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Button, Card, ErrorState, Skeleton } from "./components/ui";
import { Layout } from "./layouts/Layout";
import { api, ApiError, hasSession, telegramLogin } from "./lib/api";
import { tg } from "./lib/telegram";

const Overview = lazy(() => import("./pages/Overview"));
const Transactions = lazy(() => import("./pages/Transactions"));
const Wallets = lazy(() => import("./pages/Wallets"));
const Budgets = lazy(() => import("./pages/Budgets"));
const Savings = lazy(() => import("./pages/Savings"));
const Subscriptions = lazy(() => import("./pages/Subscriptions"));
const Debts = lazy(() => import("./pages/Debts"));
const Calendar = lazy(() => import("./pages/Calendar"));
const Reports = lazy(() => import("./pages/Reports"));
const Settings = lazy(() => import("./pages/Settings"));

export interface Me {
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  timezone: string;
}

function Gate({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-sm place-items-center p-4">
      <Card className="w-full">{children}</Card>
    </main>
  );
}

function Login() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [token] = useState(() => location.hash.slice(1));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (location.hash) history.replaceState(null, "", "/login");
  }, []);
  // An explicit click is required, so link previewers cannot consume the one-time token.
  const login = async () => {
    setBusy(true);
    try {
      await api("/auth/link", "POST", { token });
      await qc.resetQueries();
      navigate("/", { replace: true });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Gate>
      <h1 className="mb-2 text-lg font-semibold">Finance Bot</h1>
      {error ? (
        <ErrorState error={error} />
      ) : token ? (
        <>
          <p className="mb-4 text-sm text-muted">Xác nhận đăng nhập Web Dashboard trên thiết bị này.</p>
          <Button className="w-full" onClick={login} disabled={busy}>
            Đăng nhập
          </Button>
        </>
      ) : (
        <p className="text-sm text-muted">
          Gửi lệnh <b>/login</b> cho Telegram bot để nhận liên kết đăng nhập dùng một lần, hoặc mở ứng dụng trong
          Telegram.
        </p>
      )}
    </Gate>
  );
}

export function App() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const me = useQuery({
    queryKey: ["me"],
    enabled: pathname !== "/login",
    retry: false,
    queryFn: async () => {
      if (tg() && !hasSession()) await telegramLogin();
      return api<Me>("/auth/me");
    },
  });

  useEffect(() => {
    const app = tg();
    app?.ready();
    app?.expand();
  }, []);

  useEffect(() => {
    const back = tg()?.BackButton;
    if (!back) return;
    if (pathname === "/") {
      back.hide();
      return;
    }
    const go = () => navigate(-1);
    back.onClick(go);
    back.show();
    return () => back.offClick(go);
  }, [pathname, navigate]);

  if (pathname === "/login") return <Login />;
  if (me.isLoading)
    return (
      <Gate>
        <Skeleton />
      </Gate>
    );
  if (me.error) {
    if (!tg() && me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/login" replace />;
    return (
      <Gate>
        <ErrorState error={me.error} retry={() => me.refetch()} />
      </Gate>
    );
  }
  return (
    <Layout me={me.data!}>
      <Suspense fallback={<Skeleton rows={5} />}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/transactions" element={<Transactions />} />
          <Route path="/wallets" element={<Wallets />} />
          <Route path="/budgets" element={<Budgets />} />
          <Route path="/savings" element={<Savings />} />
          <Route path="/subscriptions" element={<Subscriptions />} />
          <Route path="/debts" element={<Debts />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/settings" element={<Settings me={me.data!} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Layout>
  );
}
