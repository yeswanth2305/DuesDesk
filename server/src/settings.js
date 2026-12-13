import express from 'express';
import { HttpError, route } from './http.js';
import { Business } from './models.js';
import { disabledPolicy, policyInput } from './late-policy.js';

export const settingsRouter = express.Router();

settingsRouter.get('/late-payment', route(async (request, response) => {
  const business = await Business.findById(request.businessId).select('latePolicy').lean();
  if (!business) throw new HttpError(404, 'Business not found.');
  response.json(business.latePolicy ?? disabledPolicy);
}));

settingsRouter.put('/late-payment', route(async (request, response) => {
  const latePolicy = policyInput(request.body);
  const business = await Business.findByIdAndUpdate(request.businessId, { $set: { latePolicy } }, { returnDocument: 'after' });
  if (!business) throw new HttpError(404, 'Business not found.');
  response.json(business.latePolicy);
}));
