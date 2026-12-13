const storageKey = 'duesdesk.session';
const subscribers = new Set();

function readSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey));
    return value?.token && value?.business?.id ? value : null;
  } catch {
    return null;
  }
}

let session = readSession();

export function getSession() {
  return session;
}

export function setSession(value) {
  session = value;
  if (value) {
    sessionStorage.setItem(storageKey, JSON.stringify(value));
  } else {
    sessionStorage.removeItem(storageKey);
  }
  for (const notify of subscribers) notify();
}

export function subscribeSession(notify) {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}
