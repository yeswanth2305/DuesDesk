import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ReceiptText } from 'lucide-react';
import { apiError } from './api/http.js';

export function Brand() {
  return <div className="brand"><span className="brand-mark"><ReceiptText size={21} aria-hidden="true" /></span><span>DuesDesk</span></div>;
}

export function PageHeader({ title, children, action }) {
  return <header className="page-header">
    <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
    {action}
  </header>;
}

export function ErrorMessage({ children }) {
  return children ? <p className="alert" role="alert">{children}</p> : null;
}

export function Empty({ title, children }) {
  return <div className="empty">
    <span className="empty-icon"><ReceiptText size={22} aria-hidden="true" /></span>
    <strong>{title}</strong>
    {children}
  </div>;
}

export function useResource(load) {
  const [state, setState] = useState({ loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState((previous) => ({ ...previous, loading: true, error: '' }));
    load(controller.signal)
      .then((data) => { if (!controller.signal.aborted) setState({ data, loading: false }); })
      .catch((error) => {
        if (!controller.signal.aborted) setState((previous) => ({ ...previous, error: apiError(error), loading: false }));
      });
    return () => controller.abort();
  }, [load, attempt]);
  return { ...state, reload: () => setAttempt((value) => value + 1) };
}

export function Resource({ state, children }) {
  if (state.error) return <div className="panel panel-pad">
    <ErrorMessage>{state.error}</ErrorMessage>
    <button className="button secondary" onClick={state.reload}>Try again</button>
  </div>;
  if (state.loading || !state.data) return <p className="loading" role="status">Loading…</p>;
  return children(state.data);
}

export function ViewLink({ to, children, ...props }) {
  return <Link className="text-link" to={to} {...props}>{children}<ArrowUpRight size={14} aria-hidden="true" /></Link>;
}
