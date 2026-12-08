# Patients and OPD scheduling (Phase 3)

## Identity and duplicates
- UHID is minted server-side per tenant from `UhidSequence` using an atomic increment (row lock), so concurrent
  registrations never collide. Clients cannot supply a UHID.
- Duplicate check (same tenant only): name+DOB, name+phone, or phone+DOB. A hit returns `409 POSSIBLE_DUPLICATE`
  with masked candidates; the client resubmits with `confirmDuplicate: true` after review.
- ABHA identifiers are intentionally absent from `Patient`; they belong in a separate link table (ABDM phase).

## Time model
- A facility has an IANA timezone (default Asia/Kolkata). Schedules are weekly windows in facility-local minutes.
- Slots are grid-aligned: `(start - window.start) % slotMinutes == 0` and the slot fits inside the window.
- `Appointment.visitDate` is the facility-local calendar day; queues and tokens key on it.
- All time-dependent rules use an injectable `CLOCK` so tests can freeze time.

## Concurrency and integrity (enforced in PostgreSQL, not only in code)
- `Appointment_doctor_slot_live_key`: one live appointment per doctor per instant.
- `Appointment_patient_slot_live_key`: one live appointment per patient per instant.
- `Appointment_token_per_day_key`: unique token per facility/doctor/day.
  "Live" means status not CANCELLED/NO_SHOW, so cancelled slots are reusable.
- Booking is idempotent via `Idempotency-Key` (unique per tenant); reuse with different content is 409.
- Reschedule and status changes are guarded `updateMany` claims (`version` / expected status), so concurrent
  edits fail with 409 instead of overwriting each other.

## State machine
BOOKED → CHECKED_IN → IN_CONSULTATION → COMPLETED; BOOKED/CHECKED_IN → CANCELLED; BOOKED → NO_SHOW.
Terminal states cannot be left. COMPLETED is reached by the encounter workflow in Phase 4.
Every transition is appended to `AppointmentHistory`.

## Facility scoping
Hospital admins act tenant-wide. Everyone else must be assigned to the facility (`UserFacilityAssignment`);
foreign-tenant IDs return 404, same-tenant but unassigned facilities return 403 (or 404 for direct record lookups).

## Known gaps
- No waitlist, recurring appointments, or patient-facing booking.
- Schedule exceptions (leave days, holidays) are not modelled yet.
- DST gaps are not handled specially (Asia/Kolkata has no DST).
