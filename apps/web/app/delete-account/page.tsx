import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '../../components/AuthCard';
import { BackIcon } from '../../components/BackLink';

export const metadata: Metadata = { title: 'Delete your account — SGK Growth Partner' };

const OFFICER = 'muralicp101@gmail.com';
const MAIL = `mailto:${OFFICER}?subject=${encodeURIComponent('Delete my SGK Growth Partner account')}&body=${encodeURIComponent(
  'Please delete my SGK account and the personal data linked to it.\n\nFull name:\nRegistered mobile number:\nAccount type (Growth Partner / Investor):\n',
)}`;

/**
 * Public page (no sign-in) that Google Play requires for apps where people can register: how to ask for the account and
 * its data to be deleted. The contact, reply time and retention periods are the ones in the approved privacy policy
 * (lib/privacy-policy.ts); keep the two in step.
 */
export default function DeleteAccount() {
  return (
    <AuthCard wide>
      <article className="policy">
        <div className="head">
          <h1 className="h2">Delete your account</h1>
          <p className="body-sm">For the SGK Growth Partner app and website, by Shri Guru Keshav Projects Pvt Ltd.</p>
        </div>
        <section>
          <h2 className="section-title">How to ask</h2>
          <ol>
            <li>Email our Grievance Officer at <a className="link" href={MAIL}>{OFFICER}</a> from the email address on your account.</li>
            <li>Write your full name, your registered mobile number, and whether you are a Growth Partner or an investor.</li>
            <li>We may ask you to confirm your identity. We respond within 30 days.</li>
          </ol>
          <p><a className="btn btn-primary" href={MAIL}>Email a deletion request</a></p>
        </section>
        <section>
          <h2 className="section-title">What is deleted, and what we keep for a time</h2>
          <p>Your account is closed and your personal data is deleted or made anonymous, except for records we must keep for these periods:</p>
          <ul>
            <li>Identity documents: 12 months after the account is closed.</li>
            <li>Bookings, guest details and check-in records: 3 years after the meeting date.</li>
            <li>Security and audit records: 3 years.</li>
            <li>Encrypted backups: 30 days.</li>
            <li>Anything else the law requires us to keep, for as long as the law requires.</li>
          </ul>
          <p>You can also ask us to delete only some of your data, without closing your account. See the <Link className="link" href="/privacy">privacy policy</Link>.</p>
        </section>
        <p><Link className="link" href="/"><BackIcon />Back to SGK Growth Partner Platform</Link></p>
      </article>
    </AuthCard>
  );
}
