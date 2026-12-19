# Guide for Accounts

Permissions: Record Advance and payments · Record Registration and Agreement · Account entry and close · Record commission payout ·
Set payment-stage dates and return schedules · PRM reports.

**GPL:** Advance (amount, date, mode, reference, receipt) → Registration (date, number, registered document) → Agreement (date,
signed copy) → **Close**: final agreed land price + account entry reference. The commission rate comes from the slab of the final
price. Nothing is due at Close itself: the commission is earned as investors pay for the land (see "Commission follows the money").

**GPI:** in Payment phases, **Mark received** per phase. If a phase was received during the review, the partner's Confirm moves the
investment straight to "Advance done"; otherwise the first phase received after the Confirm counts as the advance. Paying an unticked
phase early is allowed. Agreement (signed copy) → **Close** (account entry reference). The rate comes from the slab of the whole
investment amount. Returns: **Mark paid** on each return row when paid (after the Agreement). Overdue phases (past the end date, not
received) are flagged and you are told once; nothing is cancelled automatically.

**Payment phases:** a project starts with 4 phases. Admin can add more (up to 20) in the project's schedule; they must total 100%.

## Commission follows the money

Each investor phase payment you mark received (status Success) makes these lines at once:

- **GPI partner:** their rate × the payment, less TDS. Due as soon as the investment is at "Advance done" or later.
- **GPL partner** (the land deal the project came from): their rate × the land part of the payment, less TDS. The land part is the
  whole payment until the investments add up to the final land price; money beyond that is not land money and earns no GPL
  commission. Due once the land deal is closed. Closing the land deal makes the lines for payments already received.
- **Landowner:** the land part − the GPL commission − the GPI commission on that part (both before TDS). Shown on the land deal under
  **Landowner payments**.

Example: land ₹10 Cr, the investor pays 2 of 4 phases (₹5 Cr). The GPL and GPI partners are due commission on ₹5 Cr; the landowner
is due ₹5 Cr less both commissions. The rest follows when the next phases are received.

An SGK project that did not come from a land deal has only the GPI commission (no GPL, no landowner).

**Commission payout:** needs the partner's bank account (they add it in Projects → Payments). Choose which line you paid (phase and
payment), enter the paid date and UTR → Mark paid. Each line is paid on its own. The deal shows "Commission paid" when every line is
paid and all its money has come in. Only staff with payout permission see the full account number.

**Landowner payout:** on the land deal, **Record a landowner payment**: choose the payment, the date, how it was paid and the UTR.
Each line is recorded once.
