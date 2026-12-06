import { formatVnd } from "@finance/shared";
import { History, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Badge } from "../components/Icon";
import { Button, Card, Empty, ErrorState, Modal, Progress, Skeleton } from "../components/ui";
import { EntityForm, type FieldDef } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi } from "../hooks/data";
import { api, newKey } from "../lib/api";
import { formatDate } from "../lib/format";
import type { GoalDto } from "../lib/types";

const PRESETS = ["Mua laptop", "Nâng cấp máy tính", "Du lịch", "Học tập", "Quỹ dự phòng"];
const fields: FieldDef[] = [
  { name: "name", label: "Tên mục tiêu", type: "text", required: true },
  { name: "targetAmount", label: "Số tiền mục tiêu", type: "money", required: true },
  { name: "startDate", label: "Ngày bắt đầu", type: "date" },
  { name: "deadline", label: "Deadline", type: "date" },
  {
    name: "icon",
    label: "Icon",
    type: "select",
    options: [
      ["piggy-bank", "Heo đất"],
      ["laptop", "Laptop"],
      ["cpu", "Máy tính"],
      ["plane", "Du lịch"],
      ["graduation-cap", "Học tập"],
      ["wallet", "Quỹ"],
    ],
  },
  { name: "color", label: "Màu", type: "color" },
];

function Log({ goal, onClose }: { goal: GoalDto; onClose: () => void }) {
  const q = useApi<Array<{ id: string; amount: number; note: string | null; createdAt: number }>>(
    `/savings/${goal.id}/contributions`,
  );
  return (
    <Modal title={`Lịch sử · ${goal.name}`} onClose={onClose}>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có thay đổi." />
      ) : (
        <ul className="divide-y divide-border">
          {q.data.map((c) => (
            <li key={c.id} className="flex justify-between py-2 text-sm">
              <span>
                {new Date(c.createdAt).toLocaleString("vi-VN")}
                {c.note ? ` · ${c.note}` : ""}
              </span>
              <span className={c.amount > 0 ? "text-income" : "text-expense"}>
                {formatVnd(c.amount, { sign: true })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function Savings() {
  const q = useApi<GoalDto[]>("/savings?includeArchived=true");
  const [form, setForm] = useState<GoalDto | "new" | null>(null);
  const [move, setMove] = useState<{ goal: GoalDto; direction: "deposit" | "withdraw" } | null>(null);
  const [log, setLog] = useState<GoalDto | null>(null);
  const idem = useRef("");
  const confirm = useConfirm();
  const remove = useAction((id: string) => api(`/savings/${id}`, "DELETE"), "Đã xóa mục tiêu");
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Mục tiêu tiết kiệm</h1>
        <Button onClick={() => setForm("new")}>
          <Plus size={16} />
          Tạo
        </Button>
      </div>
      <p className="text-sm text-muted">
        Khoản tiết kiệm là phần được đánh dấu trong số tiền bạn đang có, không cộng thêm vào tổng tài sản.
      </p>
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Empty text="Chưa có mục tiêu nào." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((g) => (
            <Card key={g.id}>
              <div className="mb-3 flex items-center gap-3">
                <Badge icon={g.icon} color={g.color} />
                <div>
                  <p className="font-medium">{g.name}</p>
                  <p className="text-xs text-muted">
                    Từ {formatDate(g.startDate)}
                    {g.deadline ? ` · hạn ${formatDate(g.deadline)}` : ""} ·{" "}
                    {g.status === "completed"
                      ? "Hoàn thành 🎉"
                      : g.status === "archived"
                        ? "Đã lưu trữ"
                        : "Đang thực hiện"}
                  </p>
                </div>
              </div>
              <Progress percent={g.percent} color={g.color} />
              <p className="mt-2 text-sm">
                {formatVnd(g.savedAmount)} / {formatVnd(g.targetAmount)} ({g.percent}%) · còn thiếu{" "}
                <b>{formatVnd(g.remaining)}</b>
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                <Button
                  variant="outline"
                  onClick={() => {
                    idem.current = newKey();
                    setMove({ goal: g, direction: "deposit" });
                  }}
                >
                  <Plus size={14} />
                  Góp
                </Button>
                <Button
                  variant="outline"
                  disabled={!g.savedAmount}
                  onClick={() => {
                    idem.current = newKey();
                    setMove({ goal: g, direction: "withdraw" });
                  }}
                >
                  <Minus size={14} />
                  Rút
                </Button>
                <Button variant="ghost" aria-label="Lịch sử" onClick={() => setLog(g)}>
                  <History size={16} />
                </Button>
                <Button variant="ghost" aria-label="Sửa" onClick={() => setForm(g)}>
                  <Pencil size={16} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Xóa"
                  onClick={async () => {
                    if (await confirm(`Xóa mục tiêu “${g.name}” và lịch sử của nó?`)) remove.mutate(g.id);
                  }}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {form === "new" && (
        <EntityForm
          title="Tạo mục tiêu"
          onClose={() => setForm(null)}
          fields={[
            {
              name: "preset",
              label: "Mẫu",
              type: "select",
              options: [["", "Tùy chỉnh"], ...PRESETS.map((p) => [p, p] as [string, string])],
            },
            { ...fields[0]!, required: false, label: "Tên (để trống nếu dùng mẫu)" },
            ...fields.slice(1),
          ]}
          initial={{
            preset: "",
            name: "",
            targetAmount: "",
            startDate: "",
            deadline: "",
            icon: "piggy-bank",
            color: "#10b981",
          }}
          submit={({ preset, ...p }) =>
            api("/savings", "POST", { ...p, name: p.name ?? preset ?? "", startDate: p.startDate ?? undefined })
          }
        />
      )}
      {form && form !== "new" && (
        <EntityForm
          title="Sửa mục tiêu"
          onClose={() => setForm(null)}
          fields={[
            ...fields,
            {
              name: "status",
              label: "Trạng thái",
              type: "select",
              options: [
                ["active", "Đang thực hiện"],
                ["completed", "Hoàn thành"],
                ["archived", "Lưu trữ"],
              ],
            },
          ]}
          initial={{
            name: form.name,
            targetAmount: String(form.targetAmount),
            startDate: form.startDate,
            deadline: form.deadline ?? "",
            icon: form.icon,
            color: form.color,
            status: form.status,
          }}
          submit={(p) => api(`/savings/${form.id}`, "PATCH", { ...p, startDate: p.startDate ?? undefined })}
        />
      )}
      {move && (
        <EntityForm
          title={`${move.direction === "deposit" ? "Góp vào" : "Rút khỏi"} “${move.goal.name}”`}
          onClose={() => setMove(null)}
          fields={[
            { name: "amount", label: "Số tiền", type: "money", required: true },
            { name: "note", label: "Ghi chú", type: "text" },
          ]}
          initial={{ amount: "" }}
          submit={(p) =>
            api(`/savings/${move.goal.id}/contributions`, "POST", { ...p, direction: move.direction }, idem.current)
          }
        />
      )}
      {log && <Log goal={log} onClose={() => setLog(null)} />}
    </div>
  );
}
