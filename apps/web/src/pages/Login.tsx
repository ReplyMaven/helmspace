import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { AuthLayout } from '../components/AuthLayout';
import { DocTitle } from '../components/Meta';
import { PrefixField } from '../components/Workspace';
import { useMe, useSetup } from '../data';
import { useAsyncForm, useFocusLater } from '../hooks';
import { prefixFor } from '../lib';
import { Button, Checkbox, ErrorText, Field, Hint, PageTitle, Section, TextInput } from '../ui';

export function Login() {
  const params = new URLSearchParams(location.search);
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [notice, setNotice] = useState('');
  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const focusLater = useFocusLater();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const setup = useSetup();
  const me = useMe();

  // Sends a code: the first, or a new one from the code step.
  const send = useAsyncForm(async () => {
    const again = step === 'code';
    verify.clearError();
    setNotice('');
    await api.post('/api/auth/code', { email: email.trim() });
    return again;
  }, {
    onDone: (again) => {
      setStep('code');
      if (!again) return;
      setCode('');
      setNotice('A new code is on its way. Use the newest email.');
      focusLater(codeField);
    },
  });
  const verify = useAsyncForm(async () => {
    send.clearError();
    setNotice('');
    try {
      await api.post('/api/auth/verify', { email: email.trim(), code: code.replace(/\s/g, '') });
    } catch (e) {
      // Ready to retype: the wrong code is selected, not left in the way.
      focusLater(codeField, { select: true });
      throw e;
    }
  }, {
    // A new session: nothing cached for whoever used this tab before may show.
    onDone: () => { qc.clear(); navigate('/app', { replace: true }); },
  });
  const busy = send.busy || verify.busy;
  const error = verify.error || send.error;
  const clearErrors = () => { send.clearError(); verify.clearError(); };

  // Each step starts in its field.
  useEffect(() => { focusLater(step === 'email' ? emailField : codeField); }, [step, focusLater]);

  if (setup.data?.needed) return <Navigate to="/setup" replace />;
  if (me.data) return <Navigate to="/app" replace />;

  return (
    <AuthLayout>
      <DocTitle title="Sign in" />
        {step === 'email' ? (
          <form onSubmit={send.onSubmit} className="au-stack">
            <div className="au-head">
              <PageTitle>Sign in to Helmspace</PageTitle>
            </div>
            <div className="au-form">
              <Field label="Email" error={error}>
                {(w) => (
                  <TextInput {...w} ref={emailField} type="email" required autoComplete="email" placeholder="you@company.com" value={email} readOnly={busy}
                    onChange={(e) => setEmail(e.target.value)} />
                )}
              </Field>
              <Button type="submit" variant="primary" size="lg" block disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a code'}</Button>
            </div>
          </form>
        ) : (
          <form onSubmit={verify.onSubmit} className="au-stack">
            <div className="au-head">
              <PageTitle>Check your email</PageTitle>
              <p className="au-body">If <b>{email}</b> can sign in, a code is on its way. It expires in 10 minutes.</p>
            </div>
            <div className="au-form">
              <Field label="6-digit code" error={error}>
                {(w) => (
                  <TextInput {...w} ref={codeField} size="lg" mono className="au-code" inputMode="numeric" autoComplete="one-time-code" required maxLength={7} placeholder="000000"
                    value={code} onChange={(e) => { setCode(e.target.value.replace(/[^\d ]/g, '')); clearErrors(); }} />
                )}
              </Field>
              {notice && !error && <div role="status"><Hint>{notice}</Hint></div>}
              <Button type="submit" variant="primary" size="lg" block disabled={busy || code.replace(/\s/g, '').length !== 6}>{verify.busy ? 'Signing in…' : 'Continue'}</Button>
            </div>
            <div className="au-links">
              <Button variant="link" onClick={() => { setStep('email'); setCode(''); clearErrors(); setNotice(''); }}>Use another email</Button>
              <Button variant="link" onClick={() => void send.submit()} disabled={busy}>{send.busy ? 'Sending…' : 'Send a new code'}</Button>
            </div>
          </form>
        )}
    </AuthLayout>
  );
}

/** First run: whoever holds the server's setup code creates the workspace. */
export function Setup() {
  const [form, setForm] = useState({ setupCode: '', workspaceName: '', key: '', email: '', name: '' });
  const [allowDomain, setAllowDomain] = useState(true);
  const domain = /@([^@\s]+\.[^@\s]+)$/.exec(form.email.trim().toLowerCase())?.[1];
  const navigate = useNavigate();
  const qc = useQueryClient();
  const setup = useSetup();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const key = form.key || prefixFor(form.workspaceName);
  const create = useAsyncForm(
    () => api.post<{ slug: string }>('/api/setup', { ...form, key, allowDomainRequests: !!domain && allowDomain, starterTasks: true }),
    // Signed in as the new owner: nothing cached from before may show.
    { onDone: (res) => { qc.clear(); navigate(`/w/${res.slug}/tasks`, { replace: true }); } },
  );
  if (setup.data && !setup.data.needed) return <Navigate to="/app" replace />;

  return (
    <AuthLayout wide>
      <DocTitle title="Set up" />
      <form className="au-stack" onSubmit={create.onSubmit}>
        <div className="au-head">
          <PageTitle>Set up Helmspace</PageTitle>
        </div>
        <Section title="Workspace" className="au-section">
          <Field label="Setup code">{(w) => <TextInput {...w} mono required autoComplete="off" value={form.setupCode} onChange={set('setupCode')} />}</Field>
          <Field label="Workspace name">{(w) => <TextInput {...w} required placeholder="Acme Marketing" value={form.workspaceName} onChange={set('workspaceName')} />}</Field>
          <PrefixField value={form.key} placeholder={prefixFor(form.workspaceName)} onChange={(v) => setForm({ ...form, key: v })}
            hint={<>2 to 6 letters. Tasks are numbered like <span className="mono">{key}-1</span>{form.key ? '' : ', or type your own'}.</>} />
        </Section>
        <Section title="Your account" className="au-section">
          <Field label="Your name">{(w) => <TextInput {...w} required autoComplete="name" value={form.name} onChange={set('name')} />}</Field>
          <Field label="Your email">{(w) => <TextInput {...w} type="email" required autoComplete="email" placeholder="you@company.com" value={form.email} onChange={set('email')} />}</Field>
          {domain && (
            <Checkbox checked={allowDomain} onChange={setAllowDomain}
              label={<span className="au-check">Let people at <span className="mono">@{domain}</span> ask to join</span>} />
          )}
        </Section>
        <div className="au-form">
          {create.error && <ErrorText>{create.error}</ErrorText>}
          <Button type="submit" variant="primary" size="lg" block disabled={create.busy}>{create.busy ? 'Creating…' : 'Create workspace'}</Button>
        </div>
      </form>
    </AuthLayout>
  );
}
