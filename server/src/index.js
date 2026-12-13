import { once } from 'node:events';
import mongoose from 'mongoose';
import { app } from './app.js';
import { jwtSecret } from './auth.js';
import { connectDatabase } from './config/db.js';
import { startBillingScheduler } from './scheduler.js';
import { configureSms } from './sms-provider.js';

const port = Number(process.env.PORT || 3000);
let server;

try {
  jwtSecret();
  await connectDatabase(process.env.MONGODB_URI);
  const provider = configureSms(process.env, { databaseName: mongoose.connection.name });
  server = app.listen(port);
  await once(server, 'listening');
  console.log(`DuesDesk API listening on port ${server.address().port}; MongoDB connected.`);
  if (process.env.BILLING_SCHEDULER_ENABLED !== 'false') {
    startBillingScheduler(provider);
    console.log(`Billing scheduler active; SMS dispatch ${provider ? 'configured' : 'disabled'}.`);
  }
} catch (error) {
  const detail = error.name === 'Error' ? error.message : error.name;
  console.error(`DuesDesk startup failed: ${detail}`);
  if (server?.listening) server.close();
  process.exitCode = 1;
  await mongoose.disconnect();
}
