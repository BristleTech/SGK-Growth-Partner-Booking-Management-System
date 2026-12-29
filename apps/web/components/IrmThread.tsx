'use client';
import { istTime, ThreadMessage } from '../lib/irm';

/** A request's conversation: the opening message, then each reply, oldest first. */
export function Thread({ opening, openedAt, openedBy, thread, staff }: { opening: string; openedAt: string; openedBy: string; thread: ThreadMessage[]; staff?: boolean }) {
  return (
    <ol className="irm-thread" aria-label="Conversation">
      <li className="from-investor">
        <small className="caption">{openedBy} · {istTime(openedAt)}</small>
        <p>{opening}</p>
      </li>
      {thread.map((m) => (
        <li key={m.id} className={m.from === 'STAFF' ? 'from-sgk' : 'from-investor'}>
          <small className="caption">{m.name}{staff && m.staffName ? ` (${m.staffName})` : ''} · {istTime(m.at)}</small>
          <p>{m.body}</p>
        </li>
      ))}
    </ol>
  );
}
