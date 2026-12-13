import { Link } from 'react-router-dom';
import { CircleCheck, Clock3, Plus, ReceiptText, Users } from 'lucide-react';
import { api } from '../api/http.js';
import { money, payable, received } from '../billing.js';
import { PageHeader, Resource, useResource, ViewLink } from '../components.jsx';
import { InvoiceTable } from './Invoices.jsx';

async function loadOverview(signal) {
  const [invoices, customers] = await Promise.all([
    api.get('/invoices', { signal }),
    api.get('/customers', { signal }),
  ]);
  return { invoices: invoices.data, customers: customers.data };
}

export default function Dashboard() {
  const overview = useResource(loadOverview);
  return <>
    <PageHeader title="Overview" action={<Link className="button primary" to="/invoices/new"><Plus size={18} aria-hidden="true" /> New invoice</Link>}>
      Track invoices, payments, and outstanding balances.
    </PageHeader>
    <Resource state={overview}>{({ invoices, customers }) => {
      const total = invoices.reduce((sum, invoice) => sum + BigInt(invoice.totalPaise), 0n);
      const outstanding = invoices.reduce((sum, invoice) => sum + BigInt(payable(invoice)), 0n);
      const collected = invoices.reduce((sum, invoice) => sum + BigInt(received(invoice)), 0n);
      const cards = [
        { label: 'Original invoice totals', value: money(total), Icon: ReceiptText },
        { label: 'Outstanding (incl. late fees)', value: money(outstanding), Icon: Clock3 },
        { label: 'Collected (incl. late fees)', value: money(collected), Icon: CircleCheck },
        { label: 'Active customers', value: customers.length, Icon: Users },
      ];
      return <>
        <dl className="metric-grid">{cards.map(({ label, value, Icon }) => <div className="metric panel" key={label}>
          <dt><span className="metric-icon"><Icon size={18} aria-hidden="true" /></span>{label}</dt>
          <dd>{value}</dd>
        </div>)}</dl>
        <section className="panel">
          <div className="panel-heading"><h2>Recent invoices</h2><ViewLink to="/invoices">All invoices</ViewLink></div>
          <InvoiceTable invoices={invoices.slice(0, 5)} customers={customers} />
        </section>
      </>;
    }}</Resource>
  </>;
}
