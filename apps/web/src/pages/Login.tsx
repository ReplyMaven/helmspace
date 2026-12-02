import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Checkbox } from '../components/controls';
import { AuthLayout } from '../components/AuthLayout';
import { useMe, useSetup } from '../data';
import { errorMessage, prefixFor } from '../lib';
import { DocTitle } from '../components/Meta';

export function Login() {
  const params = new URLSearchParams(location.search);
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'' | 'send' | 'verify'>('');
  const codeField = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const setup = useSetup();
  const me = useMe();
  if (setup.data?.needed) return <Navigate to="/setup" replace />;
  if (me.data) return <Navigate to="/app" replace />;

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const again = step === 'code';
    setBusy('send');
    setError('');
    setNotice('');
    try {
      await api.post('/api/auth/code', { email: email.trim() });
      setStep('code');
      if (again) {
        setCode('');
        setNotice('A new code is on its way. Use the newest email.');
        codeField.current?.focus();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('verify');
    setError('');
    setNotice('');
    try {
      await api.post('/api/auth/verify', { email: email.trim(), code: code.replace(/\s/g, '') });
      // A new session: nothing cached for whoever used this tab before may show.
      qc.clear();
      navigate('/app', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy('');
      // Ready to retype: the wrong code is selected, not left in the way.
      requestAnimationFrame(() => codeField.current?.select());
    }
  };

  return (
    <AuthLayout>
      <DocTitle title="Sign in" />
        {step === 'email' ? (
          <form onSubmit={send} className="au-form" style={{ gap: 28 }}>
            <div className="au-head">
              <h1 className="au-title">Sign in to Helmspace</h1>
            </div>
            <div className="au-form">
              <div>
                <label className="au-label" htmlFor="email">Email</label>
                <input id="email" className="au-input" type="email" required autoFocus autoComplete="email" placeholder="you@company.com" value={email} readOnly={!!busy} onChange={(e) => setEmail(e.target.value)} />
              </div>
              {error && <p className="au-error" role="alert">{error}</p>}
              <button className="btn btn-primary lg block" disabled={!!busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a code'}</button>
            </div>
          </form>
        ) : (
          <form onSubmit={verify} className="au-form" style={{ gap: 28 }}>
            <div className="au-head">
              <h1 className="au-title">Check your email</h1>
              <p className="au-body">If <b>{email}</b> can sign in, a code is on its way. It expires in 10 minutes.</p>
            </div>
            <div className="au-form">
              <div>
                <label className="au-label" htmlFor="code">6-digit code</label>
                <input
                  ref={codeField} id="code" className="au-input code" inputMode="numeric" autoComplete="one-time-code" required autoFocus maxLength={7} placeholder="000000"
                  aria-invalid={!!error || undefined} aria-describedby={error ? 'code-error' : undefined}
                  value={code} onChange={(e) => { setCode(e.target.value.replace(/[^\d ]/g, '')); setError(''); }}
                />
              </div>
              {error && <p id="code-error" className="au-error" role="alert">{error}</p>}
              {notice && !error && <p className="au-foot" role="status">{notice}</p>}
              <button className="btn btn-primary lg block" disabled={!!busy || code.replace(/\s/g, '').length !== 6}>{busy === 'verify' ? 'Signing in…' : 'Continue'}</button>
            </div>
            <div className="au-links">
              <button type="button" className="au-link" onClick={() => { setStep('email'); setCode(''); setError(''); setNotice(''); }}>Use another email</button>
              <button type="button" className="au-link" onClick={() => void send()} disabled={!!busy}>{busy === 'send' ? 'Sending…' : 'Send a new code'}</button>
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
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const setup = useSetup();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const key = form.key || prefixFor(form.workspaceName);
  if (setup.data && !setup.data.needed) return <Navigate to="/app" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ slug: string }>('/api/setup', { ...form, key, allowDomainRequests: !!domain && allowDomain, starterTasks: true });
      // Signed in as the new owner: nothing cached from before may show.
      qc.clear();
      navigate(`/w/${res.slug}/tasks`, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <AuthLayout wide>
      <DocTitle title="Set up" />
      <form className="au-form" onSubmit={submit} style={{ gap: 28 }}>
        <div className="au-head">
          <h1 className="au-title">Set up Helmspace</h1>
        </div>
        <section className="au-form">
          <h2 style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Workspace</h2>
          <div>
            <label className="au-label" htmlFor="sc">Setup code</label>
            <input id="sc" className="au-input mono" required autoComplete="off" value={form.setupCode} onChange={set('setupCode')} />
          </div>
          <div>
            <label className="au-label" htmlFor="wn">Workspace name</label>
            <input id="wn" className="au-input" required placeholder="Acme Marketing" value={form.workspaceName} onChange={set('workspaceName')} />
          </div>
          <div>
            <label className="au-label" htmlFor="wk">Task prefix</label>
            <input id="wk" className="au-input mono" placeholder={prefixFor(form.workspaceName)} maxLength={6} aria-describedby="wk-hint" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} />
            <p id="wk-hint" className="au-hint">2 to 6 letters. Tasks are numbered like <span className="mono">{key}-1</span>{form.key ? '' : ', or type your own'}.</p>
          </div>
        </section>
        <section className="au-form">
          <h2 style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Your account</h2>
          <div>
            <label className="au-label" htmlFor="yn">Your name</label>
            <input id="yn" className="au-input" required autoComplete="name" value={form.name} onChange={set('name')} />
          </div>
          <div>
            <label className="au-label" htmlFor="ye">Your email</label>
            <input id="ye" className="au-input" type="email" required autoComplete="email" placeholder="you@company.com" value={form.email} onChange={set('email')} />
          </div>
          {domain && (
            <Checkbox checked={allowDomain} onChange={setAllowDomain}
              label={<span style={{ color: 'var(--text-2)' }}>Let people at <span className="mono">@{domain}</span> ask to join</span>} />
          )}
        </section>
        <div className="au-form">
          {error && <p className="au-error" role="alert">{error}</p>}
          <button className="btn btn-primary lg block" disabled={busy}>{busy ? 'Creating…' : 'Create workspace'}</button>
        </div>
      </form>
    </AuthLayout>
  );
}
