'use client';
import { LeaderShell } from '../../../components/LeaderShell';
import { NotificationList } from '../../../components/Notifications';

const TITLE: Record<string, string> = { MD: 'Managing Director', CEO: 'Chief Executive Officer', BDM: 'Business Development Manager' };

/** Approved Phase 9 design: Leader Notifications page — only requests addressed to this leader. */
export default function Page() {
  return (
    <LeaderShell>
      {(me) => <NotificationList eyebrow={TITLE[me.role] ?? me.role} emptyText="Requests addressed to you will appear here."
        scopeNote={`Only requests addressed to the ${TITLE[me.role] ?? me.role} appear here.`} />}
    </LeaderShell>
  );
}
