import { useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/http.js';
import { Empty, PageHeader, Resource, useResource } from '../components.jsx';

const labels = {
  payment: 'Payment confirmation', 'upcoming-3': 'Upcoming · 3 days', 'upcoming-1': 'Upcoming · 1 day',
  due: 'Due-date reminder', overdue: 'Overdue reminder', manual: 'Manual reminder',
  'late-fee': 'Late-fee notification', 'terms-amendment': 'Terms amendment',
};
const timestamp = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const time = (value) => value ? timestamp.format(new Date(value)) : '—';

export default function NotificationHistory() {
  const { customerId } = useParams();
  const load = useCallback(async (signal) =>
    (await api.get(`/customers/${encodeURIComponent(customerId)}/notifications`, { signal })).data, [customerId]);
  const records = useResource(load);
  return <>
    <Link className="back-link" to="/customers">Customers</Link>
    <PageHeader title="Notification history" action={<button className="button secondary" onClick={records.reload}>Refresh</button>}>
      Scheduled times and provider updates are shown in Asia/Kolkata.
    </PageHeader>
    <Resource state={records}>{(rows) => <section className="panel">
      {rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Type</th><th>Scheduled</th><th>Sent</th><th>Recipient</th><th>Status</th><th>Provider reference</th><th>Message</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row._id}>
          <td>{labels[row.type] || row.type}</td><td>{time(row.scheduledAt)}</td><td>{time(row.sentAt)}</td><td>{row.recipient || '—'}</td>
          <td><strong>{row.status}</strong>{row.reason && <p className="field-hint">{row.reason}</p>}</td>
          <td>{row.providerReference || '—'}{row.providerCorrelationId && <p className="field-hint">CRQID {row.providerCorrelationId}</p>}</td>
          <td>{row.message || '—'}</td>
        </tr>)}</tbody>
      </table></div> : <Empty title="No notifications recorded" />}
    </section>}</Resource>
  </>;
}
