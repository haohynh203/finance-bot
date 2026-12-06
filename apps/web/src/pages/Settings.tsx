import { Download, EyeOff, Eye, LogOut, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import type { Me } from "../App";
import { Badge, ICONS } from "../components/Icon";
import { Button, Card, ErrorState, Field, Input, Select, Skeleton } from "../components/ui";
import { EntityForm, type FieldDef } from "../features/EntityForm";
import { useConfirm } from "../hooks/confirm";
import { useAction, useApi, useCategories, useSettings } from "../hooks/data";
import { useToast } from "../hooks/toast";
import { api, download } from "../lib/api";
import { tg } from "../lib/telegram";
import type { CategoryDto } from "../lib/types";

const TOGGLES = [
  ["dailyReport", "Báo cáo ngày"],
  ["weeklyReport", "Báo cáo tuần (Chủ nhật)"],
  ["monthlyReport", "Báo cáo tháng"],
  ["budgetAlerts", "Cảnh báo ngân sách"],
  ["subscriptionReminders", "Nhắc thanh toán định kỳ"],
  ["eveningReminder", "Nhắc buổi tối nếu hôm nay chưa ghi gì"],
] as const;

function Categories() {
  const q = useCategories();
  const [form, setForm] = useState<CategoryDto | "new" | null>(null);
  const hide = useAction((c: CategoryDto) => api(`/categories/${c.id}`, "PATCH", { hidden: !c.hidden }), "Đã cập nhật");
  const fields = (kind: string | boolean | undefined, selfId?: string): FieldDef[] => [
    { name: "name", label: "Tên", type: "text", required: true },
    { name: "icon", label: "Icon", type: "select", options: Object.keys(ICONS).map((i) => [i, i]) },
    { name: "color", label: "Màu", type: "color" },
    {
      name: "parentId",
      label: "Danh mục cha",
      type: "select",
      options: [
        ["", "— Không —"],
        ...(q.data
          ?.filter((c) => c.kind === kind && !c.parentId && c.id !== selfId)
          .map((c) => [c.id, c.name] as [string, string]) ?? []),
      ],
    },
  ];
  return (
    <Card
      title="Danh mục"
      action={
        <Button variant="outline" onClick={() => setForm("new")}>
          <Plus size={14} />
          Thêm
        </Button>
      }
    >
      {q.isLoading ? (
        <Skeleton />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : (
        (["expense", "income"] as const).map((kind) => (
          <div key={kind} className="mb-3">
            <h3 className="text-xs font-semibold uppercase text-muted">
              {kind === "expense" ? "Chi tiêu" : "Thu nhập"}
            </h3>
            <ul className="grid sm:grid-cols-2">
              {q.data
                ?.filter((c) => c.kind === kind)
                .map((c) => (
                  <li key={c.id} className={`flex items-center gap-2 py-1 ${c.hidden ? "opacity-50" : ""}`}>
                    <Badge icon={c.icon} color={c.color} size={16} />
                    <span className="flex-1 truncate text-sm">
                      {c.parentId ? "↳ " : ""}
                      {c.name}
                    </span>
                    <Button variant="ghost" aria-label={`Sửa ${c.name}`} onClick={() => setForm(c)}>
                      <Pencil size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`${c.hidden ? "Hiện" : "Ẩn"} ${c.name}`}
                      onClick={() => hide.mutate(c)}
                    >
                      {c.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
                    </Button>
                  </li>
                ))}
            </ul>
          </div>
        ))
      )}
      {form === "new" && <NewCategory fields={fields} onClose={() => setForm(null)} />}
      {form && form !== "new" && (
        <EntityForm
          title="Sửa danh mục"
          onClose={() => setForm(null)}
          fields={fields(form.kind, form.id)}
          initial={{ name: form.name, icon: form.icon, color: form.color, parentId: form.parentId ?? "" }}
          submit={(p) => api(`/categories/${form.id}`, "PATCH", p)}
        />
      )}
    </Card>
  );
}

function NewCategory({ fields, onClose }: { fields: (kind: string) => FieldDef[]; onClose: () => void }) {
  const [kind, setKind] = useState<"expense" | "income" | null>(null);
  if (!kind)
    return (
      <div className="flex gap-2">
        <Button onClick={() => setKind("expense")}>Danh mục chi</Button>
        <Button onClick={() => setKind("income")}>Danh mục thu</Button>
        <Button variant="ghost" onClick={onClose}>
          Hủy
        </Button>
      </div>
    );
  return (
    <EntityForm
      title="Thêm danh mục"
      onClose={onClose}
      fields={fields(kind)}
      initial={{ name: "", icon: "tag", color: "#6366f1", parentId: "" }}
      submit={(p) => api("/categories", "POST", { ...p, kind })}
    />
  );
}

export default function Settings({ me }: { me: Me }) {
  const q = useSettings();
  const usage =
    useApi<Array<{ day: string; requests: number; inputTokens: number; outputTokens: number; cacheHits: number }>>(
      "/settings/ai-usage",
    );
  const confirm = useConfirm();
  const toast = useToast();
  const [wipe, setWipe] = useState("");
  const save = useAction((patch: object) => api("/settings", "PATCH", patch), "Đã lưu cài đặt");
  const dl = useAction(() => download("/export/backup.json", "finance-backup.json"));
  const restore = useAction(async (file: File) => {
    if (
      !(await confirm(
        "Khôi phục sẽ THAY THẾ toàn bộ ví, giao dịch, ngân sách, tiết kiệm và dịch vụ hiện tại.",
        "Khôi phục",
      ))
    )
      return;
    await api("/export/restore", "POST", JSON.parse(await file.text()));
    toast("Đã khôi phục dữ liệu");
  });
  const logout = useAction(async (all: boolean) => {
    await api(all ? "/auth/logout-all" : "/auth/logout", "POST");
    location.assign("/login");
  });
  const destroy = useAction(async () => {
    await api("/settings/delete-account", "POST", { confirm: wipe });
    location.assign("/login");
  });
  if (q.isLoading) return <Skeleton rows={6} />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const s = q.data;
  const hour = (k: "reportHour" | "reminderHour", label: string) => (
    <Field label={label}>
      <Select value={s[k]} onChange={(e) => save.mutate({ [k]: Number(e.target.value) })}>
        {Array.from({ length: 24 }, (_, h) => (
          <option key={h} value={h}>
            {h}:00
          </option>
        ))}
      </Select>
    </Field>
  );
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Cài đặt</h1>
      <Card title="Hồ sơ">
        <p className="text-sm">
          {[me.firstName, me.lastName].filter(Boolean).join(" ")} {me.username ? `@${me.username}` : ""}
        </p>
      </Card>
      <Card title="Chung">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Múi giờ">
            <Select value={s.timezone} onChange={(e) => save.mutate({ timezone: e.target.value })}>
              {[
                ...new Set([
                  s.timezone,
                  "Asia/Ho_Chi_Minh",
                  "Asia/Tokyo",
                  "Asia/Singapore",
                  "Europe/London",
                  "America/New_York",
                  "UTC",
                ]),
              ].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </Select>
          </Field>
          <Field label="Giao diện">
            <Select value={s.theme} onChange={(e) => save.mutate({ theme: e.target.value })}>
              <option value="system">Theo hệ thống / Telegram</option>
              <option value="light">Sáng</option>
              <option value="dark">Tối</option>
            </Select>
          </Field>
          {hour("reportHour", "Giờ gửi báo cáo")}
          {hour("reminderHour", "Giờ nhắc thanh toán")}
        </div>
      </Card>
      <Card title="Thông báo Telegram">
        <div className="grid gap-2 sm:grid-cols-2">
          {TOGGLES.map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s[k]} onChange={(e) => save.mutate({ [k]: e.target.checked })} />
              {l}
            </label>
          ))}
        </div>
      </Card>
      <Card title="AI (Gemini)">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={s.aiEnabled}
            disabled={!s.aiAvailable && !s.aiEnabled}
            onChange={(e) => save.mutate({ aiEnabled: e.target.checked })}
          />
          Dùng AI cho câu nhập phức tạp
        </label>
        <p className="mt-1 text-xs text-muted">
          {s.aiAvailable
            ? "Chỉ câu bạn nhập (đã che số dài/email) được gửi tới Gemini. AI chỉ đề xuất, bạn luôn xác nhận."
            : "Máy chủ chưa cấu hình Gemini. Mọi chức năng khác vẫn hoạt động."}
        </p>
        {!!usage.data?.length && (
          <ul className="mt-2 text-xs text-muted">
            {usage.data.slice(0, 7).map((u) => (
              <li key={u.day}>
                {u.day}: {u.requests} lượt · {u.inputTokens}+{u.outputTokens} token · {u.cacheHits} cache
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Categories />
      <Card title="Dữ liệu của bạn">
        <div className="flex flex-wrap items-end gap-3">
          <Button variant="outline" onClick={() => dl.mutate(undefined)}>
            <Download size={16} />
            Tải backup JSON
          </Button>
          <Field label="Khôi phục từ backup">
            <Input
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) restore.mutate(f);
                e.target.value = "";
              }}
            />
          </Field>
        </div>
        <div className="mt-4 border-t border-border pt-3">
          <p className="mb-2 text-sm text-expense">
            Xóa vĩnh viễn tài khoản và toàn bộ dữ liệu. Gõ XOA TAT CA để mở khóa.
          </p>
          <div className="flex gap-2">
            <Input aria-label="Xác nhận xóa" value={wipe} onChange={(e) => setWipe(e.target.value)} />
            <Button
              variant="danger"
              disabled={wipe !== "XOA TAT CA"}
              onClick={async () => {
                if (await confirm("Hành động này không thể hoàn tác.", "Xóa vĩnh viễn")) destroy.mutate(undefined);
              }}
            >
              Xóa
            </Button>
          </div>
        </div>
      </Card>
      {!tg() && (
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => logout.mutate(false)}>
            <LogOut size={16} />
            Đăng xuất
          </Button>
          <Button variant="ghost" onClick={() => logout.mutate(true)}>
            Đăng xuất mọi thiết bị
          </Button>
        </div>
      )}
    </div>
  );
}
