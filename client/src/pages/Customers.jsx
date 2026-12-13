import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';
import { api, apiError } from '../api/http.js';
import { Empty, ErrorMessage, PageHeader, Resource, useResource } from '../components.jsx';

async function loadCustomers(signal) {
  return (await api.get('/customers', { signal })).data;
}

export default function Customers() {
  const customers = useResource(loadCustomers);
  const [editor, setEditor] = useState(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function edit(customer) {
    setError('');
    setNotice('');
    setEditor(customer);
    setConsent(customer?.smsConsent === true);
  }

  async function save(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const body = { name: fields.name, email: fields.email || null, phone: fields.phone || null, smsConsent: consent };
    setError('');
    setBusy(true);
    try {
      if (editor._id) {
        await api.patch(`/customers/${editor._id}`, body);
      } else {
        await api.post('/customers', body);
      }
      setNotice(editor._id ? 'Customer updated.' : 'Customer added.');
      setEditor(null);
      customers.reload();
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }

  async function archive(customer) {
    if (!window.confirm(`Archive ${customer.name}? Existing invoices will still be available.`)) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await api.delete(`/customers/${customer._id}`);
      setEditor(null);
      setNotice('Customer archived.');
      customers.reload();
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <PageHeader title="Customers" action={<button className="button primary" disabled={busy} onClick={() => edit({})}><Plus size={18} aria-hidden="true" /> Add customer</button>}>
      Manage the contacts you invoice.
    </PageHeader>
    <ErrorMessage>{error}</ErrorMessage>
    {notice && <p className="notice" role="status">{notice}</p>}
    {editor && <section className="panel panel-pad" aria-labelledby="customer-form-title">
      <h2 id="customer-form-title">{editor._id ? 'Edit customer' : 'New customer'}</h2>
      <form className="form-stack" key={editor._id || 'create'} onSubmit={save}>
        <div className="form-grid">
          <label>Customer name<input name="name" required maxLength={150} defaultValue={editor.name || ''} /></label>
          <label>Email<input name="email" type="email" maxLength={254} defaultValue={editor.email || ''} /></label>
          <label>Phone<input name="phone" type="tel" maxLength={40} defaultValue={editor.phone || ''} onChange={() => setConsent(false)} /></label>
        </div>
        <label className="checkbox-label"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> Customer opted in to billing SMS for this number.</label>
        <div className="form-actions">
          <button className="button primary" disabled={busy}>Save customer</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => edit(null)}>Cancel</button>
        </div>
      </form>
    </section>}
    <Resource state={customers}>{(rows) => <section className="panel">
      <div className="panel-heading"><h2><Users size={19} aria-hidden="true" /> Customer directory</h2><span className="count">{rows.length}</span></div>
      {rows.length ? <div className="table-scroll">
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th className="align-right">Actions</th></tr></thead>
          <tbody>{rows.map((customer) => <tr key={customer._id}>
            <td className="strong">{customer.name}</td><td>{customer.email || '—'}</td><td>{customer.phone || '—'}</td>
            <td><div className="row-actions">
              <Link className="text-link" to={`/customers/${customer._id}/notifications`}>Notifications</Link>
              <button className="icon-button" title="Edit customer" aria-label={`Edit ${customer.name}`} disabled={busy} onClick={() => edit(customer)}><Pencil size={17} aria-hidden="true" /></button>
              <button className="icon-button" title="Archive customer" aria-label={`Archive ${customer.name}`} disabled={busy} onClick={() => archive(customer)}><Trash2 size={17} aria-hidden="true" /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <Empty title="No customers yet"><span>Add your first customer to create an invoice.</span></Empty>}
    </section>}</Resource>
  </>;
}
