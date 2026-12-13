import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import jwt from 'jsonwebtoken';
import { rateLimit } from 'express-rate-limit';
import { HttpError, route } from './http.js';
import { Business } from './models.js';
import { bodyObject, emailAddress, objectId, requiredText } from './validation.js';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const jwtOptions = { issuer: 'duesdesk', audience: 'duesdesk-api' };
const dummyHash = `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;

export function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('Set JWT_SECRET to at least 32 bytes.');
  }
  return secret;
}

function passwordInput(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
    throw new HttpError(400, 'Password must contain 12 to 128 characters.');
  }
  return value;
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await deriveKey(password, salt, 64, scryptOptions)).toString('hex')}`;
}

async function passwordMatches(password, passwordHash) {
  const [salt, hash] = passwordHash.split(':');
  return timingSafeEqual(await deriveKey(password, salt, 64, scryptOptions), Buffer.from(hash, 'hex'));
}

function sessionFor(business) {
  const businessId = business.id;
  const token = jwt.sign({}, jwtSecret(), {
    ...jwtOptions,
    algorithm: 'HS256',
    subject: businessId,
    expiresIn: '1h',
  });
  return { token, business: { id: businessId, name: business.name, email: business.email } };
}

export function requireAuth(request, _response, next) {
  const authorization = request.get('authorization');
  const token = authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return next(new HttpError(401, 'Bearer token required.'));
  try {
    const claims = jwt.verify(token, jwtSecret(), { ...jwtOptions, algorithms: ['HS256'] });
    if (!Number.isFinite(claims.exp)) throw new Error('Missing JWT expiration.');
    request.businessId = objectId(claims.sub, 'business identity');
  } catch {
    return next(new HttpError(401, 'Invalid or expired bearer token.'));
  }
  return next();
}

export const authRouter = express.Router();

const limitAuth = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again later.' },
});

authRouter.post('/register', limitAuth, route(async (request, response) => {
  const body = bodyObject(request.body);
  const name = requiredText(body.name, 'name', 150);
  const email = emailAddress(body.email);
  const password = passwordInput(body.password);

  try {
    const business = await Business.create({ name, email, passwordHash: await hashPassword(password) });
    response.status(201).json(sessionFor(business));
  } catch (error) {
    if (error.code === 11000) throw new HttpError(409, 'Email is already registered.');
    throw error;
  }
}));

authRouter.post('/login', limitAuth, route(async (request, response) => {
  const body = bodyObject(request.body);
  const email = emailAddress(body.email);
  const password = passwordInput(body.password);
  const business = await Business.findOne({ email }).select('+passwordHash');
  const valid = await passwordMatches(password, business?.passwordHash ?? dummyHash);
  if (!business || !valid) throw new HttpError(401, 'Invalid email or password.');
  response.json(sessionFor(business));
}));
