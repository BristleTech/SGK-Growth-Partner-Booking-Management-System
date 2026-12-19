'use client';
import Link from 'next/link';
import { GpShell } from '../../../components/GpShell';
import { PrmPartnerTabs } from '../../../components/PrmTabs';

/** Add project: choose a land deal (GPL) or an investment (GPI). The GPL form opened in Phase 2; GPI opens in Phase 4. */
function AddProject() {
  return (
    <>
      <PrmPartnerTabs />
      <div><span className="eyebrow">Add project</span><h1 className="h1">What are you bringing to SGK?</h1></div>
      <div className="prm-two">
      <section className="panel prm-choice">
        <div className="prm-card-top"><span className="badge badge-ok">GPL</span><span className="help">Land deal</span></div>
        <h2 className="section-title">A land parcel or project</h2>
        <p className="body-sm">You visited the land and met the owner. Share land details, documents, owner KYC and proof of your site visit.</p>
        <p className="help">You earn commission on the final agreed land price.</p>
        <Link className="btn btn-primary" href="/projects/gpl/new">Start land deal</Link>
        <span className="help">5 steps: Land · Documents · Owner · Site visit · Review. Keep the owner's KYC ready and be at the land for the site photo.</span>
      </section>
      <section className="panel prm-choice">
        <div className="prm-card-top"><span className="badge badge-info">GPI</span><span className="help">Investment</span></div>
        <h2 className="section-title">Invest in an SGK project</h2>
        <p className="body-sm">Choose a project SGK has published, after reading its verified legal checklist. Invest alone or with co-investors.</p>
        <p className="help">You earn commission on your investment amount.</p>
        <Link className="btn btn-primary" href="/projects/invest">Choose a project</Link>
        <span className="help">3 steps: Amount and payment stages · Investors (KYC for each) · Review. Keep each investor's photo, Aadhaar and PAN ready.</span>
      </section>
      </div>
      <p className="help">You can save either form as a draft and finish it later.</p>
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <AddProject />}</GpShell>;
}
