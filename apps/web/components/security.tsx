'use client';
import QRCode from 'qrcode';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Form } from './form';
import { Button, Notice, useAction } from './ui';

export function ChangePassword() {
  const { refresh } = useSession();
  return <Form action="Change password" done="Password changed. Other devices were signed out" resetAfter fields={[
    { key: 'current', label: 'Current password', type: 'password', required: true, wide: true, auto: 'current-password' },
    { key: 'password', label: 'New password', type: 'password', required: true, wide: true, auto: 'new-password', hint: 'Do not include your name or email' },
  ]} submit={async (v) => { await api.post('/auth/password', v); await refresh(); }} />;
}

export function TwoStep() {
  const { me, refresh } = useSession();
  const { busy, run } = useAction();
  const [s, setS] = useState<{ secret: string; qr: string } | null>(null);
  if (me.user.mfa_enabled) return <div className="grid gap-3"><Notice tone="good">Two-step sign-in is on.</Notice><Form action="Turn off" done="Two-step sign-in is off" fields={[{ key: 'password', label: 'Your password', type: 'password', required: true, wide: true, auto: 'current-password' }]} submit={async (v) => { await api.post('/auth/mfa/disable', v); setS(null); await refresh(); }} /></div>;
  if (!s) return <div className="grid justify-items-start gap-3"><p>Sign-in will ask for a 6-digit code from an app such as Google Authenticator, as well as your password.</p><Button kind="main" busy={busy} onClick={() => run(async () => { const r = await api.post('/auth/mfa/start'); setS({ secret: r.secret, qr: await QRCode.toDataURL(r.url, { width: 200, margin: 2 }) }); })}>Set up</Button></div>;
  return <div className="grid gap-3"><p>Scan this with your authenticator app, then enter the code it shows.</p><img src={s.qr} alt="QR code for your authenticator app" width={200} height={200} className="rounded" />
    <details><summary className="cursor-pointer text-accent">Cannot scan?</summary><p className="mt-1">Enter this key by hand: <span className="code break-all">{s.secret}</span></p></details>
    <Form action="Turn on" done="Two-step sign-in is on" fields={[{ key: 'code', label: '6-digit code', required: true, wide: true, auto: 'one-time-code' }]} submit={async (v) => { await api.post('/auth/mfa/enable', v); await refresh(); }} /></div>;
}
