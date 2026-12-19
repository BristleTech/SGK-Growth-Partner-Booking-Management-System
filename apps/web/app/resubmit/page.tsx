'use client';
import { PageLoading } from '../../components/PageLoading';
import { BackIcon } from '../../components/BackLink';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { PartnerForm, PartnerFormResult } from '../../components/PartnerForm';
import { api, apiForm, ApiCallError } from '../../lib/api';
import { PartnerMe } from '../../lib/me';

/** V0.5 "resubmit" (P3-6 = A): the registration form pre-filled; everything can be corrected except the mobile number. */
export default function Resubmit() {
  const router = useRouter();
  const [me, setMe] = useState<PartnerMe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string> | undefined>();

  useEffect(() => {
    api<PartnerMe>('/growth-partners/me')
      .then((m) => (m.status === 'REJECTED' ? setMe(m) : router.replace('/account')))
      .catch(() => router.replace('/login'));
  }, [router]);

  async function submit(r: PartnerFormResult) {
    setBusy(true);
    setError(null);
    try {
      await apiForm('/growth-partners/me/resubmit', r.form);
      router.push('/account');
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED') setServerErrors((e.details?.fields as Record<string, string>) ?? {});
      else setError(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!me) return <PageLoading />;
  return (
    <AuthCard wide>
      <div className="head">
        <h1 className="h2">Update and resubmit</h1>
        <p className="body-sm">Correct your details or documents, then resubmit for activation.</p>
      </div>
      {me.rejectionReason && <div className="banner banner-error"><b>Reason:</b> {me.rejectionReason}</div>}
      {error && <div className="banner banner-error" role="alert">{error}</div>}
      <PartnerForm
        mode="resubmit"
        initial={{
          fullName: me.fullName, mobile: me.mobile.replace(/^\+91/, ''), email: me.email, age: String(me.age), gender: me.gender,
          categoryId: String(me.categoryId), categoryOther: me.categoryOther ?? '',
        }}
        existingDocs={me.kycDocuments.map((d) => d.documentType).filter((t) => t !== 'BANK_PROOF' && t !== 'SIGNATURE')}
        existingPhotoUrl={me.profileImageUrl}
        serverErrors={serverErrors}
        emailLocked={!!me.emailVerified}
        busy={busy}
        submitLabel="Resubmit for activation"
        onSubmit={submit}
        footer={<button type="button" className="link center" onClick={() => router.push('/account')}><BackIcon />Back</button>}
      />
    </AuthCard>
  );
}
