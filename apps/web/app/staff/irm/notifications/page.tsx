'use client';
import { NotificationList } from '../../../../components/Notifications';
import { PmShell } from '../../../../components/PmShell';

/** The PM's notifications (sent back, published, exceptions, new sites). */
export default function Page() {
  return <PmShell>{() => <NotificationList eyebrow="Project Manager" emptyText="Reviews of your updates and new sites will appear here." />}</PmShell>;
}
