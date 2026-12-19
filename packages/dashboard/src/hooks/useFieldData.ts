'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { FieldSummary, PredictionResult } from '@/lib/types';

/** The signed-in account, used to scope fields to their owner. */
export function useAccount() {
  return useQuery({
    queryKey: ['me'],
    staleTime: 60_000,
    queryFn: async (): Promise<{ fieldIds: string[]; walletAddress?: string } | null> =>
      (await fetch('/api/auth/me').then((r) => r.json())).account,
  });
}

/** Fields joined with their latest observation + advisory prediction,
 *  sorted by risk descending.
 *
 *  Scoped to the fields this farmer owns — a farmer must never be offered
 *  someone else's field to claim against. */
export function useFieldSummaries() {
  const { data: account } = useAccount();
  const ownedIds = account?.fieldIds ?? [];

  return useQuery({
    queryKey: ['field-summaries', ownedIds.join(',')],
    enabled: Boolean(account),
    staleTime: 30_000,
    queryFn: async (): Promise<FieldSummary[]> => {
      // Already scoped to this account by the server; see /api/farm/fields.
      const fields = await api.getFields();
      const summaries = await Promise.all(
        fields.map(async (field): Promise<FieldSummary> => {
          let prediction: PredictionResult | null = null;
          try {
            const latest = await api.getLatest(field.field_id);
            prediction = await api.predict(field, latest);
          } catch {
            // ML degraded: map falls back to raw NDVI colouring (doc 05 §8).
          }
          const risk =
            prediction !== null
              ? Math.min(1, prediction.yield_impact_pct / 100)
              : field.latest_ndvi !== null
                ? Math.max(0, Math.min(1, (0.5 - field.latest_ndvi) * 2))
                : 0;
          return {
            ...field,
            risk,
            impact: prediction?.yield_impact_pct ?? 0,
            alerts: prediction?.hazards.length ?? 0,
            prediction,
          };
        })
      );
      return summaries.sort((a, b) => b.risk - a.risk);
    },
  });
}

export function useTimeseries(fieldId: string) {
  return useQuery({
    queryKey: ['timeseries', fieldId],
    staleTime: 30_000,
    queryFn: () => api.getTimeseries(fieldId),
  });
}

/** The farmer's own claim history. Never the whole ledger — see
 *  /api/farm/claims for why that distinction is not cosmetic. */
export function useClaims() {
  return useQuery({ queryKey: ['my-claims'], staleTime: 30_000, queryFn: api.myClaims });
}

export function usePolicy(fieldId: string) {
  return useQuery({
    queryKey: ['policy', fieldId],
    staleTime: 300_000,
    queryFn: () => api.getPolicy(fieldId),
  });
}

export function useRegistration(fieldId: string) {
  return useQuery({
    queryKey: ['registration', fieldId],
    staleTime: 0,
    queryFn: () => api.getRegistration(fieldId),
  });
}

export function useLedgerStatus() {
  return useQuery({
    queryKey: ['ledger-status'],
    staleTime: 15_000,
    refetchInterval: 15_000,
    queryFn: api.getLedgerStatus,
  });
}
