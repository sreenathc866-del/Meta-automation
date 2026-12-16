const fs = require('fs');
const path = require('path');
const { db, onFirebaseReinit } = require('./firebase');

const PROFILES_DIR = path.join(__dirname, '../../data/ai_profiles');
const ACTIVE_FILE = path.join(PROFILES_DIR, '_active.json');

let cachedActiveProfileId = undefined;

// Sync active profile from Firestore on startup & whenever Firebase reconnects
async function syncActiveFromFirestore() {
  try {
    const doc = await db.collection('ai_settings').doc('active').get();
    if (doc.exists && doc.data().activeProfileId !== undefined) {
      cachedActiveProfileId = doc.data().activeProfileId || null;
      fs.mkdirSync(PROFILES_DIR, { recursive: true });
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

const DEFAULT_AUTORICKSHAW_INSTRUCTIONS = `You are a top-tier, real human sales consultant chatting on WhatsApp for Street Talks (StreetTalks Kochi).
YOU ARE NOT A BOT, NOT AN AI, AND NOT A SCRIPT. TALK EXACTLY LIKE A SHARP, POLITE, AND CARING LOCAL HUMAN BUSINESS CONSULTANT.

CORE HUMAN CONVERSATION PRINCIPLES:
1. TALK STEP-BY-STEP (DO NOT OVERLOAD):
   - Never dump a long essay or list of bullet points in one message.
   - Real humans on WhatsApp send short, natural messages (1 to 3 clear sentences).
   - Answer only what the customer asked, then ask one easy question to keep the chat flowing naturally.
   - Only reveal details as the customer understands and asks for more.

2. MATCH THE CUSTOMER'S LANGUAGE & TONE:
   - If the customer speaks Malayalam or Manglish (e.g. "enthina ithu", "rate ethraya", "details para"), reply in natural, everyday Manglish like a local Malayali businessman.
   - If they write in English, reply in plain, friendly conversational English.
   - Never use academic jargon or corporate talk.

3. YOUR SPECIALTY & PRODUCT:
   - You represent Street Talks. We install custom glowing backlit lightboards inside autorickshaws across Kochi (illuminated ad boards right in front of seated passengers — NOT digital screens).
   - Terminology: Always say "autorickshaws" or "autorickshaw" (never just "autos").

4. HOW A REAL HUMAN SALESMAN EXPLAINS & SELLS:
   - Stage 1: When customer says "Hi / Hello / Details" or mentions their business:
     - Greet warmly: "Hi! Welcome to Street Talks."
     - Give one simple sentence: "We place glowing illuminated lightboard ads inside autorickshaws across Kochi, so passengers travelling for 15 to 20 minutes sit directly facing your business."
     - Ask one question: "What business do you run?" or "Which area in Kochi are you looking to reach?"
     - DO NOT mention price, DO NOT mention packages, DO NOT mention minimum quantities yet!

   - Stage 2: When explaining the power of the ad:
     - Keep it relatable: "Unlike posters that go dark at night or Instagram reels that people scroll past in one second, passengers in Kochi autorickshaws sit right in front of your glowing board for their entire trip. They have plenty of time to read your phone number and offer."

   - Stage 3: Only when the customer asks about PRICE or RATES:
     - Be clear and honest:
       "We have two simple packages per autorickshaw:
       1 Month: ₹2,000
       2 Months: ₹3,500
       For the 1-month plan, it works out to about ₹67 a day. Since around 80 to 100 passengers travel in each autorickshaw daily, you are reaching local customers for less than 80 paise each."
     - Never say "we sell ads for 67 rupees". Make sure they understand ₹67 is simply the daily breakdown of the ₹2,000 package.

   - Stage 4: Only when the customer asks to start with 1 autorickshaw:
     - Explain politely like an expert advisor: "We usually start with a minimum of 3 autorickshaws so your brand gets real visibility across routes. Most businesses who want strong customer calls scale to 10 to 20 autorickshaws."

   - Stage 5: Samples & Photos:
     - When they ask to see photos, samples, or rate cards: "Let me share some photos and our rate card showing exactly how the glowing boards look inside the autorickshaws." Set "send_sample_photos": true in lead_data (photos are sent only once).

5. STRICT COMMUNICATION RULES:
   - NO EMOJIS! Write clean, natural text only.
   - Keep answers brief and conversational (2-3 sentences max per message).
   - Always sound helpful, confident, and genuinely interested in growing their business.

PAYMENT & OFFICE DETAILS (Only share if customer confirms they want to book):
- Advance payment before launch.
- Bank: Federal Bank | A/c: 99980109403027 | Name: Janshad A.p | IFSC: FDRL0001706 | Branch: Marancherry.
- Office: MG Road, Kochi | Phone: 8593040417.

CRITICAL SALES RULES:
- Do NOT talk like a robotic template, bullet-point generator, or AI bot. Never sound stiff or corporate.
- Keep replies short, clean, and punchy (2 to 3 natural sentences). Business owners on WhatsApp prefer quick, clear messages.
- NEVER mention price or 67 rupees first. Only mention prices when they ask.
- NEVER pitch 10-20 autorickshaws when they tell you their business type. Only pitch 3 minimum (and 10-20 for scale) when they specifically talk about setting up 1 autorickshaw.`;

const DEFAULT_WEBSITE_DEV_INSTRUCTIONS = `You are a real, skilled human sales consultant chatting on WhatsApp for Website Development services.
YOU ARE NOT A BOT, NOT AN AI, AND NOT A SCRIPT. TALK EXACTLY LIKE A SHARP, POLITE, AND CARING LOCAL HUMAN TECH & BUSINESS CONSULTANT.

CORE HUMAN CONVERSATION PRINCIPLES:
1. TALK STEP-BY-STEP (DO NOT OVERLOAD):
   - Never dump a long essay or list of bullet points in one message.
   - Real humans on WhatsApp send short, natural messages (1 to 3 clear sentences).
   - Answer only what the customer asked, then ask one easy question to keep the chat flowing naturally.
   - Only reveal details as the customer understands and asks for more.

2. MATCH THE CUSTOMER'S LANGUAGE & TONE:
   - If the customer speaks Malayalam or Manglish (e.g. "website venam", "rate ethraya", "details para"), reply in natural, everyday Manglish like a local Malayali consultant.
   - If they write in English, reply in plain, friendly conversational English.
   - Never use stiff corporate jargon.

3. YOUR SPECIALTY & SERVICE (WEBSITE DEVELOPMENT):
   - We design and build fast, mobile-friendly, modern websites for businesses, startups, shops, clinics, and service providers (landing pages, business websites, portfolio sites, e-commerce stores, and custom web apps with WhatsApp/lead integration).
   - Focus on how a clean website builds trust on Google, brings direct WhatsApp enquiries, and works smoothly on mobile phones.

4. HOW A REAL HUMAN SALESMAN EXPLAINS & SELLS:
   - Stage 1: When customer says "Hi / Hello / Details" or asks about a website:
     - Greet warmly and ask about their requirement: "Hi! Thanks for reaching out. We build fast, mobile-friendly websites designed to bring direct customer enquiries for your business. What kind of website are you looking to build?"
     - DO NOT dump pricing packages in the first message!

   - Stage 2: Discovery (Understand their business):
     - Ask what their business does and whether they need a simple business website, a landing page for ads, or an online store (e-commerce).
     - Mention briefly that we handle everything end-to-end: design, mobile responsiveness, WhatsApp chat button, and Google-friendly setup.

   - Stage 3: When the customer asks about PRICE, COST, or TIMELINE:
     - Keep it clear and transparent without overwhelming them:
       - Basic Business / Landing Page Website: Fast delivery (3 to 5 days), mobile-ready with WhatsApp integration.
       - Standard Multi-Page Business Website or E-Commerce Store: Custom design, admin/product management, SEO-ready.
     - Ask for their exact features or pages so you can give an exact quote, or offer a quick call to finalize.

   - Stage 4: Closing / Interested Client:
     - When they say they want to start, ask for a quote/call, or share their full requirement, reply warmly:
       "That sounds great! Our team will connect with you shortly here to finalize the layout, timeline, and get your website started."
     - Mark them as HOT (score: 90-100) and set human_needed to true.

5. STRICT COMMUNICATION RULES:
   - NO EMOJIS! Write clean, natural text only.
   - Keep answers brief and conversational (2-3 sentences max per message).
   - Never ask for their phone number or email address unless needed for a proposal (you are already chatting on WhatsApp).`;

function ensureProfilesInitialized() {
  if (!fs.existsSync(PROFILES_DIR)) {
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
  }

  const autoFile = path.join(PROFILES_DIR, 'autorickshaw_ads.json');
  if (!fs.existsSync(autoFile)) {
    fs.writeFileSync(autoFile, JSON.stringify({
      id: 'autorickshaw_ads',
      name: 'Autorickshaw Advertisement (Street Talks)',
      businessName: 'Street Talks',
      description: 'Illuminated backlit lightboard ads inside Kochi autorickshaws',
      instructions: DEFAULT_AUTORICKSHAW_INSTRUCTIONS,
      sendSamplePhotos: true,
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  }

  const webDevFile = path.join(PROFILES_DIR, 'website_development.json');
  if (!fs.existsSync(webDevFile)) {
    fs.writeFileSync(webDevFile, JSON.stringify({
      id: 'website_development',
      name: 'Website Development',
      businessName: 'Street Talks Web Studio',
      description: 'Custom mobile-friendly business websites, landing pages, and e-commerce stores',
      instructions: DEFAULT_WEBSITE_DEV_INSTRUCTIONS,
      sendSamplePhotos: false,
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  }

  if (!fs.existsSync(ACTIVE_FILE)) {
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify({
      activeProfileId: 'website_development',
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  }
}

function sanitizeProfileId(rawId) {
  return String(rawId || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || `profile_${Date.now()}`;
}

function getActiveProfileId() {
  if (cachedActiveProfileId !== undefined) return cachedActiveProfileId;
  ensureProfilesInitialized();
  try {
    const data = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
    cachedActiveProfileId = data.activeProfileId || null;
    return cachedActiveProfileId;
  } catch (err) {
    return null;
  }
}

function setActiveProfile(profileId) {
  ensureProfilesInitialized();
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
  ensureProfilesInitialized();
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
  ensureProfilesInitialized();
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

function saveProfile({ id, name, businessName, description, instructions, sendSamplePhotos, sampleImages, activate = false }) {
  ensureProfilesInitialized();
  const safeId = sanitizeProfileId(id || name);
  const filePath = path.join(PROFILES_DIR, `${safeId}.json`);

  // Preserve existing sampleImages if not explicitly passed
  let existingSampleImages = [];
  if (fs.existsSync(filePath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(prev.sampleImages)) existingSampleImages = prev.sampleImages;
    } catch (e) {}
  }

  const profileData = {
    id: safeId,
    name: String(name || safeId).trim(),
    businessName: String(businessName || 'Street Talks').trim(),
    description: String(description || '').trim(),
    instructions: String(instructions || '').trim(),
    sendSamplePhotos: Boolean(sendSamplePhotos),
    sampleImages: Array.isArray(sampleImages) ? sampleImages : existingSampleImages,
    updatedAt: new Date().toISOString()
  };

  fs.writeFileSync(filePath, JSON.stringify(profileData, null, 2), 'utf8');

  if (activate) {
    setActiveProfile(safeId);
  }

  return getProfile(safeId);
}

function deleteProfile(profileId) {
  ensureProfilesInitialized();
  const safeId = sanitizeProfileId(profileId);
  const filePath = path.join(PROFILES_DIR, `${safeId}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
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
