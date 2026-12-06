import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

export interface Toast {
  id: number;
  text: string;
  kind: "ok" | "error";
  action?: { label: string; run: () => void };
}
type Show = (text: string, kind?: "ok" | "error", action?: Toast["action"]) => void;
const Ctx = createContext<Show>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const show = useCallback<Show>((text, kind = "ok", action) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-2), { id, text, kind, action }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), action ? 8000 : 4000);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-3 md:bottom-6"
      >
        {list.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 rounded-lg px-4 py-2 text-sm text-white shadow-lg ${t.kind === "ok" ? "bg-slate-800" : "bg-rose-700"}`}
          >
            {t.text}
            {t.action && (
              <button
                className="font-semibold underline"
                onClick={() => {
                  t.action!.run();
                  setList((l) => l.filter((x) => x.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
