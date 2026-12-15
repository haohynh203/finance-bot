import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { CategoryDto, SettingsDto, WalletDto } from "../lib/types";
import { useToast } from "./toast";

/** keepPrevious: show the old result while a changed filter loads, instead of flashing a skeleton. */
export const useApi = <T>(path: string, { enabled = true, keepPrevious = false } = {}) =>
  useQuery({
    queryKey: [path],
    queryFn: () => api<T>(path),
    enabled,
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
export const useWallets = () => useApi<WalletDto[]>("/wallets");
export const useCategories = () => useApi<CategoryDto[]>("/categories");
export const useSettings = () => useApi<SettingsDto & { aiAvailable: boolean }>("/settings");

/** Mutation that refreshes all server data and reports errors as toasts. */
export function useAction<V>(fn: (v: V) => Promise<unknown>, success?: string, onDone?: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      if (success) toast(success);
      onDone?.();
    },
    onError: (e: Error) => toast(e.message, "error"),
  });
}
