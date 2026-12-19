import type { Metadata } from 'next';
import { BackIcon } from '../../components/BackLink';
import Link from 'next/link';
import { AuthCard } from '../../components/AuthCard';
import { POLICY, POLICY_UPDATED } from '../../lib/privacy-policy';

export const metadata: Metadata = { title: 'Privacy policy — SGK Growth Partner Platform' };

/** Public privacy policy (DPDP Act 2023). Readable without signing in. Text: lib/privacy-policy.ts. */
export default function Privacy() {
  return (
    <AuthCard wide>
      <article className="policy">
        <div className="head">
          <h1 className="h2">Privacy policy</h1>
          <p className="body-sm">Last updated: {POLICY_UPDATED}</p>
        </div>
        {POLICY.map((s) => (
          <section key={s.heading}>
            <h2 className="section-title">{s.heading}</h2>
            {s.paragraphs?.map((p) => <p key={p}>{p}</p>)}
            {s.table && (
              <div className="table-wrap" tabIndex={0} role="region" aria-label={s.heading}>
                <table className="kvt">
                  <thead><tr>{s.table.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                  <tbody>{s.table.rows.map((r) => <tr key={r.join('|')}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )}
            {s.list && (s.ordered
              ? <ol>{s.list.map((i) => <li key={i}>{i}</li>)}</ol>
              : <ul>{s.list.map((i) => <li key={i}>{i}</li>)}</ul>)}
            {s.after?.map((p) => <p key={p}>{p}</p>)}
          </section>
        ))}
        <p><Link className="link" href="/"><BackIcon />Back to SGK Growth Partner Platform</Link></p>
      </article>
    </AuthCard>
  );
}
