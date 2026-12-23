'use client';
import { InvestorShell } from '../../../components/InvestorShell';
import { NotificationList } from '../../../components/Notifications';

/** I11 Notifications. */
export default function Page() {
  return <InvestorShell>{() => <NotificationList eyebrow="Investor Portal" emptyText="Payments, returns and project news will appear here." />}</InvestorShell>;
}
