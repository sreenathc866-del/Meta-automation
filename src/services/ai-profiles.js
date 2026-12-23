const fs = require('fs');
const path = require('path');
const envManager = require('../config/env-manager');
const { db, onFirebaseReinit } = require('./firebase');

const PROFILES_DIR = path.join(__dirname, '../../data/ai_profiles');
const ACTIVE_FILE = path.join(PROFILES_DIR, '_active.json');

let cachedActiveProfileId = undefined;

function ensureProfilesDir() {
  if (!fs.existsSync(PROFILES_DIR)) {
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
  }
  if (!fs.existsSync(ACTIVE_FILE)) {
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify({
      activeProfileId: null,
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  }
}

// Sync saved profiles & active profile from Firestore on startup and whenever Firebase reconnects
async function syncActiveFromFirestore() {
  try {
    ensureProfilesDir();

    // Sync any saved profiles stored in Firestore so Render redeploys never lose custom profiles
    try {
      const profilesSnap = await db.collection('ai_profiles').get();
      if (!profilesSnap.empty) {
        profilesSnap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && data.id && data.instructions) {
            const safeId = sanitizeProfileId(data.id);
            const filePath = path.join(PROFILES_DIR, `${safeId}.json`);
            if (!fs.existsSync(filePath)) {
              fs.writeFileSync(filePath, JSON.stringify({ ...data, id: safeId }, null, 2), 'utf8');
            }
          }
        });
      }
    } catch (profErr) {
      // Optional sync
    }

    const doc = await db.collection('ai_settings').doc('active').get();
    if (doc.exists && doc.data().activeProfileId !== undefined) {
      const candidateId = doc.data().activeProfileId || null;
      // Only activate if the profile file actually exists
      if (candidateId && fs.existsSync(path.join(PROFILES_DIR, `${sanitizeProfileId(candidateId)}.json`))) {
        cachedActiveProfileId = sanitizeProfileId(candidateId);
      } else {
        cachedActiveProfileId = null;
      }
      fs.writeFileSync(ACTIVE_FILE, JSON.stringify({
        activeProfileId: cachedActiveProfileId,
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf8');
      console.log(`[AI Profiles] Synced active profile from Firestore: ${cachedActiveProfileId}`);
    }
  } catch (err) {
    console.warn('[AI Profiles] Firestore sync skipped:', err.message);
  }
}

syncActiveFromFirestore();

onFirebaseReinit(() => {
  cachedActiveProfileId = undefined;
  syncActiveFromFirestore();
});

function sanitizeProfileId(rawId) {
  return String(rawId || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || `profile_${Date.now()}`;
}

function getActiveProfileId() {
  if (cachedActiveProfileId !== undefined) {
    if (cachedActiveProfileId && !fs.existsSync(path.join(PROFILES_DIR, `${cachedActiveProfileId}.json`))) {
      cachedActiveProfileId = null;
    }
    return cachedActiveProfileId;
  }
  ensureProfilesDir();
  try {
    const data = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
    const candidate = data.activeProfileId ? sanitizeProfileId(data.activeProfileId) : null;
    cachedActiveProfileId = (candidate && fs.existsSync(path.join(PROFILES_DIR, `${candidate}.json`)))
      ? candidate
      : null;
    return cachedActiveProfileId;
  } catch (err) {
    return null;
  }
}

function setActiveProfile(profileId) {
  ensureProfilesDir();
  const nextId = profileId ? sanitizeProfileId(profileId) : null;
  if (nextId) {
    const filePath = path.join(PROFILES_DIR, `${nextId}.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Profile "${nextId}" not found.`);
    }
  }
  cachedActiveProfileId = nextId;
  fs.writeFileSync(ACTIVE_FILE, JSON.stringify({
    activeProfileId: nextId,
    updatedAt: new Date().toISOString()
  }, null, 2), 'utf8');

  // Persist to Firestore so Render redeploys/restarts keep your choice
  db.collection('ai_settings').doc('active').set({
    activeProfileId: nextId,
    updatedAt: new Date().toISOString()
  }).catch(err => console.warn('[AI Profiles] Firestore save warning:', err.message));

  return nextId;
}

function listProfiles() {
  ensureProfilesDir();
  const activeProfileId = getActiveProfileId();
  const files = fs.readdirSync(PROFILES_DIR).filter(f => f.endsWith('.json') && f !== '_active.json');

  const profiles = files.map(file => {
    try {
      const content = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), 'utf8'));
      return {
        ...content,
        fileName: file,
        isActive: content.id === activeProfileId
      };
    } catch (err) {
      return null;
    }
  }).filter(Boolean);

  profiles.sort((a, b) => {
    if (a.isActive && !b.isActive) return -1;
    if (!a.isActive && b.isActive) return 1;
    return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
  });

  return { activeProfileId, profiles };
}

function getProfile(profileId) {
  ensureProfilesDir();
  const safeId = sanitizeProfileId(profileId);
  const filePath = path.join(PROFILES_DIR, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  const content = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    ...content,
    fileName: `${safeId}.json`,
    isActive: content.id === getActiveProfileId()
  };
}

function getActiveProfile() {
  const activeId = getActiveProfileId();
  if (!activeId) return null;
  return getProfile(activeId);
}

function saveProfile({
  id,
  name,
  businessName,
  description,
  instructions,
  sendSamplePhotos,
  sampleImages,
  paymentEnabled,
  paymentUpiId,
  paymentPayeeName,
  paymentAmount,
  paymentQrImage,
  activate = false
}) {
  ensureProfilesDir();
  const safeId = sanitizeProfileId(id || name);
  const filePath = path.join(PROFILES_DIR, `${safeId}.json`);

  // Preserve existing sampleImages & payment config if not explicitly passed
  let existingSampleImages = [];
  let existingPayment = {
    paymentEnabled: false,
    paymentUpiId: '',
    paymentPayeeName: '',
    paymentAmount: '',
    paymentQrImage: ''
  };
  if (fs.existsSync(filePath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(prev.sampleImages)) existingSampleImages = prev.sampleImages;
      existingPayment = {
        paymentEnabled: Boolean(prev.paymentEnabled || prev.paymentQrImage),
        paymentUpiId: String(prev.paymentUpiId || ''),
        paymentPayeeName: String(prev.paymentPayeeName || ''),
        paymentAmount: String(prev.paymentAmount || ''),
        paymentQrImage: String(prev.paymentQrImage || '')
      };
    } catch (e) {}
  }

  const defaultCompany = envManager.getEnv('COMPANY_NAME', '');
  const resolvedQr = paymentQrImage !== undefined ? String(paymentQrImage || '').trim() : existingPayment.paymentQrImage;
  const resolvedUpi = paymentUpiId !== undefined ? String(paymentUpiId || '').trim() : existingPayment.paymentUpiId;
  const resolvedPayee = paymentPayeeName !== undefined ? String(paymentPayeeName || '').trim() : existingPayment.paymentPayeeName;
  const resolvedAmt = paymentAmount !== undefined ? String(paymentAmount || '').trim() : existingPayment.paymentAmount;
  const resolvedEnabled = paymentEnabled !== undefined
    ? Boolean(paymentEnabled)
    : (existingPayment.paymentEnabled || Boolean(resolvedQr || resolvedUpi));

  const profileData = {
    id: safeId,
    name: String(name || safeId).trim(),
    businessName: String(businessName || defaultCompany || name || '').trim(),
    description: String(description || '').trim(),
    instructions: String(instructions || '').trim(),
    sendSamplePhotos: Boolean(sendSamplePhotos),
    sampleImages: Array.isArray(sampleImages) ? sampleImages : existingSampleImages,
    paymentEnabled: resolvedEnabled,
    paymentUpiId: resolvedUpi,
    paymentPayeeName: resolvedPayee,
    paymentAmount: resolvedAmt,
    paymentQrImage: resolvedQr,
    updatedAt: new Date().toISOString()
  };

  fs.writeFileSync(filePath, JSON.stringify(profileData, null, 2), 'utf8');

  // Persist to Firestore so custom profiles survive Render redeploys
  db.collection('ai_profiles').doc(safeId).set(profileData).catch((err) => {
    console.warn('[AI Profiles] Firestore profile save warning:', err.message);
  });

  if (activate) {
    setActiveProfile(safeId);
  }

  return getProfile(safeId);
}

function deleteProfile(profileId) {
  ensureProfilesDir();
  const safeId = sanitizeProfileId(profileId);
  const filePath = path.join(PROFILES_DIR, `${safeId}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  db.collection('ai_profiles').doc(safeId).delete().catch(() => {});
  if (getActiveProfileId() === safeId) {
    setActiveProfile(null);
  }
  return true;
}

module.exports = {
  PROFILES_DIR,
  listProfiles,
  getProfile,
  getActiveProfile,
  getActiveProfileId,
  setActiveProfile,
  saveProfile,
  deleteProfile
};
