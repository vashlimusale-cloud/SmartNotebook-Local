/**
 * Durable phone device identity & session persistence using BOTH `localStorage`
 * and `IndexedDB` fallback. Survives Android Chrome/Edge "Desktop site" toggle,
 * tab reload, and browser restart without losing trusted-device recognition.
 */

const DB_NAME = 'smartnotebook-phone-identity';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

const LS_DEVICE_ID = 'smartnotebook.phone.deviceId';
const LS_SESSION_TOKEN = 'smartnotebook.phone.sessionToken';
const LS_DEVICE_LABEL = 'smartnotebook.phone.deviceLabel';
const LS_CUSTOM_HOST = 'smartnotebook.phone.customHost';

export interface PhoneIdentity {
  deviceId: string;
  sessionToken: string | null;
  deviceLabel: string;
}

function createDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `phone-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `phone-${Math.random().toString(36).slice(2, 14)}`;
}

function detectDefaultLabel(): string {
  if (typeof navigator === 'undefined') return 'Phone Pad';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone / iPad';
  // Note: Android Chrome/Edge in "Desktop site" mode reports Linux/X11 UA — keep a clean label
  return 'Phone Pad';
}

function safeLsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLsSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore quota / private-mode errors; IndexedDB still backs it up
  }
}

function safeLsRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function openIdentityDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(key: string): Promise<string | null> {
  const db = await openIdentityDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = typeof req.result === 'string' ? req.result : null;
        db.close();
        resolve(val);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: string): Promise<void> {
  const db = await openIdentityDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openIdentityDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

/**
 * Hydrates durable device identity from `localStorage` and `IndexedDB`,
 * reconciling both stores so a Desktop-site toggle or storage eviction in one
 * store automatically recovers from the other.
 */
export async function hydratePhoneIdentity(): Promise<PhoneIdentity> {
  const [lsId, idbId, lsTok, idbTok, lsLabel, idbLabel] = await Promise.all([
    Promise.resolve(safeLsGet(LS_DEVICE_ID)),
    idbGet(LS_DEVICE_ID),
    Promise.resolve(safeLsGet(LS_SESSION_TOKEN)),
    idbGet(LS_SESSION_TOKEN),
    Promise.resolve(safeLsGet(LS_DEVICE_LABEL)),
    idbGet(LS_DEVICE_LABEL),
  ]);

  const deviceId = lsId || idbId || createDeviceId();
  const sessionToken = lsTok || idbTok || null;
  const deviceLabel = lsLabel || idbLabel || detectDefaultLabel();

  // Mirror across both stores immediately
  safeLsSet(LS_DEVICE_ID, deviceId);
  safeLsSet(LS_DEVICE_LABEL, deviceLabel);
  await Promise.all([
    idbSet(LS_DEVICE_ID, deviceId),
    idbSet(LS_DEVICE_LABEL, deviceLabel),
    sessionToken
      ? (safeLsSet(LS_SESSION_TOKEN, sessionToken), idbSet(LS_SESSION_TOKEN, sessionToken))
      : Promise.resolve(),
  ]);

  return { deviceId, sessionToken, deviceLabel };
}

export async function persistSessionToken(token: string): Promise<void> {
  safeLsSet(LS_SESSION_TOKEN, token);
  await idbSet(LS_SESSION_TOKEN, token);
}

export async function clearPersistedSessionToken(): Promise<void> {
  safeLsRemove(LS_SESSION_TOKEN);
  await idbDelete(LS_SESSION_TOKEN);
}

export function loadSavedHost(): string | null {
  return safeLsGet(LS_CUSTOM_HOST);
}

export function saveCustomHost(host: string | null): void {
  if (!host || !host.trim()) {
    safeLsRemove(LS_CUSTOM_HOST);
  } else {
    safeLsSet(LS_CUSTOM_HOST, host.trim());
  }
}
