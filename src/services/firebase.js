// Dynamic Firebase configuration & live re-initialization service
const { initializeApp, deleteApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const envManager = require('../config/env-manager');

const FIREBASE_ENV_KEYS = [
  'FIREBASE_PROJECT_ID',
  'FIREBASE_STORAGE_BUCKET',
  'FIREBASE_SERVICE_ACCOUNT_KEY',
  'FIREBASE_SERVICE_ACCOUNT_BASE64',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_MESSAGING_SENDER_ID',
  'FIREBASE_APP_ID',
  'FIREBASE_MEASUREMENT_ID'
];

let activeApp = null;
let activeDb = null;
let activeBucket = null;
let activeProjectId = null;
let activeStorageBucket = null;
let activeMode = 'uninitialized'; // 'firebase' | 'local-fallback'
let activeFingerprint = null;
let activeLastError = null;
let appCounter = 0;

let watchedServiceAccountPath = null;
const reinitListeners = new Set();

function createLocalFallback(storageBucketName) {
  const dataDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const getCollectionFile = (colName) => path.join(dataDir, `${colName}.json`);

  const readCollection = (colName) => {
    try {
      const file = getCollectionFile(colName);
      if (!fs.existsSync(file)) return [];
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  };

  const writeCollection = (colName, items) => {
    try {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      const file = getCollectionFile(colName);
      fs.writeFileSync(file, JSON.stringify(items, null, 2), 'utf8');
    } catch (e) {
      console.error(`[Local DB] Error writing ${colName}:`, e.message);
    }
  };

  const createDocRef = (colName, docId) => ({
    id: docId,
    _colName: colName,
    get: async () => {
      const items = readCollection(colName);
      const found = items.find((i) => i.id === docId);
      return {
        exists: Boolean(found),
        id: docId,
        ref: createDocRef(colName, docId),
        data: () => (found ? { ...found } : undefined)
      };
    },
    set: async (data, opts = {}) => {
      const items = readCollection(colName);
      const idx = items.findIndex((i) => i.id === docId);
      if (idx !== -1) {
        items[idx] = opts && opts.merge ? { ...items[idx], ...data, id: docId } : { id: docId, ...data };
      } else {
        items.unshift({ id: docId, ...data });
      }
      writeCollection(colName, items);
    },
    update: async (updates) => {
      const items = readCollection(colName);
      const idx = items.findIndex((i) => i.id === docId);
      if (idx !== -1) {
        items[idx] = { ...items[idx], ...updates };
        writeCollection(colName, items);
      }
    },
    delete: async () => {
      const items = readCollection(colName);
      writeCollection(colName, items.filter((i) => i.id !== docId));
    }
  });

  const createQueryRef = (colName, filters = [], order = null, limitCount = null) => ({
    where: (field, op, val) =>
      createQueryRef(colName, [...filters, { field, op, val }], order, limitCount),
    orderBy: (field, direction = 'asc') =>
      createQueryRef(colName, filters, { field, direction }, limitCount),
    limit: (n) =>
      createQueryRef(colName, filters, order, n),
    get: async () => {
      let items = readCollection(colName);
      for (const f of filters) {
        items = items.filter((item) => {
          if (f.op === '==') return item[f.field] === f.val;
          if (f.op === '!=') return item[f.field] !== f.val;
          return true;
        });
      }
      if (order && order.field) {
        const dir = String(order.direction || 'asc').toLowerCase() === 'desc' ? -1 : 1;
        items.sort((a, b) => {
          const av = a[order.field];
          const bv = b[order.field];
          if (av === bv) return 0;
          if (av === undefined || av === null) return 1;
          if (bv === undefined || bv === null) return -1;
          return av > bv ? dir : -dir;
        });
      }
      if (typeof limitCount === 'number' && limitCount >= 0) {
        items = items.slice(0, limitCount);
      }
      const docs = items.map((item) => ({
        id: item.id,
        ref: createDocRef(colName, item.id),
        data: () => ({ ...item })
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach: (cb) => docs.forEach(cb)
      };
    },
    add: async (data) => {
      const id = 'doc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
      const item = { id, ...data };
      const items = readCollection(colName);
      items.unshift(item);
      writeCollection(colName, items);
      return { id, ref: createDocRef(colName, id) };
    },
    doc: (docId) => createDocRef(colName, docId)
  });

  const localDb = {
    collection: (name) => createQueryRef(name),
    batch: () => {
      const ops = [];
      return {
        set: (docRef, data, opts) => ops.push(() => docRef.set(data, opts)),
        update: (docRef, updates) => ops.push(() => docRef.update(updates)),
        delete: (docRef) => ops.push(() => docRef.delete()),
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        }
      };
    }
  };

  const localBucket = {
    name: storageBucketName || '',
    file: () => ({
      save: async () => {
        throw new Error('Firebase Storage is not configured in .env');
      },
      makePublic: async () => {}
    })
  };

  return { db: localDb, bucket: localBucket };
}

function unwatchServiceAccountFile() {
  if (watchedServiceAccountPath) {
    try {
      fs.unwatchFile(watchedServiceAccountPath);
    } catch (e) {}
    watchedServiceAccountPath = null;
  }
}

function watchServiceAccountFile(filePath) {
  if (watchedServiceAccountPath === filePath) return;
  unwatchServiceAccountFile();
  if (!filePath) return;

  watchedServiceAccountPath = filePath;
  try {
    fs.watchFile(filePath, { persistent: false, interval: 2000 }, (curr, prev) => {
      if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) {
        console.log(`[Firebase] Service account key file changed (${path.basename(filePath)}). Reconnecting...`);
        reinitializeFirebase({ force: true });
      }
    });
  } catch (err) {
    console.warn('[Firebase] Could not watch service account file:', err.message);
  }
}

const DEFAULT_FIREBASE_PROJECT_ID = 'meta-automation-66cb3';
const DEFAULT_FIREBASE_STORAGE_BUCKET = 'meta-automation-66cb3.firebasestorage.app';

/**
 * Inspect current environment variables and build a credential spec + fingerprint.
 */
function resolveFirebaseConfig() {
  const envProjectId = envManager.getEnv('FIREBASE_PROJECT_ID', '');
  const envStorageBucket = envManager.getEnv('FIREBASE_STORAGE_BUCKET', '');
  const envServiceAccountKey = envManager.getEnv('FIREBASE_SERVICE_ACCOUNT_KEY', '');
  const envServiceAccountBase64 = envManager.getEnv('FIREBASE_SERVICE_ACCOUNT_BASE64', '');
  const envClientEmail = envManager.getEnv('FIREBASE_CLIENT_EMAIL', '');
  const envPrivateKey = envManager.getEnv('FIREBASE_PRIVATE_KEY', '');

  // Helper to resolve a service account key file from cwd or Render's /etc/secrets/
  const findKeyFile = (relOrAbs) => {
    const candidates = [
      path.resolve(process.cwd(), relOrAbs),
      path.join('/etc/secrets', path.basename(relOrAbs))
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  };

  // Option 1: Explicit FIREBASE_SERVICE_ACCOUNT_KEY path from .env / host env
  if (envServiceAccountKey) {
    const resolvedPath = findKeyFile(envServiceAccountKey);
    if (resolvedPath) {
      const rawJson = fs.readFileSync(resolvedPath, 'utf8');
      const parsed = JSON.parse(rawJson);
      const projectId = envProjectId || parsed.project_id || DEFAULT_FIREBASE_PROJECT_ID;
      const storageBucket = envStorageBucket || (projectId === DEFAULT_FIREBASE_PROJECT_ID ? DEFAULT_FIREBASE_STORAGE_BUCKET : `${projectId}.firebasestorage.app`);
      const hash = crypto
        .createHash('sha256')
        .update(`file:${resolvedPath}|${rawJson}|${projectId}|${storageBucket}`)
        .digest('hex');
      return {
        source: 'file',
        filePath: resolvedPath,
        serviceAccount: parsed,
        projectId,
        storageBucket,
        fingerprint: hash
      };
    }
    // If explicit file not found, fall through to check base64 / client_email / default serviceAccountKey.json
  }

  // Option 2: Base64-encoded service account JSON (ideal for Render / cloud env)
  if (envServiceAccountBase64) {
    const decodedStr = Buffer.from(envServiceAccountBase64, 'base64').toString('utf8');
    const parsed = JSON.parse(decodedStr);
    const projectId = envProjectId || parsed.project_id || DEFAULT_FIREBASE_PROJECT_ID;
    const storageBucket = envStorageBucket || (projectId === DEFAULT_FIREBASE_PROJECT_ID ? DEFAULT_FIREBASE_STORAGE_BUCKET : `${projectId}.firebasestorage.app`);
    const hash = crypto
      .createHash('sha256')
      .update(`base64:${envServiceAccountBase64}|${projectId}|${storageBucket}`)
      .digest('hex');
    return {
      source: 'base64',
      serviceAccount: parsed,
      projectId,
      storageBucket,
      fingerprint: hash
    };
  }

  // Option 3: Individual client_email + private_key env vars
  if (envClientEmail && envPrivateKey) {
    let privateKey = envPrivateKey;
    if (privateKey.includes('\\n')) {
      privateKey = privateKey.replace(/\\n/g, '\n');
    }
    const projectId = envProjectId || DEFAULT_FIREBASE_PROJECT_ID;
    const storageBucket = envStorageBucket || (projectId === DEFAULT_FIREBASE_PROJECT_ID ? DEFAULT_FIREBASE_STORAGE_BUCKET : `${projectId}.firebasestorage.app`);
    const hash = crypto
      .createHash('sha256')
      .update(`env:${envClientEmail}|${privateKey}|${projectId}|${storageBucket}`)
      .digest('hex');
    return {
      source: 'env',
      serviceAccount: {
        projectId,
        clientEmail: envClientEmail,
        privateKey
      },
      projectId,
      storageBucket,
      fingerprint: hash
    };
  }

  // Option 4: Default serviceAccountKey.json in workspace root or Render /etc/secrets/
  const defaultPath = findKeyFile('serviceAccountKey.json');
  if (defaultPath) {
    const rawJson = fs.readFileSync(defaultPath, 'utf8');
    const parsed = JSON.parse(rawJson);
    const projectId = envProjectId || parsed.project_id || DEFAULT_FIREBASE_PROJECT_ID;
    const storageBucket = envStorageBucket || (projectId === DEFAULT_FIREBASE_PROJECT_ID ? DEFAULT_FIREBASE_STORAGE_BUCKET : `${projectId}.firebasestorage.app`);
    const hash = crypto
      .createHash('sha256')
      .update(`default-file:${defaultPath}|${rawJson}|${projectId}|${storageBucket}`)
      .digest('hex');
    return {
      source: 'file',
      filePath: defaultPath,
      serviceAccount: parsed,
      projectId,
      storageBucket,
      fingerprint: hash
    };
  }

  // If explicit key path was configured but not found anywhere
  if (envServiceAccountKey) {
    const expectedPath = path.resolve(process.cwd(), envServiceAccountKey);
    return {
      source: 'missing-file',
      filePath: expectedPath,
      projectId: envProjectId || DEFAULT_FIREBASE_PROJECT_ID,
      storageBucket: envStorageBucket || DEFAULT_FIREBASE_STORAGE_BUCKET,
      error: `Service account file not found at ${expectedPath}`,
      fingerprint: `missing-file:${expectedPath}`
    };
  }

  // No Firebase credentials configured -> Disconnected (local storage fallback)
  return {
    source: 'none',
    projectId: null,
    storageBucket: null,
    fingerprint: 'none'
  };
}

function notifyReinitListeners(status) {
  for (const cb of reinitListeners) {
    try {
      cb(status);
    } catch (err) {
      console.error('[Firebase] Reinit listener error:', err.message);
    }
  }
}

/**
 * Initialize or live-reconnect Firebase based on the latest .env values.
 * If credentials were removed from .env, cleanly disconnects old Firebase app
 * and switches to local JSON fallback.
 */
function reinitializeFirebase({ force = false, silent = false } = {}) {
  let spec;
  try {
    spec = resolveFirebaseConfig();
  } catch (parseErr) {
    spec = {
      source: 'error',
      projectId: null,
      storageBucket: null,
      error: parseErr.message,
      fingerprint: `error:${parseErr.message}`
    };
  }

  if (!force && activeDb && spec.fingerprint === activeFingerprint) {
    return getFirebaseStatus();
  }

  const previousApp = activeApp;
  const previousMode = activeMode;
  const previousProject = activeProjectId;

  if (spec.source === 'file' || spec.source === 'base64' || spec.source === 'env') {
    try {
      const appName = `oqulix-fb-${++appCounter}`;
      const appOptions = {
        credential: cert(spec.serviceAccount)
      };
      if (spec.projectId) appOptions.projectId = spec.projectId;
      if (spec.storageBucket) appOptions.storageBucket = spec.storageBucket;

      const newApp = initializeApp(appOptions, appName);
      const newDb = getFirestore(newApp);
      const newBucket = spec.storageBucket
        ? getStorage(newApp).bucket(spec.storageBucket)
        : getStorage(newApp).bucket();

      activeApp = newApp;
      activeDb = newDb;
      activeBucket = newBucket;
      activeProjectId = spec.projectId || null;
      activeStorageBucket = spec.storageBucket || null;
      activeMode = 'firebase';
      activeFingerprint = spec.fingerprint;
      activeLastError = null;

      if (spec.source === 'file' && spec.filePath) {
        watchServiceAccountFile(spec.filePath);
      } else {
        unwatchServiceAccountFile();
      }

      if (!silent) {
        const action = previousMode === 'uninitialized' ? 'Connected' : 'Reconnected';
        console.log(
          `[Firebase] ${action} (${spec.source}) -> projectId=${activeProjectId || '(from cert)'}, bucket=${activeStorageBucket || '(default)'}`
        );
      }
    } catch (initErr) {
      console.error('[Firebase] Error initializing Firebase Admin:', initErr.message);
      const fallback = createLocalFallback('');
      activeApp = null;
      activeDb = fallback.db;
      activeBucket = fallback.bucket;
      activeProjectId = null;
      activeStorageBucket = null;
      activeMode = 'local-fallback';
      activeFingerprint = `init-error:${initErr.message}`;
      activeLastError = initErr.message;
      unwatchServiceAccountFile();
    }
  } else {
    // Disconnected (credentials removed or missing)
    const fallback = createLocalFallback('');
    activeApp = null;
    activeDb = fallback.db;
    activeBucket = fallback.bucket;
    activeProjectId = null;
    activeStorageBucket = null;
    activeMode = 'local-fallback';
    activeFingerprint = spec.fingerprint;
    activeLastError = spec.error || null;

    if (spec.source === 'missing-file' && spec.filePath) {
      watchServiceAccountFile(spec.filePath);
    } else {
      unwatchServiceAccountFile();
    }

    if (!silent) {
      if (previousMode === 'firebase') {
        console.warn(`[Firebase] Credentials removed/cleared from .env -> Disconnected from "${previousProject}" and switched to local storage fallback.`);
      } else {
        console.warn(
          `[Firebase] Not configured in .env (${spec.error || 'no credentials set'}). Using local data/ storage fallback.`
        );
      }
    }
  }

  // Safely clean up the previous Firebase Admin app in the background
  if (previousApp && previousApp !== activeApp) {
    deleteApp(previousApp).catch((err) => {
      console.warn('[Firebase] Previous app cleanup warning:', err.message);
    });
  }

  const status = buildStatus();
  if (previousMode !== 'uninitialized') {
    notifyReinitListeners(status);
  }
  return status;
}

function buildStatus() {
  return {
    connected: activeMode === 'firebase',
    mode: activeMode,
    projectId: activeProjectId,
    storageBucket: activeStorageBucket,
    error: activeLastError
  };
}

function getFirebaseStatus() {
  envManager.syncEnvIfChanged();
  return buildStatus();
}

function onFirebaseReinit(listener) {
  if (typeof listener !== 'function') return () => {};
  reinitListeners.add(listener);
  return () => reinitListeners.delete(listener);
}

// Initial setup
reinitializeFirebase();

// Automatically reconnect or disconnect whenever Firebase keys change in .env
envManager.onEnvChange((event) => {
  if (event.hasAny(FIREBASE_ENV_KEYS) || event.fileExists === false) {
    reinitializeFirebase();
  }
});

// Live Proxies so every module holding `const { db, bucket } = require('./firebase')`
// automatically uses the newly connected (or disconnected) Firebase instance!
const dbProxy = new Proxy(
  {},
  {
    get(_target, prop) {
      envManager.syncEnvIfChanged();
      const target = activeDb;
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    }
  }
);

const bucketProxy = new Proxy(
  {},
  {
    get(_target, prop) {
      envManager.syncEnvIfChanged();
      const target = activeBucket;
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    }
  }
);

const exportsObj = {
  db: dbProxy,
  bucket: bucketProxy,
  reinitializeFirebase,
  getFirebaseStatus,
  onFirebaseReinit
};

Object.defineProperty(exportsObj, 'projectId', {
  enumerable: true,
  get: () => {
    envManager.syncEnvIfChanged();
    return activeProjectId;
  }
});

Object.defineProperty(exportsObj, 'storageBucket', {
  enumerable: true,
  get: () => {
    envManager.syncEnvIfChanged();
    return activeStorageBucket;
  }
});

module.exports = exportsObj;
