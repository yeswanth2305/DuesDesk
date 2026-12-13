import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const base = process.env.DUESDESK_WEB_URL || 'http://localhost:5173';

test('browser workflows against DuesDesk API', async (suite) => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const email = `browser-${randomUUID()}@example.com`;
  const password = 'Browser test password 123!';
  const path = (value) => new URL(value, base).href;
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
  const text = (value) => page.getByText(value, { exact: true }).first().waitFor();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const link = (name) => page.getByRole('link', { name, exact: true });
  const invoiceLink = () => page.getByRole('link', { name: /^#[0-9A-F]{8}$/ });
  const paymentAmount = () => page.getByLabel('Payment amount (₹)');
  const history = () => page.getByRole('heading', { name: 'Payment history' }).locator('..').locator('..');

  async function assertNoPageOverflow() {
    const widths = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    assert.equal(widths[0], widths[1]);
  }

  try {
    await suite.test('protected route redirects and registration resumes it', async () => {
      await page.goto(path('/customers'));
      await page.waitForURL(path('/login'));
      await link('Create an account').click();
      await heading('Create your business account');
      await page.getByLabel('Business name').fill('Browser Test Business');
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await button('Create account').click();
      await page.waitForURL(path('/customers'));
      await text('No customers yet');
    });

    await suite.test('customer create, read, update, and archive', async () => {
      await button('Add customer').click();
      await page.getByLabel('Customer name').fill('Cedar Studio');
      await page.getByLabel('Email', { exact: true }).fill('cedar@example.com');
      await page.getByLabel('Phone').fill('9988776655');
      await button('Save customer').click();
      await text('cedar@example.com');
      await button('Edit Cedar Studio').click();
      assert.equal(await page.getByLabel('Customer name').inputValue(), 'Cedar Studio');
      await page.getByLabel('Customer name').fill('Cedar Design Studio');
      await button('Save customer').click();
      await text('Cedar Design Studio');

      await button('Add customer').click();
      await page.getByLabel('Customer name').fill('Archive candidate');
      await button('Save customer').click();
      await text('Archive candidate');
      page.once('dialog', (dialog) => dialog.accept());
      await button('Archive Archive candidate').click();
      await text('Customer archived.');
      await page.getByText('Archive candidate', { exact: true }).waitFor({ state: 'hidden' });
    });

    await suite.test('mobile invoice form validates descriptions and previews exact GST', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await link('Invoices').click();
      await link('New invoice').click();
      await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'Cedar Design Studio · cedar@example.com' });
      const first = page.getByRole('group', { name: 'Item 1' });
      await first.getByLabel('Description').fill('   ');
      await first.getByLabel('Unit price (₹)').fill('100.00');
      await first.getByLabel('GST rate (%)').fill('18');
      await assertNoPageOverflow();

      const totals = page.getByRole('region', { name: 'Invoice totals' });
      let invoicePosts = 0;
      const countInvoicePosts = (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/invoices') invoicePosts++;
      };
      page.on('request', countInvoicePosts);
      await button('Create invoice').click();
      await page.getByRole('alert').filter({ hasText: 'Enter a description of 1 to 250 characters for item 1.' }).waitFor();
      assert.equal(invoicePosts, 0);
      assert.equal(await totals.getByText('₹118.00', { exact: true }).count(), 0);
      page.off('request', countInvoicePosts);

      await first.getByLabel('Description').fill('  Consulting  ');
      await totals.getByText('₹18.00', { exact: true }).waitFor();
      await totals.getByText('₹118.00', { exact: true }).waitFor();
      await button('Add line').click();
      const second = page.getByRole('group', { name: 'Item 2' });
      await second.getByLabel('Description').fill('Rounding check');
      await second.getByLabel('Unit price (₹)').fill('0.03');
      await totals.getByText('₹18.01', { exact: true }).waitFor();
      await totals.getByText('₹118.04', { exact: true }).waitFor();
      await button('Remove item 2').click();

      const invoicePost = page.waitForResponse((response) =>
        response.url().endsWith('/api/invoices') && response.request().method() === 'POST');
      await button('Create invoice').click();
      const response = await invoicePost;
      assert.equal(response.status(), 201);
      assert.equal(response.request().postDataJSON().items[0].description, 'Consulting');
      const invoice = await response.json();
      assert.deepEqual([invoice.subtotalPaise, invoice.gstPaise, invoice.totalPaise], [10000, 1800, 11800]);
      await page.waitForURL(/\/invoices\/[a-f0-9]{24}$/);
      await text('Consulting');
      await text('₹118.00');
      await heading('Payment history');
      await assertNoPageOverflow();

      await page.getByRole('navigation').getByRole('link', { name: 'Invoices' }).click();
      await heading('All invoices');
      await text('Cedar Design Studio');
      await invoiceLink().click();
      await text('Consulting');
      await text('Unpaid');
    });

    await suite.test('idempotent partial payment and live dashboard totals', async () => {
      const paymentPattern = '**/api/invoices/*/payments';
      let status;
      await page.route(paymentPattern, async (route) => {
        if (route.request().method() !== 'POST') {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        status = response.status();
        await route.abort();
      });
      await paymentAmount().fill('50.00');
      await button('Record payment').click();
      await text('Payment could not be confirmed. Retry to check the same payment.');
      assert.equal(status, 201);
      await page.unroute(paymentPattern);
      await page.reload();
      const replay = page.waitForResponse((response) => response.url().endsWith('/payments') && response.request().method() === 'POST');
      await button('Retry payment').click();
      assert.equal((await replay).status(), 200);
      await text('Part paid');
      await text('₹68.00');
      assert.equal(await history().getByRole('row').count(), 2);

      await link('Overview').click();
      await heading('Recent invoices');
      assert.deepEqual(await page.locator('.metric dd').allTextContents(), ['₹118.00', '₹68.00', '₹50.00', '1']);
      await invoiceLink().click();
      await text('₹68.00');
    });

    await suite.test('payment conflict refreshes the balance and history before full settlement', async () => {
      const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('duesdesk.session')).token);
      const externalPayment = await page.request.post(path('/api' + new URL(page.url()).pathname + '/payments'), {
        headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() },
        data: { amountPaise: 1000 },
      });
      assert.equal(externalPayment.status(), 201);
      await button('Use full balance').click();
      assert.equal(await paymentAmount().inputValue(), '68.00');

      const rejected = page.waitForResponse((response) =>
        response.url().endsWith('/payments') && response.request().method() === 'POST');
      await button('Record payment').click();
      assert.equal((await rejected).status(), 409);
      await page.getByRole('alert').filter({ hasText: 'Payment exceeds the outstanding balance.' }).waitFor();
      await history().getByRole('cell', { name: '₹10.00', exact: true }).waitFor();
      assert.equal(await history().getByRole('row').count(), 3);
      await text('₹58.00');
      assert.equal(await button('Retry payment').count(), 0);

      await button('Use full balance').click();
      assert.equal(await paymentAmount().inputValue(), '58.00');
      await button('Record payment').click();
      await text('This invoice is paid in full.');
      await text('Paid');
      assert.equal(await history().getByRole('row').count(), 4);
    });

    await suite.test('dashboard displays live totals and fits a mobile viewport', async () => {
      await link('Overview').click();
      await heading('Recent invoices');
      assert.deepEqual(await page.locator('.metric dt').allTextContents(), [
        'Original invoice totals', 'Outstanding (incl. late fees)', 'Collected (incl. late fees)', 'Active customers',
      ]);
      assert.deepEqual(await page.locator('.metric dd').allTextContents(), ['₹118.00', '₹0.00', '₹118.00', '1']);
      await assertNoPageOverflow();
    });

    await suite.test('owner settings, invoice terms, reminders, and customer notification history', async () => {
      await link('Settings').click();
      await heading('Late Payment Settings');
      const mode = page.locator('#late-mode');
      assert.equal(await mode.inputValue(), 'disabled');
      await mode.selectOption('fixed');
      await page.getByLabel('Fixed fee (₹)').fill('5.00');
      await page.getByLabel('Grace period (days)').fill('2');
      await page.locator('#late-frequency').selectOption('daily');
      await page.getByLabel('Maximum late fees (₹)').fill('20.00');
      await button('Save late-payment settings').click();
      await text('Late-payment settings saved.');

      await link('Customers').click();
      await button('Edit Cedar Design Studio').click();
      await page.getByRole('checkbox', { name: /Customer opted in/ }).check();
      await button('Save customer').click();
      await text('Customer updated.');

      await link('Invoices').click();
      await link('New invoice').click();
      await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'Cedar Design Studio · cedar@example.com' });
      await page.getByLabel('Due date (Asia/Kolkata)').fill('2035-10-07');
      await page.getByLabel('Description').fill('Disclosed terms');
      await page.getByLabel('Unit price (₹)').fill('100.00');
      await text('₹5.00 · daily · 2 grace days after the due date · maximum ₹20.00');
      await page.getByRole('checkbox', { name: /customer has been shown/ }).check();
      await button('Create invoice').click();
      await page.waitForURL(/\/invoices\/[a-f0-9]{24}$/);
      await heading('Reminders and late fees');
      const invoiceUrl = page.url();
      await button('Send reminder').click();
      await text('Reminder status: scheduled.');
      await link('Notification history').click();
      await heading('Notification history');
      await text('Manual reminder');
      await text('Overdue reminder');

      await link('Settings').click();
      await heading('Late Payment Settings');
      await mode.selectOption('disabled');
      await button('Save late-payment settings').click();
      await text('Late-payment settings saved.');
      await page.goto(invoiceUrl);
      await text('₹5.00 · daily · 2 grace days after the due date · maximum ₹20.00');
      await button('Amend late-payment terms').click();
      await text('Late fees disabled.');
      await page.getByLabel('Reason', { exact: true }).fill('Customer requested amended terms');
      await page.getByLabel('Customer acceptance reference').fill('Signed acceptance documentation');
      await page.getByRole('checkbox', { name: /customer accepted/ }).check();
      await button('Apply accepted terms').click();
      await page.getByText('Terms amendment history', { exact: true }).click();
      await page.getByText(/Acceptance: Signed acceptance documentation/).waitFor();
      await link('Overview').click();
      await heading('Recent invoices');
    });

    await suite.test('logout, login validation, and invalid-session handling', async () => {
      await button('Sign out').click();
      await heading('Sign in');
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password', { exact: true }).fill('Incorrect password 123!');
      await button('Sign in').click();
      await text('Invalid email or password.');
      await page.getByLabel('Password', { exact: true }).fill(password);
      await button('Sign in').click();
      await heading('Recent invoices');
      await page.evaluate(() => {
        const key = 'duesdesk.session';
        const session = JSON.parse(sessionStorage.getItem(key));
        session.token = 'invalid';
        sessionStorage.setItem(key, JSON.stringify(session));
      });
      await page.reload();
      await page.waitForURL(path('/login'));
      await heading('Sign in');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('duesdesk.session')), null);
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
  }
});
