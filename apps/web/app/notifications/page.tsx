'use client';
import { GpShell } from '../../components/GpShell';
import { NotificationList } from '../../components/Notifications';

/** V0.5 partner Notifications page. */
export default function Page() {
  return <GpShell>{() => <NotificationList eyebrow="Growth Partner" emptyText="Updates about your registration and bookings will appear here." />}</GpShell>;
}
