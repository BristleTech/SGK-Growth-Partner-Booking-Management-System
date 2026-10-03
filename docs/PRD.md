Technical Specification V1.0.

You now have:

1. Final Prototype V0.5 ✅
SGK Growth Partner Prototype (3).html

2. PRD V1.0 ✅
Defines what the product must do.

3. Technical Specification V1.0 ← NEXT

This defines exactly how developers will build it.

I would do it in this order

Step 1 — Freeze the remaining business decisions

Before coding, we should close the few open items from Claude's final freeze:

Guest email: optional or mandatory
Minimum age
KYC document rules
KYC retention/masking
Rejected-partner resubmission
Final cabin descriptions
Reschedule Reference ID behavior
GP ID format
Booking window
Pending expiry
Grace period
No-show rule
One booking per GP per day

Don't start coding until these are locked.

Step 2 — Technical Specification V1.0

I'll create the complete technical document covering:

System architecture
Frontend architecture
Backend architecture
Database schema
Entity relationships
API endpoints
Authentication
RBAC/permissions
Booking engine
Slot-locking/concurrency
Approval engine
Admin confirmation engine
Alternative-slot holds
Background jobs
Notifications
QR generation/scanning
KYC storage/security
Audit logs
Reports
Error handling
Production settings
Deployment architecture
Backup/recovery
Testing requirements

Step 3 — Database design

Then we turn the technical specification into the actual schema:

GrowthPartner → KYC → Guest → Booking → Cabin → Slot → Approval → CheckIn → Completion → Notification → AuditLog

Step 4 — API contract

For example:

POST /auth/otp/request
POST /auth/otp/verify

POST /growth-partners/register
POST /growth-partners/{id}/kyc
POST /growth-partners/{id}/activate

GET /cabins
GET /availability

POST /bookings
GET /bookings/{id}
POST /bookings/{id}/cancel
POST /bookings/{id}/reschedule

POST /bookings/{id}/leadership/approve
POST /bookings/{id}/leadership/reject
POST /bookings/{id}/leadership/suggest-slot

POST /bookings/{id}/admin/confirm
POST /bookings/{id}/check-in
POST /bookings/{id}/complete

Those are examples—the final API list should come from the technical specification rather than being invented prematurely.

Step 5 — Development

Only then give the complete package to your developer/AI coding agent:

Prototype + PRD + Technical Specification + Database Schema + API Contract
