'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiRequest, type Paged } from './client-api';

type Query = Record<string, string | number | boolean | undefined | null>;

/** Paginated list query that keeps the previous page on screen while the next one loads. */
export function useList<T>(path: string, query: Query, enabled = true) {
  return useQuery({
    queryKey: ['list', path, query],
    queryFn: ({ signal }) => apiRequest<Paged<T>>(path, { query, signal }),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export interface FacilityOption {
  id: string;
  name: string;
}

/**
 * Facilities the user can pick from. Staff without facility:read (receptionist, lab, pharmacy) cannot call
 * the facilities API, so they use the facilities they are assigned to, which the API already limits them to.
 */
export function useFacilityOptions(assigned: FacilityOption[], canList: boolean): FacilityOption[] {
  const q = useList<FacilityOption>('facilities', { pageSize: 100 }, canList);
  return canList ? (q.data?.items ?? []) : assigned;
}
