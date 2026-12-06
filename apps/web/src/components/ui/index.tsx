/* Small shadcn/ui-style primitives (hand-written on Tailwind to keep the bundle small). */
import { AlertTriangle, Inbox, X } from "lucide-react";
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(" ");

type Variant = "primary" | "outline" | "ghost" | "danger";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-primary-fg hover:brightness-110",
  outline: "border border-border bg-card hover:bg-bg",
  ghost: "hover:bg-bg",
  danger: "bg-rose-700 text-white hover:bg-rose-800",
};
export function Button({
  variant = "primary",
  className,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        VARIANTS[variant],
        className,
      )}
    />
  );
}

export const Card = ({
  children,
  className,
  title,
  action,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
  action?: ReactNode;
}) => (
  <section className={cx("rounded-2xl border border-border bg-card p-4 sm:p-5", className)}>
    {(title || action) && (
      <header className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {action}
      </header>
    )}
    {children}
  </section>
);

const control =
  "w-full min-h-10 rounded-xl border border-border bg-card px-3 py-2 outline-none focus:ring-2 focus:ring-primary";
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => (
  <input {...p} className={cx(control, p.className)} />
);
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cx(control, p.className)} />
);
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block min-w-0 space-y-1">
    <span className="text-sm text-muted">{label}</span>
    {children}
  </label>
);

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-label={title}
      className="m-auto max-h-[90dvh] w-[min(32rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-border p-0"
    >
      <div className="sticky top-0 flex items-center justify-between border-b border-border bg-card px-4 py-3">
        <h2 className="font-semibold">{title}</h2>
        <Button variant="ghost" onClick={onClose} aria-label="Đóng">
          <X size={18} />
        </Button>
      </div>
      <div className="p-4">{children}</div>
    </dialog>
  );
}

export const Skeleton = ({ rows = 3, className }: { rows?: number; className?: string }) => (
  <div className={cx("space-y-3", className)} role="status" aria-label="Đang tải">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="h-12 animate-pulse rounded-lg bg-border/60" />
    ))}
  </div>
);

export const Empty = ({ text, action }: { text: string; action?: ReactNode }) => (
  <div className="flex flex-col items-center gap-3 py-8 text-center text-muted">
    <Inbox size={28} />
    <p className="text-sm">{text}</p>
    {action}
  </div>
);

export const ErrorState = ({ error, retry }: { error: unknown; retry?: () => void }) => (
  <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center">
    <AlertTriangle size={28} className="text-expense" />
    <p className="text-sm">{error instanceof Error ? error.message : "Đã xảy ra lỗi."}</p>
    {retry && (
      <Button variant="outline" onClick={retry}>
        Thử lại
      </Button>
    )}
  </div>
);

export const Progress = ({ percent, color }: { percent: number; color?: string }) => (
  <div
    className="h-2 overflow-hidden rounded-full bg-border"
    role="progressbar"
    aria-valuenow={Math.round(percent)}
    aria-valuemin={0}
    aria-valuemax={100}
  >
    <div
      className="h-full rounded-full transition-all"
      style={{
        width: `${Math.min(100, Math.max(0, percent))}%`,
        background: color ?? (percent >= 100 ? "var(--expense)" : percent >= 80 ? "var(--warn)" : "var(--primary)"),
      }}
    />
  </div>
);
