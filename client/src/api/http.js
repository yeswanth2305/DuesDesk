import axios from 'axios';
import { getSession, setSession } from './session.js';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 12000,
});

api.interceptors.request.use((config) => {
  const token = getSession()?.token;
  if (token && !config.publicAuth) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

api.interceptors.response.use((response) => response, (error) => {
  const sentToken = error.config?.headers?.get('Authorization');
  const currentToken = getSession()?.token;
  if (error.response?.status === 401 && currentToken && sentToken === `Bearer ${currentToken}`) {
    setSession(null);
  }
  return Promise.reject(error);
});

export function apiError(error) {
  return error.response?.data?.error ||
    (error.response ? 'The request could not be completed.' : 'Could not reach the API. Try again.');
}
