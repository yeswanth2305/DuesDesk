import express from 'express';
import { Notification } from './billing-models.js';
import { smsPhone } from './notifications.js';
import { HttpError, route } from './http.js';
import { Customer } from './models.js';
import { bodyObject, emailAddress, objectId, requiredText } from './validation.js';

export const customerRouter = express.Router();

function customerFields(body) {
  const fields = {};
  if ('name' in body) fields.name = requiredText(body.name, 'name', 150);
  if ('email' in body) fields.email = body.email === null ? null : emailAddress(body.email);
  if ('phone' in body) {
    fields.phone = body.phone === null ? null : requiredText(body.phone, 'phone', 40);
  }
  if ('smsConsent' in body) {
    if (typeof body.smsConsent !== 'boolean') throw new HttpError(400, 'SMS consent must be true or false.');
    fields.smsConsent = body.smsConsent;
    if (fields.smsConsent) {
      const phone = smsPhone(fields.phone);
      if (!phone) throw new HttpError(400, 'Provide a valid mobile number when recording SMS consent.');
      fields.smsConsentPhone = phone;
      fields.smsConsentAt = new Date();
    } else {
      fields.smsConsentPhone = null;
      fields.smsConsentAt = null;
    }
  } else if ('phone' in fields) {
    fields.smsConsent = false;
    fields.smsConsentPhone = null;
    fields.smsConsentAt = null;
  }
  return fields;
}

function activeCustomer(request) {
  return {
    _id: objectId(request.params.customerId, 'customer ID'),
    businessId: request.businessId,
    archivedAt: null,
  };
}

function checkCustomer(customer) {
  if (!customer) throw new HttpError(404, 'Customer not found.');
  return customer;
}

customerRouter.post('/', route(async (request, response) => {
  const fields = customerFields(bodyObject(request.body));
  if (!fields.name) throw new HttpError(400, 'Customer name is required.');
  response.status(201).json(await Customer.create({ ...fields, businessId: request.businessId }));
}));

customerRouter.get('/', route(async (request, response) => {
  response.json(await Customer.find({ businessId: request.businessId, archivedAt: null })
    .sort({ createdAt: -1, _id: -1 }));
}));

customerRouter.get('/:customerId/notifications', route(async (request, response) => {
  const customerId = objectId(request.params.customerId, 'customer ID');
  const businessId = request.businessId;
  checkCustomer(await Customer.exists({ _id: customerId, businessId }));
  response.json(await Notification.find({ businessId, customerId })
    .select('-leaseToken -leaseUntil').sort({ scheduledAt: -1, _id: -1 }).lean());
}));

customerRouter.get('/:customerId', route(async (request, response) => {
  response.json(checkCustomer(await Customer.findOne(activeCustomer(request))));
}));

customerRouter.patch('/:customerId', route(async (request, response) => {
  const fields = customerFields(bodyObject(request.body));
  if (!Object.keys(fields).length) throw new HttpError(400, 'No customer fields supplied.');
  const customer = await Customer.findOneAndUpdate(activeCustomer(request), fields, {
    returnDocument: 'after',
    runValidators: true,
  });
  response.json(checkCustomer(customer));
}));

customerRouter.delete('/:customerId', route(async (request, response) => {
  checkCustomer(await Customer.findOneAndUpdate(activeCustomer(request), { archivedAt: new Date() }));
  response.status(204).end();
}));
