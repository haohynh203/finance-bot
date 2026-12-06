import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Button, Modal } from "../components/ui";

type Ask = (message: string, confirmLabel?: string) => Promise<boolean>;
const Ctx = createContext<Ask>(async () => false);
export const useConfirm = () => useContext(Ctx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ message: string; label: string; resolve: (v: boolean) => void } | null>(null);
  const ask = useCallback<Ask>(
    (message, label = "Xóa") => new Promise((resolve) => setState({ message, label, resolve })),
    [],
  );
  const done = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <Ctx.Provider value={ask}>
      {children}
      {state && (
        <Modal title="Xác nhận" onClose={() => done(false)}>
          <p className="mb-4 text-sm">{state.message}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => done(false)}>
              Hủy
            </Button>
            <Button variant="danger" onClick={() => done(true)}>
              {state.label}
            </Button>
          </div>
        </Modal>
      )}
    </Ctx.Provider>
  );
}
