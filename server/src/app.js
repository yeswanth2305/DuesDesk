import express from 'express';
import mongoose from 'mongoose';
import { authRouter, requireAuth } from './auth.js';
import { customerRouter } from './customers.js';
import { errorHandler, HttpError } from './http.js';
import { invoiceRouter } from './invoices.js';
import { settingsRouter } from './settings.js';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (_request, response) => {
  const connected = mongoose.connection.readyState === 1;
  response.status(connected ? 200 : 503).json({
    status: connected ? 'ready' : 'unavailable',
    database: connected ? 'connected' : 'disconnected',
  });
});

app.use('/api/auth', authRouter);
app.use('/api/customers', requireAuth, customerRouter);
app.use('/api/invoices', requireAuth, invoiceRouter);
app.use('/api/settings', requireAuth, settingsRouter);
app.use('/api', (_request, _response, next) => {
  next(new HttpError(404, 'API route not found.'));
});
app.use(errorHandler);
