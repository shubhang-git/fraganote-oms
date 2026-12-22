'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Form } from '@/components/form';
import { Gate } from '@/components/gate';
import { api } from '@/lib/api';

export default function Setup() {
  const router = useRouter();
  useEffect(() => { api.get('/setup').then((r) => !r.needed && router.replace('/login')).catch(() => {}); }, [router]);
  return (
    <Gate title="Set up your company" sub="This creates your company and the first Super Admin. It can be done once.">
      <Form action="Create company" fields={[
        { key: 'legal_name', label: 'Legal company name', required: true, wide: true },
        { key: 'company_code', label: 'Short code', required: true, hint: 'For example FRG' },
        { key: 'name', label: 'Your name', required: true, auto: 'name' },
        { key: 'email', label: 'Your email', type: 'email', required: true, wide: true, auto: 'username' },
        { key: 'password', label: 'Password', type: 'password', required: true, wide: true, auto: 'new-password', hint: 'At least 12 characters. A few random words work well' },
        { key: 'setup_token', label: 'Setup token', type: 'password', required: true, wide: true, hint: 'SETUP_TOKEN from the .env file on your server' },
      ]} submit={async (v) => { await api.post('/setup', v); router.replace('/'); }} />
    </Gate>
  );
}
