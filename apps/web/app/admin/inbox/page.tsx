'use client';
import { AdminShell } from '../../../components/AdminShell';
import { NotificationList } from '../../../components/Notifications';

/** Approved Phase 9 design: Admin Notifications page (own notifications only). */
export default function Page() {
  return (
    <AdminShell need="booking.view.all">
      {() => <NotificationList eyebrow="Admin" emptyText="New booking requests, leadership responses and cancellations will appear here."
        scopeNote="Opening a notification marks it as read and goes to the booking or Growth Partner it is about." />}
    </AdminShell>
  );
}
