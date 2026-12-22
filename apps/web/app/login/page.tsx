'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Form } from '@/components/form';
import { Gate } from '@/components/gate';
import { api, ApiError } from '@/lib/api';

export default function Login() {
  const router = useRouter();
  const [mfa, setMfa] = useState(false);
  useEffect(() => { api.get('/setup').then((r) => r.needed && router.replace('/setup')).catch(() => {}); }, [router]);
  return (
    <Gate title="Sign in">
      <Form action="Sign in" fields={[
        { key: 'email', label: 'Email', type: 'email', required: true, wide: true, auto: 'username' },
        { key: 'password', label: 'Password', type: 'password', required: true, wide: true, auto: 'current-password' },
        { key: 'code', label: 'Authenticator code', required: true, wide: true, auto: 'one-time-code', hint: 'The 6 digits shown in your authenticator app', show: () => mfa },
      ]} submit={async (v) => {
        try {
          await api.post('/auth/login', { email: v.email, password: v.password, code: mfa ? v.code : undefined });
          router.replace('/');
        } catch (e) {
          if (e instanceof ApiError && e.code === 'MFA_REQUIRED' && !mfa) return setMfa(true);
          throw e;
        }
      }} />
      <p className="mt-4 text-sm text-muted">Forgotten your password? Ask an admin to reset it from the Users screen.</p>
    </Gate>
  );
}
