import { lazy, Suspense, type ComponentProps } from "react";
import { Skeleton } from "../components/ui";

/**
 * The chart library is the heaviest part of the app (about 130 kB compressed). Loading it on demand lets the
 * numbers and lists of a page appear first, and the charts fill in a moment later.
 */
const Cashflow = lazy(() => import("./charts").then((m) => ({ default: m.CashflowChart })));
const Category = lazy(() => import("./charts").then((m) => ({ default: m.CategoryChart })));
const Balance = lazy(() => import("./charts").then((m) => ({ default: m.BalanceChart })));

const fallback = <Skeleton rows={4} />;

export const CashflowChart = (p: ComponentProps<typeof Cashflow>) => (
  <Suspense fallback={fallback}>
    <Cashflow {...p} />
  </Suspense>
);
export const CategoryChart = (p: ComponentProps<typeof Category>) => (
  <Suspense fallback={fallback}>
    <Category {...p} />
  </Suspense>
);
export const BalanceChart = (p: ComponentProps<typeof Balance>) => (
  <Suspense fallback={fallback}>
    <Balance {...p} />
  </Suspense>
);
