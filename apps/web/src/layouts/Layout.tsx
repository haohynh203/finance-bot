import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  CalendarDays,
  HandCoins,
  LayoutDashboard,
  Moon,
  PiggyBank,
  Plus,
  Repeat,
  Search,
  Settings,
  Sun,
  Target,
  User,
  Wallet,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import type { Me } from "../App";
import { Button, cx, Empty, ErrorState, Input, Modal, Skeleton } from "../components/ui";
import { PeriodPicker } from "../features/PeriodPicker";
import { TransactionForm } from "../features/TransactionForm";
import { useAction, useApi, useSettings } from "../hooks/data";
import { api } from "../lib/api";
import { applyTelegramTheme, tg } from "../lib/telegram";

const NAV = [
  ["/", "Tổng quan", LayoutDashboard],
  ["/transactions", "Giao dịch", ArrowLeftRight],
  ["/wallets", "Ví", Wallet],
  ["/budgets", "Ngân sách", Target],
  ["/savings", "Tiết kiệm", PiggyBank],
  ["/subscriptions", "Định kỳ", Repeat],
  ["/debts", "Sổ nợ", HandCoins],
  ["/calendar", "Lịch", CalendarDays],
  ["/reports", "Báo cáo", BarChart3],
  ["/settings", "Cài đặt", Settings],
] as const;

function useTheme() {
  const settings = useSettings();
  const preference = settings.data?.theme;
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const save = useAction((theme: string) => api("/settings", "PATCH", { theme }));
  useEffect(() => {
    const app = tg();
    const pref = preference ?? "system";
    const apply = () => {
      const next =
        pref === "dark" ||
        (pref === "system" && (app ? app.colorScheme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches));
      if (app) applyTelegramTheme(app, pref === "system");
      document.documentElement.classList.toggle("dark", next);
      setDark(next);
    };
    apply();
    app?.onEvent("themeChanged", apply);
    return () => app?.offEvent("themeChanged", apply);
  }, [preference]);
  const toggle = () => {
    const app = tg();
    if (app) applyTelegramTheme(app, false);
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    setDark(next);
    save.mutate(next ? "dark" : "light");
  };
  return { dark, toggle };
}

interface Notifications {
  unread: number;
  items: Array<{ id: string; title: string; body: string; createdAt: number; readAt: number | null }>;
}

function NotificationsModal({ onClose }: { onClose: () => void }) {
  const q = useApi<Notifications>("/notifications");
  const read = useAction(() => api("/notifications/read-all", "POST"));
  return (
    <Modal title="Thông báo" onClose={onClose}>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.items.length ? (
        <Empty text="Chưa có thông báo." />
      ) : (
        <>
          {q.data.unread > 0 && (
            <Button variant="outline" className="mb-3" onClick={() => read.mutate(undefined)}>
              Đánh dấu đã đọc
            </Button>
          )}
          <ul className="divide-y divide-border">
            {q.data.items.map((n) => (
              <li key={n.id} className={cx("py-2", !!n.readAt && "opacity-60")}>
                <p className="text-sm font-medium">{n.title}</p>
                <p className="whitespace-pre-line text-xs text-muted">{n.body}</p>
                <p className="text-xs text-muted">{new Date(n.createdAt).toLocaleString("vi-VN")}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const [adding, setAdding] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [search, setSearch] = useState("");
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const theme = useTheme();
  const notes = useApi<Notifications>("/notifications");
  const name = me.firstName ?? me.username ?? "Bạn";
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    navigate(`/transactions?q=${encodeURIComponent(search.trim())}`);
  };
  const bottom = (to: string, text: string, I: typeof Wallet) => (
    <NavLink
      to={to}
      end
      className={({ isActive }) =>
        cx("flex flex-col items-center gap-1 py-2 text-[11px]", isActive ? "text-primary" : "text-muted")
      }
    >
      <I size={20} />
      {text}
    </NavLink>
  );
  return (
    <div className="md:flex">
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 border-r border-border bg-card p-3 md:block">
        <p className="mb-6 mt-1 px-3 text-lg font-bold">
          Finance <span className="font-normal text-muted">Bot</span>
        </p>
        <nav className="space-y-1">
          {NAV.map(([to, label, I]) => (
            <NavLink
              key={to}
              to={to}
              end
              className={({ isActive }) =>
                cx(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm",
                  isActive ? "bg-primary font-semibold text-primary-fg" : "text-muted hover:bg-bg hover:text-fg",
                )
              }
            >
              <I size={18} />
              {label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        <header
          className="sticky top-0 z-20 space-y-2 border-b border-border bg-card px-4 py-2"
          style={{ paddingTop: "calc(var(--safe-top, env(safe-area-inset-top, 0px)) + .5rem)" }}
        >
          <div className="flex items-center gap-2">
            <form onSubmit={submitSearch} className="relative min-w-0 flex-1 md:max-w-sm">
              <Search size={16} className="absolute left-3 top-3 text-muted" />
              <Input
                aria-label="Tìm kiếm giao dịch"
                className="!pl-9"
                placeholder="Tìm giao dịch…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </form>
            <span className="ml-auto" />
            <Button variant="ghost" aria-label="Thông báo" onClick={() => setShowNotes(true)} className="relative">
              <Bell size={18} />
              {!!notes.data?.unread && (
                <span className="absolute right-1 top-1 rounded-full bg-rose-700 px-1 text-[10px] text-white">
                  {notes.data.unread}
                </span>
              )}
            </Button>
            <Button variant="ghost" aria-label="Đổi giao diện sáng/tối" onClick={theme.toggle}>
              {theme.dark ? <Sun size={18} /> : <Moon size={18} />}
            </Button>
            <Button className="!hidden md:!inline-flex" onClick={() => setAdding(true)}>
              <Plus size={16} />
              Thêm
            </Button>
            <NavLink to="/settings" aria-label={`Hồ sơ ${name}`} className="hidden items-center gap-2 text-sm md:flex">
              <span className="grid size-8 place-items-center rounded-full bg-primary font-semibold text-primary-fg">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <span className="hidden lg:inline">{name}</span>
            </NavLink>
          </div>
          {(pathname === "/" || pathname === "/reports") && <PeriodPicker />}
          <nav className="scroll-quiet -mx-4 flex gap-2 overflow-x-auto px-4 md:hidden">
            {NAV.filter(([to]) => !["/", "/transactions", "/wallets", "/settings"].includes(to)).map(([to, label]) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  cx(
                    "shrink-0 rounded-full border border-border px-3.5 py-1.5 text-xs font-medium",
                    isActive ? "border-primary bg-primary text-primary-fg" : "text-muted",
                  )
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        </header>
        <main className="mx-auto max-w-6xl p-4 pb-28 md:pb-8">{children}</main>
      </div>
      <nav
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-card md:hidden"
        style={{ paddingBottom: "var(--safe-bottom, env(safe-area-inset-bottom, 0px))" }}
      >
        {bottom("/", "Trang chủ", LayoutDashboard)}
        {bottom("/transactions", "Giao dịch", ArrowLeftRight)}
        <button
          onClick={() => setAdding(true)}
          className="flex flex-col items-center gap-1 py-1 text-[11px] text-muted"
        >
          <span className="grid size-9 place-items-center rounded-full bg-primary text-primary-fg">
            <Plus size={20} />
          </span>
          Thêm
        </button>
        {bottom("/wallets", "Ví", Wallet)}
        {bottom("/settings", "Hồ sơ", User)}
      </nav>
      {adding && <TransactionForm onClose={() => setAdding(false)} />}
      {showNotes && <NotificationsModal onClose={() => setShowNotes(false)} />}
    </div>
  );
}
