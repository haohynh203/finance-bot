import { useState, type FormEvent } from "react";
import { MoneyInput, readMoney } from "../components/MoneyInput";
import { Button, Field, Input, Modal, Select } from "../components/ui";
import { useAction } from "../hooks/data";

/** Declarative form used by wallets, categories, budgets, goals and subscriptions. */
export interface FieldDef {
  name: string;
  label: string;
  type: "text" | "money" | "date" | "number" | "select" | "checkbox" | "color" | "url";
  options?: Array<[string, string]>;
  required?: boolean;
  allowNegative?: boolean;
  showIf?: (v: Values) => boolean;
}
export type Values = Record<string, string | boolean>;
export type Payload = Record<string, string | number | boolean | null>;

export function EntityForm({
  title,
  fields,
  initial,
  submit,
  onClose,
}: {
  title: string;
  fields: FieldDef[];
  initial: Values;
  submit: (p: Payload) => Promise<unknown>;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Values>(initial);
  const save = useAction(
    async () => {
      const out: Payload = {};
      for (const f of fields) {
        if (f.showIf && !f.showIf(values)) continue;
        const v = values[f.name];
        if (f.type === "checkbox") out[f.name] = !!v;
        else if (f.type === "money") {
          const n = readMoney(String(v ?? "") || (f.required ? "" : "0"), f.allowNegative);
          if (n === null) throw new Error(`${f.label}: số tiền chưa rõ.`);
          out[f.name] = n;
        } else if (f.type === "number") out[f.name] = v ? Number(v) : null;
        else out[f.name] = v === "" || v === undefined ? null : String(v);
      }
      await submit(out);
    },
    "Đã lưu",
    onClose,
  );
  const set = (k: string, v: string | boolean) => setValues((s) => ({ ...s, [k]: v }));
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!save.isPending) save.mutate(undefined);
        }}
      >
        {fields
          .filter((f) => !f.showIf || f.showIf(values))
          .map((f) => {
            const v = values[f.name];
            if (f.type === "checkbox")
              return (
                <label key={f.name} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!v} onChange={(e) => set(f.name, e.target.checked)} />
                  {f.label}
                </label>
              );
            return (
              <Field key={f.name} label={f.label}>
                {f.type === "money" ? (
                  <MoneyInput
                    value={String(v ?? "")}
                    onChange={(x) => set(f.name, x)}
                    allowNegative={f.allowNegative}
                    required={f.required}
                  />
                ) : f.type === "select" ? (
                  <Select required={f.required} value={String(v ?? "")} onChange={(e) => set(f.name, e.target.value)}>
                    {f.options?.map(([val, l]) => (
                      <option key={val} value={val}>
                        {l}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    type={f.type}
                    required={f.required}
                    value={String(v ?? (f.type === "color" ? "#6366f1" : ""))}
                    onChange={(e) => set(f.name, e.target.value)}
                  />
                )}
              </Field>
            );
          })}
        <Button type="submit" className="w-full" disabled={save.isPending}>
          Lưu
        </Button>
      </form>
    </Modal>
  );
}
