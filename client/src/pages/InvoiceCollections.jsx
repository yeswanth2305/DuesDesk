import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiError } from '../api/http.js';
import { date, money, payable } from '../billing.js';
import { ErrorMessage, Resource, useResource } from '../components.jsx';
import { loadPolicy, PolicyText } from './LatePaymentSettings.jsx';

export default function InvoiceCollections({ invoice, audit, reload }) {
  const [amending, setAmending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function remind() {
    setError('');
    setBusy(true);
    try {
      const { data } = await api.post(`/invoices/${invoice._id}/reminders`);
      setNotice(`Reminder status: ${data.status}.`);
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }
  return <section className="panel panel-pad">
    <h2>Reminders and late fees</h2>
    <div className="form-actions">
      <button className="button secondary" disabled={busy || !payable(invoice)} onClick={remind}>Send reminder</button>
      <Link className="button secondary" to={`/customers/${invoice.customerId}/notifications`}>Notification history</Link>
      {invoice.dueDate && invoice.balancePaise > 0 && <button className="button secondary" onClick={() => setAmending(!amending)}>
        {amending ? 'Cancel amendment' : 'Amend late-payment terms'}
      </button>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <ErrorMessage>{error}</ErrorMessage>
    <p><strong>Invoice terms:</strong> <PolicyText policy={invoice.latePolicy} /></p>
    {amending && <Amendment invoiceId={invoice._id} onSaved={reload} />}
    {audit.fees.length > 0 && <div className="table-scroll"><table>
      <thead><tr><th>Assessment date</th><th>Period</th><th>Unpaid principal</th><th>Fee</th></tr></thead>
      <tbody>{audit.fees.map((fee) => <tr key={fee._id}>
        <td>{date(fee.assessedAt)}</td><td>{fee.period}</td><td>{money(fee.principalPaise)}</td><td>{money(fee.amountPaise)}</td>
      </tr>)}</tbody>
    </table></div>}
    {audit.amendments.length > 0 && <details><summary>Terms amendment history</summary>
      {audit.amendments.map((change) => <div key={change._id} className="notice">
        <p>{date(change.acceptedAt)} · {change.reason} · Acceptance: {change.acceptanceReference}</p>
        <p>Previous terms: <PolicyText policy={change.previousTerms} /></p>
        <p>Amended terms: <PolicyText policy={change.newTerms} /></p>
      </div>)}
    </details>}
  </section>;
}

function Amendment({ invoiceId, onSaved }) {
  const policy = useResource(loadPolicy);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event, terms) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      await api.post(`/invoices/${invoiceId}/late-terms`, {
        terms, reason: form.get('reason'), acceptanceReference: form.get('reference'), accepted: form.has('accepted'),
      });
      onSaved();
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }
  return <Resource state={policy}>{(terms) => <form className="form-stack" onSubmit={(event) => submit(event, terms)}>
    <p><strong>Proposed settings:</strong> <PolicyText policy={terms} /></p>
    <label>Reason<input name="reason" maxLength={250} required /></label>
    <label>Customer acceptance reference<input name="reference" maxLength={250} required /></label>
    <label className="checkbox-label"><input name="accepted" type="checkbox" required /> The customer accepted these terms.</label>
    <ErrorMessage>{error}</ErrorMessage>
    <div className="form-actions"><button className="button primary" disabled={busy}>Apply accepted terms</button></div>
  </form>}</Resource>;
}
