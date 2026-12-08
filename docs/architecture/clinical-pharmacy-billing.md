# Clinical, laboratory, pharmacy and billing (Phase 4)

## Clinical record integrity
- An **encounter** is created from a checked-in appointment by that appointment's doctor (one per visit,
  enforced by a unique `appointmentId`). Completing it closes the record and completes the appointment.
- Writes while OPEN: vitals (doctor/nurse), consultation notes, diagnoses, prescriptions, lab orders (encounter's
  doctor only). After COMPLETED these return 409; corrections use amendments.
- **Nothing clinical is edited in place.**
  - Notes and diagnoses: amend inserts a new row (`supersedesId`, reason required) and stamps the old one
    `supersededAt`. A version can be superseded once (unique `supersedesId`), so concurrent amendments conflict.
  - Vitals: voided with a reason (kept, flagged), then re-entered.
  - Lab results: versioned the same way; at most one live row per order (partial unique index).
- A diagnosis can be withdrawn as `enteredInError`; completion requires at least one live diagnosis.
- Reads of encounters and patient history are audited; audit metadata never contains clinical content.

## Laboratory
ORDERED → SAMPLE_COLLECTED → IN_PROCESS → RESULT_ENTERED → APPROVED (or CANCELLED before processing).
Approval needs a different person from the one who entered the result (four-eyes). Clinicians only see
**approved** results; amending an approved result withdraws it from clinicians until re-approved.

## Pharmacy
- Catalogue is tenant-wide; stock is per facility and per batch with expiry.
- Dispensing locks the prescription row, allocates earliest-expiry unexpired batches (FEFO), and decrements each
  batch with a guarded update. `CHECK (quantityOnHand >= 0)` is the last line of defence.
- Every change writes a `StockMovement`; the ledger sums to the batch quantity (tested).
- Dispensing must use the prescribed catalogue item; over-dispensing and expired stock are refused.

## Billing
- Money is integer paise; totals are computed server-side; clients cannot send totals.
- DRAFT invoices are editable (version-checked). ISSUED invoices are numbered and immutable.
- Payments: row-locked, bounded by balance, idempotent via `Idempotency-Key`, sequential receipt numbers.
- Refunds: requested against a payment, capped by what was paid minus pending/approved refunds,
  approved by a different person (billing staff or hospital admin). Paid invoices cannot be cancelled.
- Database CHECKs back the rules: `amountPaid <= total`, `amountRefunded <= amountPaid`, positive amounts.

## Known gaps
- No allergy or drug-interaction checks; no insurance/TPA or tax (GST) handling; single currency (INR).
- No stock transfers between facilities or purchase orders; no supplier model.
- No patient-facing records; no document/report upload (MedicalReport) yet.
- Invoices are not auto-generated from prescriptions or lab orders.
- Billing lists/refund approval screens on mobile are basic; no PDF receipts.
