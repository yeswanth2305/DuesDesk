import { useState } from 'react';
import { api, apiError } from '../api/http.js';
import { decimalAmount, money, scaledInteger } from '../billing.js';
import { ErrorMessage, PageHeader, Resource, useResource } from '../components.jsx';

export async function loadPolicy(signal) {
  return (await api.get('/settings/late-payment', { signal })).data;
}

export function PolicyText({ policy }) {
  if (!policy || policy.mode === 'disabled') return <span>Late fees disabled.</span>;
  const amount = policy.mode === 'fixed' ? money(policy.fixedPaise) : `${policy.rateBps / 100}% of unpaid principal`;
  return <span>{amount} · {policy.frequency} · {policy.graceDays} grace days after the due date · maximum {money(policy.maxPaise)}</span>;
}

function PolicyForm({ saved, onSaved }) {
  const [mode, setMode] = useState(saved.mode);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault();
    setError('');
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const body = { mode };
    if (mode !== 'disabled') {
      body.frequency = fields.frequency;
      body.graceDays = Number(fields.graceDays);
      body.maxPaise = scaledInteger(fields.maximum);
      if (mode === 'fixed') body.fixedPaise = scaledInteger(fields.fixed);
      else body.rateBps = scaledInteger(fields.percent);
      if (!body.maxPaise || !(body.fixedPaise ?? body.rateBps)) {
        setError('Enter positive amounts with up to two decimal places.');
        return;
      }
    }
    setBusy(true);
    try {
      await api.put('/settings/late-payment', body);
      onSaved();
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }
  return <section className="panel panel-pad">
    <h2>Late Payment Settings</h2>
    <p className="field-hint">Changes apply to invoices issued after you save. Each issued invoice retains its own terms.</p>
    <form className="form-stack" onSubmit={save}>
      <div className="form-grid">
        <label htmlFor="late-mode">Late fee<select id="late-mode" value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="disabled">Disabled</option>
          <option value="fixed">Fixed amount</option>
          <option value="percentage">Percentage</option>
        </select></label>
        {mode === 'fixed' && <label>Fixed fee (₹)<input name="fixed" inputMode="decimal" required defaultValue={saved.fixedPaise ? decimalAmount(saved.fixedPaise) : ''} /></label>}
        {mode === 'percentage' && <label>Percentage rate (%)<input name="percent" inputMode="decimal" required defaultValue={saved.rateBps ? decimalAmount(saved.rateBps) : ''} /></label>}
        {mode !== 'disabled' && <>
          <label>Grace period (days)<input name="graceDays" type="number" min="0" max="365" required defaultValue={saved.graceDays} /></label>
          <label htmlFor="late-frequency">Frequency<select id="late-frequency" name="frequency" defaultValue={saved.frequency}>
            <option value="one-time">One-time</option>
            <option value="daily">Daily</option>
            <option value="monthly">Monthly</option>
          </select></label>
          <label>Maximum late fees (₹)<input name="maximum" inputMode="decimal" required defaultValue={saved.maxPaise ? decimalAmount(saved.maxPaise) : ''} /></label>
        </>}
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="form-actions"><button className="button primary" disabled={busy}>Save late-payment settings</button></div>
    </form>
  </section>;
}

export default function LatePaymentSettings() {
  const policy = useResource(loadPolicy);
  const [notice, setNotice] = useState('');
  return <>
    <PageHeader title="Settings">Manage the terms applied to future invoices.</PageHeader>
    {notice && <p className="notice" role="status">{notice}</p>}
    <Resource state={policy}>{(saved) => <PolicyForm saved={saved} onSaved={() => { setNotice('Late-payment settings saved.'); policy.reload(); }} />}</Resource>
  </>;
}
