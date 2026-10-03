'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LeaderShell } from '../../components/LeaderShell';
import { api } from '../../lib/api';
import { LEADER_NAME, STATUS_LABEL, statusClass } from '../../lib/booking';
import { clock12, longDate } from '../../lib/time';

interface Row { id: string; referenceId: string; status: string; date: string; cabin: string; slot: { start: string; end: string }; partnerName: string; guestCount: number; purpose: string | null }

/** V0.5 leader inbox: Waiting, History, For information. */
function Inbox({ role, name }: { role: string; name: string }) {
  const [tab, setTab] = useState('wait');
  const [data, setData] = useState<{ waiting: Row[]; history: Row[] } | null>(null);
  const [info, setInfo] = useState<Row[]>([]);
  useEffect(() => {
    api<{ waiting: Row[]; history: Row[] }>('/leadership/requests').then(setData).catch(() => undefined);
    api<{ items: Row[] }>('/leadership/for-information').then((r) => setInfo(r.items)).catch(() => undefined);
  }, []);
  const wait = data?.waiting ?? [];
  const list = tab === 'wait' ? wait : tab === 'info' ? info : data?.history ?? [];
  return (
    <>
      <div>
        <h1 className="h1">Hello, {name.split(' ')[0]}</h1>
        <p className="body-sm">{wait.length ? `${wait.length} meeting request${wait.length > 1 ? 's' : ''} waiting for your decision.` : 'Nothing is waiting for your decision.'} You decide requests addressed to the {LEADER_NAME[role]} only.</p>
      </div>
      <div className="panel">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'wait'} className={tab === 'wait' ? 'on' : ''} onClick={() => setTab('wait')}>Waiting ({wait.length})</button>
          <button role="tab" aria-selected={tab === 'hist'} className={tab === 'hist' ? 'on' : ''} onClick={() => setTab('hist')}>History ({data?.history.length ?? 0})</button>
          <button role="tab" aria-selected={tab === 'info'} className={tab === 'info' ? 'on' : ''} onClick={() => setTab('info')}>For information ({info.length})</button>
        </div>
        {tab === 'info' && <p className="help">Meetings where the partner asked for no specific person. SGK admin approved and confirmed them; shown here for leadership visibility. No action needed.</p>}
        <div className="bk-list">
          {list.map((r) => (
            <Link key={r.id} className="bk" href={`/leader/requests/${r.id}`}>
              <span className="main"><b>{r.partnerName} · {r.cabin}</b>
                <span className="help">{longDate(r.date)} · {clock12(r.slot.start)}–{clock12(r.slot.end)} · {r.guestCount} guest{r.guestCount > 1 ? 's' : ''}{r.purpose ? ` · ${r.purpose}` : ''}</span>
                <span className="help" style={{ fontFamily: 'var(--font-mono)' }}>{r.referenceId}</span></span>
              <span className={statusClass(r.status)}>{STATUS_LABEL[r.status]}</span>
            </Link>
          ))}
          {!list.length && <p className="help">Nothing here.</p>}
        </div>
      </div>
    </>
  );
}

export default function Page() {
  return <LeaderShell>{(me) => <Inbox role={me.role} name={me.fullName} />}</LeaderShell>;
}
