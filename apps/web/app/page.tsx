import Link from 'next/link';
import { AuthCard } from '../components/AuthCard';

/** Entry page: Growth Partner registration and log in, and staff log in. */
export default function Home() {
  return (
    <AuthCard>
      <div className="head">
        <h1 className="h2">SGK Growth Partner Platform</h1>
        <p className="body-sm">Book a private meeting cabin at SGK and track your requests.</p>
      </div>
      <Link className="btn btn-primary" href="/register">Register as a Growth Partner</Link>
      <Link className="btn btn-outline" href="/login">Growth Partner log in</Link>
      <Link className="btn btn-outline" href="/investor/login">Investor log in</Link>
      <Link className="btn btn-outline" href="/staff/login">SGK staff log in</Link>
      <p className="caption center"><Link className="link" href="/privacy">Privacy policy</Link> · <Link className="link" href="/delete-account">Delete account</Link></p>
    </AuthCard>
  );
}
