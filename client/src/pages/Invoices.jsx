import { useCallback, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Plus, Trash2, Wallet } from 'lucide-react';
import { api, apiError } from '../api/http.js';
import { decimalAmount, date, invoiceReference, invoiceStatus, money, payable, previewInvoice, received, scaledInteger } from '../billing.js';
import { Empty, ErrorMessage, PageHeader, Resource, useResource, ViewLink } from '../components.jsx';
import InvoiceCollections from './InvoiceCollections.jsx';
import { loadPolicy, PolicyText } from './LatePaymentSettings.jsx';

async function loadCustomers(signal) {
  return (await api.get('/customers', { signal })).data;
}

async function loadInvoices(signal) {
  const [invoices, customers] = await Promise.all([api.get('/invoices', { signal }), loadCustomers(signal)]);
  return { invoices: invoices.data, customers };
}

async function loadInvoiceSetup(signal) {
  const [customers, policy] = await Promise.all([loadCustomers(signal), loadPolicy(signal)]);
  return { customers, policy };
}

function newLine() {
  return { id: crypto.randomUUID(), description: '', quantity: '1', price: '', gst: '18' };
}

function Status({ invoice }) {
  const status = invoiceStatus(invoice);
  return <span className={`badge ${status.toLowerCase().replace(' ', '-')}`}>{status}</span>;
}

export function InvoiceTable({ invoices, customers }) {
  const names = new Map(customers.map(({ _id, name }) => [_id, name]));
  if (!invoices.length) return <Empty title="No invoices yet"><Link className="text-link" to="/invoices/new">Create an invoice</Link></Empty>;
  return <div className="table-scroll">
    <table>
      <thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th>Status</th><th className="align-right">Total</th><th className="align-right">Balance</th></tr></thead>
      <tbody>{invoices.map((invoice) => <tr key={invoice._id}>
        <td><ViewLink to={`/invoices/${invoice._id}`}>{invoiceReference(invoice)}</ViewLink></td>
        <td>{names.get(invoice.customerId) || 'Archived customer'}</td><td>{date(invoice.createdAt)}</td><td><Status invoice={invoice} /></td>
        <td className="align-right amount">{money(invoice.totalPaise)}</td><td className="align-right amount">{money(payable(invoice))}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function InvoiceList() {
  const data = useResource(loadInvoices);
  return <>
    <PageHeader title="Invoices" action={<Link className="button primary" to="/invoices/new"><Plus size={18} aria-hidden="true" /> New invoice</Link>}>
      View issued invoices and payment status.
    </PageHeader>
    <Resource state={data}>{({ invoices, customers }) => <section className="panel">
      <div className="panel-heading"><h2>All invoices</h2><span className="count">{invoices.length}</span></div>
      <InvoiceTable invoices={invoices} customers={customers} />
    </section>}</Resource>
  </>;
}

export function NewInvoice() {
  const setup = useResource(loadInvoiceSetup);
  const navigate = useNavigate();
  const [lines, setLines] = useState(() => [newLine()]);
  const [customer, setCustomer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { items, subtotal, gst, total, error: previewError } = previewInvoice(lines);

  function changeLine(id, field, value) {
    setLines((previous) => previous.map((line) => line.id === id ? { ...line, [field]: value } : line));
  }

  async function submit(event, policy) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (previewError) {
      setError(previewError);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const { data } = await api.post('/invoices', {
        customerId: customer, items, dueDate: form.get('dueDate') || undefined,
        disclosedLatePolicy: policy.mode === 'disabled' ? undefined : policy,
      });
      navigate(`/invoices/${data._id}`, { replace: true });
    } catch (error) {
      setError(apiError(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Link className="back-link" to="/invoices"><ArrowLeft size={16} aria-hidden="true" /> Invoices</Link>
    <PageHeader title="New invoice">Set line prices in rupees and enter the applicable GST rate.</PageHeader>
    <Resource state={setup}>{({ customers: rows, policy }) => rows.length ? <form className="invoice-editor" onSubmit={(event) => submit(event, policy)}>
      <section className="panel panel-pad">
        <h2>Invoice details</h2>
        <div className="invoice-customer"><label htmlFor="invoice-customer">Customer</label><select id="invoice-customer" value={customer} onChange={(event) => setCustomer(event.target.value)} required>
          <option value="">Select a customer</option>
          {rows.map((row) => <option key={row._id} value={row._id}>{row.name}{row.email ? ` · ${row.email}` : ''}</option>)}
        </select></div>
        <label>Due date (Asia/Kolkata)<input type="date" name="dueDate" required={policy.mode !== 'disabled'} /></label>
        <p><strong>Late-payment terms:</strong> <PolicyText policy={policy} /></p>
        {policy.mode !== 'disabled' && <label className="checkbox-label"><input type="checkbox" required /> The customer has been shown these terms.</label>}
        <div className="items-heading"><h2>Line items</h2><button className="button secondary" type="button" disabled={lines.length === 100} onClick={() => setLines((previous) => [...previous, newLine()])}><Plus size={17} aria-hidden="true" /> Add line</button></div>
        <div className="line-items">{lines.map((line, index) => <fieldset key={line.id} className="invoice-line">
          <legend>Item {index + 1}</legend>
          <label>Description<input value={line.description} onChange={(event) => changeLine(line.id, 'description', event.target.value)} maxLength={250} required /></label>
          <label>Quantity<input type="number" min="1" step="1" value={line.quantity} onChange={(event) => changeLine(line.id, 'quantity', event.target.value)} required /></label>
          <label>Unit price (₹)<input inputMode="decimal" placeholder="0.00" value={line.price} onChange={(event) => changeLine(line.id, 'price', event.target.value)} required /></label>
          <label>GST rate (%)<input inputMode="decimal" value={line.gst} onChange={(event) => changeLine(line.id, 'gst', event.target.value)} required /></label>
          <button className="icon-button" type="button" aria-label={`Remove item ${index + 1}`} disabled={lines.length === 1} onClick={() => setLines((previous) => previous.filter((item) => item.id !== line.id))}><Trash2 size={17} aria-hidden="true" /></button>
        </fieldset>)}</div>
      </section>
      <section className="panel panel-pad invoice-summary" aria-label="Invoice totals">
        <h2>Invoice totals</h2>
        <dl className="totals">
          <div><dt>Subtotal</dt><dd>{items ? money(subtotal) : '—'}</dd></div>
          <div><dt>GST</dt><dd>{items ? money(gst) : '—'}</dd></div>
          <div className="total"><dt>Total</dt><dd>{items ? money(total) : '—'}</dd></div>
        </dl>
        <ErrorMessage>{error}</ErrorMessage>
        <button className="button primary" disabled={busy}>{busy ? 'Creating…' : 'Create invoice'}</button>
      </section>
    </form> : <section className="panel"><Empty title="Add a customer first"><Link className="button primary" to="/customers">Go to customers</Link></Empty></section>}</Resource>
  </>;
}

function PaymentForm({ invoice, onAttempt, onRefresh }) {
  const storageKey = `duesdesk.payment.${invoice._id}`;
  const [intent, setIntent] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey)); } catch { return null; }
  });
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function remember(value) {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
    setIntent(value);
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    onAttempt();
    const paise = intent?.amountPaise ?? scaledInteger(amount);
    if (!intent && (!paise || paise > payable(invoice))) {
      setError('Enter a positive amount up to the outstanding balance, with at most two decimal places.');
      return;
    }
    const payment = intent || { amountPaise: paise, key: crypto.randomUUID() };
    remember(payment);
    setBusy(true);
    try {
      await api.post(`/invoices/${invoice._id}/payments`, { amountPaise: paise }, {
        headers: { 'Idempotency-Key': payment.key },
      });
      remember(null);
      setAmount('');
      onRefresh({ notice: 'Payment recorded.' });
    } catch (error) {
      const status = error.response?.status;
      if (status === 409) {
        remember(null);
        onRefresh({ error: apiError(error) });
      } else if ([400, 404].includes(status)) {
        remember(null);
        setError(apiError(error));
      } else {
        setError('Payment could not be confirmed. Retry to check the same payment.');
      }
    } finally {
      setBusy(false);
    }
  }

  if (!intent && !payable(invoice)) return <p className="notice">This invoice is paid in full.</p>;

  return <form className="form-stack" onSubmit={submit}>
    <label>Payment amount (₹)
      <input inputMode="decimal" placeholder="0.00" value={intent ? decimalAmount(intent.amountPaise) : amount} readOnly={Boolean(intent)} onChange={(event) => setAmount(event.target.value)} required />
    </label>
    {intent && !busy && <p className="field-hint">Retry the pending payment to confirm its result.</p>}
    <ErrorMessage>{error}</ErrorMessage>
    <div className="form-actions">
      <button className="button primary" disabled={busy}>{busy ? 'Recording…' : intent ? 'Retry payment' : 'Record payment'}</button>
      {!intent && <button className="button secondary" type="button" disabled={busy} onClick={() => setAmount(decimalAmount(payable(invoice)))}>Use full balance</button>}
    </div>
  </form>;
}

export function InvoiceDetail() {
  const { invoiceId } = useParams();
  return <InvoiceDetailPage key={invoiceId} invoiceId={invoiceId} />;
}

function InvoiceDetailPage({ invoiceId }) {
  const [feedback, setFeedback] = useState(null);
  const load = useCallback(async (signal) => {
    const url = `/invoices/${encodeURIComponent(invoiceId)}`;
    const [invoice, payments, audit] = await Promise.all([
      api.get(url, { signal }), api.get(`${url}/payments`, { signal }), api.get(`${url}/late-fees`, { signal }),
    ]);
    const customer = await api.get(`/customers/${invoice.data.customerId}`, { signal }).catch((error) => {
      if (error.response?.status === 404) return { data: null };
      throw error;
    });
    return { invoice: invoice.data, payments: payments.data, customer: customer.data, audit: audit.data };
  }, [invoiceId]);
  const data = useResource(load);

  function refreshPaymentData(message) {
    setFeedback(message);
    data.reload();
  }

  return <>
    <Link className="back-link" to="/invoices"><ArrowLeft size={16} aria-hidden="true" /> Invoices</Link>
    <ErrorMessage>{feedback?.error}</ErrorMessage>
    {feedback?.notice && <p className="notice" role="status">{feedback.notice}</p>}
    <Resource state={data}>{({ invoice, payments, customer, audit }) => <>
      <PageHeader title={`Invoice ${invoiceReference(invoice)}`} action={<Status invoice={invoice} />}>
        {customer?.name || 'Archived customer'} · {date(invoice.createdAt)}{invoice.dueDate && ` · Due ${invoice.dueDate} (IST)`}
      </PageHeader>
      <div className="invoice-editor">
        <section className="panel">
          <div className="panel-heading"><h2>Line items</h2></div>
          <div className="table-scroll"><table>
            <thead><tr><th>Description</th><th>Qty</th><th className="align-right">Unit price</th><th className="align-right">GST</th><th className="align-right">Total</th></tr></thead>
            <tbody>{invoice.items.map((item, index) => <tr key={index}>
              <td className="strong">{item.description}</td><td>{item.quantity}</td>
              <td className="align-right amount">{money(item.unitPricePaise)}</td>
              <td className="align-right amount">{money(item.gstPaise)} ({item.gstRateBps / 100}%)</td>
              <td className="align-right amount">{money(item.totalPaise)}</td>
            </tr>)}</tbody>
          </table></div>
        </section>
        <section className="panel panel-pad invoice-summary">
          <h2><Wallet size={19} aria-hidden="true" /> Payment</h2>
          <dl className="totals">
            <div><dt>Subtotal</dt><dd>{money(invoice.subtotalPaise)}</dd></div>
            <div><dt>GST</dt><dd>{money(invoice.gstPaise)}</dd></div>
            <div><dt>Original invoice amount</dt><dd>{money(invoice.totalPaise)}</dd></div>
            <div><dt>Payments received</dt><dd>{money(received(invoice))}</dd></div>
            <div><dt>Unpaid principal</dt><dd>{money(invoice.balancePaise)}</dd></div>
            <div><dt>Accumulated late fees</dt><dd>{money(invoice.lateFeesPaise ?? 0)}</dd></div>
            <div><dt>Unpaid late fees</dt><dd>{money(invoice.lateFeeBalancePaise ?? 0)}</dd></div>
            <div className="total"><dt>Total payable</dt><dd>{money(payable(invoice))}</dd></div>
          </dl>
          <PaymentForm invoice={invoice} onAttempt={() => setFeedback(null)} onRefresh={refreshPaymentData} />
        </section>
      </div>
      <section className="panel">
        <div className="panel-heading"><h2>Payment history</h2><span className="count">{payments.length}</span></div>
        {payments.length ? <div className="table-scroll"><table>
          <thead><tr><th>Date</th><th className="align-right">Amount paid</th><th className="align-right">Balance after payment</th></tr></thead>
          <tbody>{payments.map((payment) => <tr key={payment._id}>
            <td>{date(payment.createdAt)}</td><td className="align-right amount">{money(payment.amountPaise)}</td><td className="align-right amount">{money(payment.totalBalanceAfterPaise ?? payment.balanceAfterPaise)}</td>
          </tr>)}</tbody>
        </table></div> : <Empty title="No payments recorded" />}
      </section>
      <InvoiceCollections invoice={invoice} audit={audit} reload={data.reload} />
    </>}</Resource>
  </>;
}
