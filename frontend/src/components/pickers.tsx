'use client';

import { useList } from '@/lib/hooks';
import type { Facility, Tenant } from '@/lib/types';
import { Select } from './ui/form';

/** Platform admins must pick the hospital whose data they are looking at. */
export function TenantPicker({
  value,
  onChange,
  label = 'Hospital',
}: {
  value: string;
  onChange: (id: string) => void;
  label?: string;
}) {
  const q = useList<Tenant>('tenants', { pageSize: 100 });
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-full sm:w-56">
      <option value="">{q.isLoading ? 'Loading hospitals…' : `Select ${label.toLowerCase()}`}</option>
      {q.data?.items.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </Select>
  );
}

export function FacilityPicker({
  tenantId,
  value,
  onChange,
  allowAll = true,
  enabled = true,
}: {
  tenantId?: string;
  value: string;
  onChange: (id: string) => void;
  allowAll?: boolean;
  enabled?: boolean;
}) {
  const q = useList<Facility>('facilities', { pageSize: 100, tenantId }, enabled);
  return (
    <Select aria-label="Facility" value={value} onChange={(e) => onChange(e.target.value)} className="w-full sm:w-52">
      {allowAll ? <option value="">All facilities</option> : <option value="">Select facility</option>}
      {q.data?.items.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </Select>
  );
}
