import {
  Banknote,
  Car,
  CircleEllipsis,
  Cpu,
  Gamepad2,
  Gift,
  Globe,
  GraduationCap,
  HandCoins,
  HeartPulse,
  Home,
  Landmark,
  Laptop,
  PiggyBank,
  Plane,
  PlusCircle,
  Receipt,
  Server,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Tag,
  Utensils,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export const ICONS: Record<string, LucideIcon> = {
  wallet: Wallet,
  banknote: Banknote,
  landmark: Landmark,
  smartphone: Smartphone,
  "piggy-bank": PiggyBank,
  utensils: Utensils,
  car: Car,
  "shopping-bag": ShoppingBag,
  "gamepad-2": Gamepad2,
  cpu: Cpu,
  "graduation-cap": GraduationCap,
  "heart-pulse": HeartPulse,
  home: Home,
  receipt: Receipt,
  sparkles: Sparkles,
  server: Server,
  globe: Globe,
  "circle-ellipsis": CircleEllipsis,
  gift: Gift,
  "hand-coins": HandCoins,
  laptop: Laptop,
  "plus-circle": PlusCircle,
  plane: Plane,
  tag: Tag,
};

export function Badge({ icon, color, size = 18 }: { icon?: string | null; color?: string | null; size?: number }) {
  const I = ICONS[icon ?? ""] ?? Tag;
  const c = color ?? "#94a3b8";
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-lg" style={{ background: `${c}22`, color: c }}>
      <I size={size} />
    </span>
  );
}
