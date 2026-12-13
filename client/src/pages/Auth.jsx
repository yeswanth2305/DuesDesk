import { useState, useSyncExternalStore } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, BadgeCheck, FileText, Wallet } from 'lucide-react';
import { api, apiError } from '../api/http.js';
import { getSession, setSession, subscribeSession } from '../api/session.js';
import { Brand, ErrorMessage } from '../components.jsx';

export default function Auth({ register = false }) {
  const session = useSyncExternalStore(subscribeSession, getSession);
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const destination = location.state?.from || '/';

  if (session) return <Navigate to={destination} replace />;

  async function submit(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    try {
      const { data } = await api.post(register ? '/auth/register' : '/auth/login', fields, { publicAuth: true });
      setSession(data);
      navigate(destination, { replace: true });
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-layout">
    <aside className="auth-side">
      <Brand />
      <div>
        <h2>Invoicing and payments in one place.</h2>
        <ul className="auth-features">
          <li><FileText size={18} aria-hidden="true" /> Create GST invoices</li>
          <li><Wallet size={18} aria-hidden="true" /> Track outstanding balances</li>
          <li><BadgeCheck size={18} aria-hidden="true" /> Record full or partial payments</li>
        </ul>
      </div>
    </aside>
    <section className="auth-content">
      <div className="auth-card">
        <h1>{register ? 'Create your business account' : 'Sign in'}</h1>
        <p>{register ? 'Set up your workspace to start invoicing.' : 'Access your DuesDesk workspace.'}</p>
        <form className="form-stack" onSubmit={submit}>
          {register && <label>Business name<input name="name" autoComplete="organization" maxLength={150} required /></label>}
          <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
          <label>Password<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 12 : undefined} maxLength={128} required /></label>
          {register && <span className="field-hint">Use at least 12 characters.</span>}
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button primary" disabled={busy}>
            {busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}<ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
        <p className="auth-switch">
          {register ? 'Already have an account? ' : 'New to DuesDesk? '}
          <Link to={register ? '/login' : '/register'} state={location.state}>{register ? 'Sign in' : 'Create an account'}</Link>
        </p>
      </div>
    </section>
  </main>;
}
