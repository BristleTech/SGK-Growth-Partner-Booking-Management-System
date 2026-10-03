import Link from 'next/link';
import { AuthCard } from '../components/AuthCard';

/** Placeholder home until the public pages are built. */
export default function Home() {
  return (
    <AuthCard>
      <div className="head">
        <h1 className="h2">SGK Growth Partner Platform</h1>
        <p className="body-sm">The booking screens are not built yet.</p>
      </div>
      <Link className="btn btn-primary" href="/register">Register as a Growth Partner</Link>
      <Link className="btn btn-outline" href="/login">Growth Partner log in</Link>
      <Link className="btn btn-outline" href="/staff/login">SGK staff log in</Link>
    </AuthCard>
  );
}
