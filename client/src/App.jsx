import { useSyncExternalStore } from 'react';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { LayoutDashboard, LogOut, ReceiptText, Settings, Users } from 'lucide-react';
import { getSession, setSession, subscribeSession } from './api/session.js';
import { Brand } from './components.jsx';
import Auth from './pages/Auth.jsx';
import Customers from './pages/Customers.jsx';
import Dashboard from './pages/Dashboard.jsx';
import LatePaymentSettings from './pages/LatePaymentSettings.jsx';
import NotificationHistory from './pages/NotificationHistory.jsx';
import { InvoiceDetail, InvoiceList, NewInvoice } from './pages/Invoices.jsx';
import './styles.css';

const navigation = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/invoices', label: 'Invoices', icon: ReceiptText },
  { to: '/settings', label: 'Settings', icon: Settings },
];

function Workspace() {
  const session = useSyncExternalStore(subscribeSession, getSession);
  const location = useLocation();
  const navigate = useNavigate();

  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;

  function signOut() {
    setSession(null);
    navigate('/login', { replace: true });
  }

  return <div className="workspace">
    <aside className="sidebar">
      <Brand />
      <nav aria-label="Main navigation">
        {navigation.map(({ to, label, icon: Icon }) => (
          <NavLink to={to} end={to === '/'} key={to}><Icon size={19} aria-hidden="true" />{label}</NavLink>
        ))}
      </nav>
      <div className="account">
        <span className="avatar" aria-hidden="true">{session.business.name.slice(0, 1).toUpperCase()}</span>
        <span className="account-name" title={session.business.name}>{session.business.name}</span>
        <button type="button" className="signout icon-button" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={18} aria-hidden="true" /></button>
      </div>
    </aside>
    <main className="content" key={session.business.id}><Outlet /></main>
  </div>;
}

export default function App() {
  return <BrowserRouter>
    <Routes>
      <Route path="/login" element={<Auth key="login" />} />
      <Route path="/register" element={<Auth key="register" register />} />
      <Route element={<Workspace />}>
        <Route index element={<Dashboard />} />
        <Route path="customers" element={<Customers />} />
        <Route path="customers/:customerId/notifications" element={<NotificationHistory />} />
        <Route path="settings" element={<LatePaymentSettings />} />
        <Route path="invoices" element={<InvoiceList />} />
        <Route path="invoices/new" element={<NewInvoice />} />
        <Route path="invoices/:invoiceId" element={<InvoiceDetail />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  </BrowserRouter>;
}
