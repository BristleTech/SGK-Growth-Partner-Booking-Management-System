# PRM settings and reports

**Settings** (Admin only, Admin → PRM → Settings): suggestion lists for the GPL form, SGK offices (name, address, phone, map link)
used for office visits, commission slabs per type (GPL 3% up to ₹3 Cr / 4% above; GPI 1.5% / 2% — change as needed) and the TDS %.
Every change is in the audit log.

**Reports** (permission PRM reports, Admin → PRM → Reports): choose the period, then
Pipeline · Review ageing · GP performance · Investments · ROI schedule · Commission. Export all to Excel, PDF or Word.
Reports never include KYC, Aadhaar, PAN or bank numbers.

**Reminders** run every hour (worker job `prm-reminders`): go-ahead reminders on the configured days, and one notice per overdue
payment stage.
