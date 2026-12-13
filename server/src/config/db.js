import mongoose from 'mongoose';
import { initializeModels } from '../models.js';

export async function connectDatabase(uri) {
  if (!uri) throw new Error('Set MONGODB_URI in server/.env.');

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    if (!hello.setName) {
      throw new Error('MongoDB transactions require a replica set. Run scripts/start-mongo-replica.ps1.');
    }
    const expected = process.env.MONGODB_REPLICA_SET || 'duesdesk-rs';
    if (hello.setName !== expected) {
      throw new Error(`Expected MongoDB replica set "${expected}", received "${hello.setName}".`);
    }
    await initializeModels();
  } catch (error) {
    await mongoose.disconnect();
    throw error;
  }
}
