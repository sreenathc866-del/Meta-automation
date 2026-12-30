const { db, bucket } = require('./firebase');
const { searchOqulixKnowledge } = require('../rag/search');
const { generateWhatsAppResponse, classifyAndCasualDiscoveryReply } = require('../ai/whatsapp-gemini');
const { getActiveProfile, getActiveProfileId, listProfiles, getProfile } = require('./ai-profiles');
const { sendSystemAlert } = require('./alert-notifier');
const envManager = require('../config/env-manager');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const FormData = require('form-data');

// Cache ad_campaigns for fast multi-campaign AI routing on incoming webhooks
let cachedCampaignsForMatch = [];
let cachedCampaignsFetchedAt = 0;
const CAMPAIGN_MATCH_CACHE_TTL_MS = 30 * 1000;

function invalidateCampaignMatchCache() {
  cachedCampaignsFetchedAt = 0;
}

function normalizeMatchText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function getCampaignsForMatching() {
  const now = Date.now();
  if (cachedCampaignsFetchedAt > 0 && (now - cachedCampaignsFetchedAt) < CAMPAIGN_MATCH_CACHE_TTL_MS) {
    return cachedCampaignsForMatch;
  }
  try {
    const snap = await db.collection('ad_campaigns').get();
    const list = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    list.sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0));
    cachedCampaignsForMatch = list;
    cachedCampaignsFetchedAt = now;
    return list;
  } catch (err) {
    return cachedCampaignsForMatch;
  }
}

async function matchCampaignForIncoming({ incomingMessage, referralData, lead }) {
  const camps = await getCampaignsForMatching();
  if (!Array.isArray(camps) || camps.length === 0) return null;

  const adIdCandidates = [referralData?.source_id, lead?.ad_id].filter(Boolean).map(String);

  // 1. Exact Ad ID or Campaign ID match from Meta Click-to-WhatsApp referral
  if (adIdCandidates.length > 0) {
    const direct = camps.find(c =>
      adIdCandidates.includes(String(c.meta_ad_id || '')) ||
      (Array.isArray(c.meta_ad_ids) && c.meta_ad_ids.some(aid => adIdCandidates.includes(String(aid)))) ||
      adIdCandidates.includes(String(c.meta_campaign_id || '')) ||
      adIdCandidates.includes(String(c.id || ''))
    );
    if (direct) return direct;

    // Resolve Ad ID -> parent Campaign ID via Meta Graph API (cached)
    if (referralData?.source_id) {
      try {
        const metaAdsService = require('./meta-ads');
        const resolvedCampId = await metaAdsService.getAdCampaignId(referralData.source_id);
        if (resolvedCampId) {
          const byParent = camps.find(c => String(c.meta_campaign_id || '') === resolvedCampId || String(c.id || '') === resolvedCampId);
          if (byParent) return byParent;
        }
      } catch (e) {}
    }
  }

  // 2. Previously matched campaign pinned on lead (only when no new conflicting referral arrived)
  if (!referralData && lead?.matched_campaign_id) {
    const persisted = camps.find(c => String(c.meta_campaign_id || c.id) === String(lead.matched_campaign_id));
    if (persisted) return persisted;
  }

  // 3. Meta referral headline / body text match
  const refHeadline = normalizeMatchText(referralData?.headline);
  const refBody = normalizeMatchText(referralData?.body);
  if (refHeadline.length >= 6 || refBody.length >= 8) {
    const byHeadline = camps.find(c => {
      const ch = normalizeMatchText(c.headline);
      const cp = normalizeMatchText(c.primaryText);
      if (refHeadline.length >= 6 && ch && (ch === refHeadline || ch.includes(refHeadline) || refHeadline.includes(ch))) return true;
      if (refBody.length >= 8 && cp && (cp === refBody || cp.includes(refBody) || refBody.includes(cp))) return true;
      return false;
    });
    if (byHeadline) return byHeadline;
  }

  // 4. Customer message matching a Campaign's Pre-filled Customer Message (or Welcome Message)
  const normIn = normalizeMatchText(incomingMessage);
  if (normIn.length >= 5) {
    const matches = camps.filter(c => {
      const pre = normalizeMatchText(c.prefilledMessage);
      const wel = normalizeMatchText(c.welcomeMessage);
      if (pre.length >= 5 && (pre === normIn || (pre.length >= 10 && (normIn.includes(pre) || pre.includes(normIn))))) return true;
      if (wel.length >= 12 && (wel === normIn || normIn.includes(wel))) return true;
      return false;
    });
    if (matches.length === 1) {
      return matches[0];
    }
    if (matches.length > 1) {
      // Safe disambiguation: if all matching campaigns point to the same AI profile, return the first match
      const profileIds = new Set(matches.map(m => m.aiProfileId || '').filter(Boolean));
      if (profileIds.size === 1) {
        return matches[0];
      }
    }
  }

  return null;
}

const PUBLIC_DIR = path.join(__dirname, '../../public');
// Cache Meta media IDs for local sample files (Meta media IDs stay valid ~30 days; refresh every 20 days)
const metaMediaIdCache = new Map();
const META_MEDIA_CACHE_TTL_MS = 20 * 24 * 60 * 60 * 1000;

const WHATSAPP_ENV_KEYS = [
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_PHONE_ID',
  'WHATSAPP_BUSINESS_ACCOUNT_ID',
  'WHATSAPP_VERIFY_TOKEN',
  'META_GRAPH_API_VERSION',
  'BASE_URL',
  'RENDER_EXTERNAL_URL'
];

let detectedBaseUrl = '';

function setDetectedBaseUrl(url) {
  if (url && typeof url === 'string') {
    detectedBaseUrl = url.replace(/\/+$/, '');
  }
}

function getWhatsAppConfig() {
  const token = envManager.getEnv('WHATSAPP_ACCESS_TOKEN') || envManager.getEnv('WHATSAPP_TOKEN');
  const phoneId = envManager.getEnv('WHATSAPP_PHONE_NUMBER_ID') || envManager.getEnv('WHATSAPP_PHONE_ID');
  const businessAccountId = envManager.getEnv('WHATSAPP_BUSINESS_ACCOUNT_ID');
  const graphVersion = envManager.getEnv('META_GRAPH_API_VERSION', 'v20.0');
  const verifyToken = envManager.getEnv('WHATSAPP_VERIFY_TOKEN') || envManager.getEnv('META_WEBHOOK_VERIFY_TOKEN');
  return {
    token,
    phoneId,
    businessAccountId,
    graphVersion,
    graphBaseUrl: `https://graph.facebook.com/${graphVersion}`,
    configured: Boolean(token && phoneId),
    webhookVerifyConfigured: Boolean(verifyToken)
  };
}

// In-memory set to guarantee photos are ONLY sent ONCE per phone number across the session
const photosSentNumbers = new Set();

// In-memory 1-minute flood tracker (10+ messages in 60s -> mark SPAM & pause AI)
const incomingTimestampsByPhone = new Map();
const SPAM_WINDOW_MS = 60 * 1000;
const SPAM_THRESHOLD = 10;

// In-memory 15-minute greeting cooldown tracker per phone number
const recentGreetingStateByPhone = new Map();
const GREETING_COOLDOWN_MS = 15 * 60 * 1000;

function normalizeLeadScore(rawScore, fallback = 15) {
  const num = Number(rawScore);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function getScoreTier(score) {
  const s = normalizeLeadScore(score, 0);
  if (s >= 75) return 'HIGH';
  if (s >= 45) return 'MEDIUM';
  return 'LOW';
}

function isGenericLeadName(name) {
  const clean = String(name || '').trim();
  if (!clean) return true;
  return /^(unknown|unknown user|whatsapp customer|broadcast recipient|lead ad user|customer|user)$/i.test(clean);
}

function resolveLegacyScore(lead) {
  if (lead && lead.lead_score !== undefined && lead.lead_score !== null && Number.isFinite(Number(lead.lead_score))) {
    return normalizeLeadScore(lead.lead_score, 15);
  }
  const st = String(lead?.lead_status || '').toUpperCase();
  if (st === 'HOT' || st === 'HIGH') return 85;
  if (st === 'WARM' || st === 'MEDIUM') return 55;
  if (st === 'COLD') return 25;
  return 15;
}

envManager.onEnvChange((event) => {
  if (event.hasAny(WHATSAPP_ENV_KEYS) || event.fileExists === false) {
    photosSentNumbers.clear();
    metaMediaIdCache.clear();
    incomingTimestampsByPhone.clear();
    recentGreetingStateByPhone.clear();
    const cfg = getWhatsAppConfig();
    if (cfg.configured) {
      console.log(`[WhatsApp] Configuration updated from .env -> phoneId=${cfg.phoneId}, version=${cfg.graphVersion}`);
    } else {
      console.warn('[WhatsApp] Credentials removed/cleared from .env -> WhatsApp Cloud API disconnected.');
    }
  }
});

/**
 * Sends a message back to the customer via WhatsApp Cloud API
 */
async function sendWhatsAppMessage(to, text, options = {}) {
  const { detailed = false } = options || {};
  const { token: WHATSAPP_TOKEN, phoneId: WHATSAPP_PHONE_ID, graphBaseUrl } = getWhatsAppConfig();

  console.log(`[WhatsApp] Sending message to ${to}: "${text}"`);
  
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) {
    const missingErr = 'WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID missing in .env.';
    console.warn(`[WhatsApp] Warning: ${missingErr}`);
    return detailed ? { wamid: null, error: missingErr } : null;
  }

  try {
    const response = await axios.post(
      `${graphBaseUrl}/${WHATSAPP_PHONE_ID}/messages`,
      {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to,
        type: "text",
        text: { body: text }
      },
      {
        headers: {
          'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );
    const wamid = response.data?.messages?.[0]?.id;
    console.log('[WhatsApp] Outbound message sent successfully! Response ID:', wamid);
    return detailed ? { wamid, error: null } : wamid;
  } catch (error) {
    const errMsg = error.response?.data?.error?.error_user_msg || error.response?.data?.error?.message || error.message;
    console.error('[WhatsApp] Failed to send message:', error.response?.data || error.message);
    sendSystemAlert({
      category: 'META',
      title: 'WhatsApp Cloud API Message Failed',
      message: errMsg,
      details: `Recipient: ${to}\nCode: ${error.response?.data?.error?.code || 'N/A'}`
    }).catch(() => {});
    return detailed ? { wamid: null, error: errMsg } : null;
  }
}

function resolveLocalPublicFile(mediaUrl) {
  if (!mediaUrl || typeof mediaUrl !== 'string') return null;
  let relPath = null;
  if (mediaUrl.startsWith('/images/') || mediaUrl.startsWith('/uploads/')) {
    relPath = mediaUrl;
  } else {
    try {
      const parsed = new URL(mediaUrl);
      if (parsed.pathname && (parsed.pathname.startsWith('/images/') || parsed.pathname.startsWith('/uploads/'))) {
        relPath = parsed.pathname;
      }
    } catch (e) {}
  }
  if (!relPath) return null;
  const cleanRel = decodeURIComponent(relPath).replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, cleanRel);
  if (!fullPath.startsWith(path.resolve(PUBLIC_DIR))) return null;
  return fs.existsSync(fullPath) ? fullPath : null;
}

function guessMediaMime(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.pdf') return 'application/pdf';
  return 'application/octet-stream';
}

async function uploadBufferMediaToMeta(buffer, mimeType, filename, token, phoneId, graphBaseUrl) {
  const cleanMime = String(mimeType || 'application/octet-stream').split(';')[0].trim();
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', cleanMime);
  form.append('file', buffer, {
    filename: filename || 'media',
    contentType: cleanMime
  });

  const res = await axios.post(`${graphBaseUrl}/${phoneId}/media`, form, {
    headers: {
      'Authorization': `Bearer ${token}`,
      ...form.getHeaders()
    },
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    timeout: 30000
  });

  return res.data?.id || null;
}

async function uploadLocalMediaToMeta(localFilePath, token, phoneId, graphBaseUrl) {
  const stat = fs.statSync(localFilePath);
  const cacheKey = `${phoneId}:${localFilePath}:${stat.mtimeMs}`;
  const cached = metaMediaIdCache.get(cacheKey);
  if (cached && (Date.now() - cached.uploadedAt) < META_MEDIA_CACHE_TTL_MS) {
    return cached.mediaId;
  }

  const mime = guessMediaMime(localFilePath);
  const buffer = fs.readFileSync(localFilePath);
  const mediaId = await uploadBufferMediaToMeta(buffer, mime, path.basename(localFilePath), token, phoneId, graphBaseUrl);
  if (mediaId) {
    metaMediaIdCache.set(cacheKey, { mediaId, uploadedAt: Date.now() });
    console.log(`[WhatsApp] Uploaded local media "${path.basename(localFilePath)}" -> Meta media_id=${mediaId}`);
  }
  return mediaId || null;
}

/**
 * Sends media back to the customer via WhatsApp Cloud API
 * type can be 'image', 'video', 'audio', 'document'
 */
async function sendWhatsAppMedia(to, type, mediaUrl, caption = '', options = {}) {
  const { mediaBuffer = null, mediaMimeType = '', mediaFilename = '', isVoiceNote = false, detailed = false } = options || {};
  const { token: WHATSAPP_TOKEN, phoneId: WHATSAPP_PHONE_ID, graphBaseUrl } = getWhatsAppConfig();

  console.log(`[WhatsApp] Sending ${type} to ${to}: ${mediaUrl || mediaFilename}`);
  
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) {
    const missingErr = 'WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID missing in .env.';
    console.warn(`[WhatsApp] Warning: ${missingErr}`);
    return detailed ? { wamid: null, error: missingErr } : null;
  }

  try {
    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: to,
      type: type,
    };

    // Upload media buffer or local file directly to Meta /media endpoint so Meta never fails fetching URLs
    let uploadedMediaId = null;
    if (Buffer.isBuffer(mediaBuffer) && mediaBuffer.length > 0) {
      try {
        uploadedMediaId = await uploadBufferMediaToMeta(mediaBuffer, mediaMimeType || guessMediaMime(mediaFilename || mediaUrl), mediaFilename || `upload.${type === 'audio' ? 'ogg' : 'bin'}`, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, graphBaseUrl);
      } catch (bufUpErr) {
        console.warn('[WhatsApp] Direct buffer upload failed, falling back to URL link:', bufUpErr.response?.data || bufUpErr.message);
      }
    }

    if (!uploadedMediaId) {
      const localPath = resolveLocalPublicFile(mediaUrl);
      if (localPath) {
        try {
          uploadedMediaId = await uploadLocalMediaToMeta(localPath, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, graphBaseUrl);
        } catch (upErr) {
          console.warn('[WhatsApp] Direct media upload failed, falling back to URL link:', upErr.response?.data || upErr.message);
        }
      }
    }

    const mediaPayload = uploadedMediaId ? { id: uploadedMediaId } : { link: mediaUrl };
    if (caption && ['image', 'video', 'document'].includes(type)) {
      mediaPayload.caption = String(caption).slice(0, 1024);
    }
    if (type === 'audio' && isVoiceNote && (/ogg/i.test(mediaMimeType) || /\.ogg(\?|$)/i.test(String(mediaUrl || mediaFilename)))) {
      mediaPayload.voice = true;
    }
    payload[type] = mediaPayload;

    const response = await axios.post(
      `${graphBaseUrl}/${WHATSAPP_PHONE_ID}/messages`,
      payload,
      {
        headers: {
          'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );
    const wamid = response.data?.messages?.[0]?.id;
    console.log(`[WhatsApp] Outbound ${type} sent successfully (${uploadedMediaId ? 'media_id' : 'link'}${mediaPayload.voice ? ', voice_note' : ''})! Response ID:`, wamid);
    return detailed ? { wamid, error: null } : wamid;
  } catch (error) {
    const errMsg = error.response?.data?.error?.error_user_msg || error.response?.data?.error?.message || error.message;
    console.error(`[WhatsApp] Failed to send ${type}:`, error.response?.data || error.message);
    sendSystemAlert({
      category: 'META',
      title: `WhatsApp Cloud API ${type} Delivery Failed`,
      message: errMsg,
      details: `Recipient: ${to}\nURL: ${mediaUrl}`
    }).catch(() => {});
    return detailed ? { wamid: null, error: errMsg } : null;
  }
}

/**
 * Recalls (deletes for everyone) a message sent by the business.
 */
async function recallWhatsAppMessage(wamid) {
  const { token: WHATSAPP_TOKEN, phoneId: WHATSAPP_PHONE_ID, graphBaseUrl } = getWhatsAppConfig();
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID || !wamid) return false;

  try {
    console.log(`[WhatsApp] Recalling message ID: ${wamid}`);
    await axios.post(
      `${graphBaseUrl}/${WHATSAPP_PHONE_ID}/messages`,
      {
        messaging_product: "whatsapp",
        status: "inactive",
        message_id: wamid
      },
      {
        headers: {
          'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );
    console.log(`[WhatsApp] Successfully recalled message ID: ${wamid}`);
    return true;
  } catch (error) {
    console.error(`[WhatsApp] Failed to recall message:`, error.response?.data || error.message);
    return false;
  }
}

/**
 * Sends a read receipt (blue ticks) back to WhatsApp Cloud API
 */
async function markMessageAsRead(messageId) {
  const { token: WHATSAPP_TOKEN, phoneId: WHATSAPP_PHONE_ID, graphBaseUrl } = getWhatsAppConfig();
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID || !messageId) return;

  try {
    await axios.post(
      `${graphBaseUrl}/${WHATSAPP_PHONE_ID}/messages`,
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId
      },
      {
        headers: {
          'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );
  } catch (error) {
    console.error('[WhatsApp] Failed to mark as read:', error.response?.data || error.message);
  }
}

/**
 * Download WhatsApp Media and upload to Firebase Storage
 */
async function downloadWhatsAppMedia(mediaId) {
  const { token: WHATSAPP_TOKEN, graphBaseUrl } = getWhatsAppConfig();
  if (!WHATSAPP_TOKEN) {
    console.warn('[WhatsApp] Cannot download media: WHATSAPP_ACCESS_TOKEN missing in .env.');
    return null;
  }
  try {
    const res = await axios.get(`${graphBaseUrl}/${mediaId}`, {
      headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}` }
    });
    const mediaUrl = res.data.url;
    let mimeType = res.data.mime_type || 'audio/ogg';
    // Clean mimeType for AI model (strip codecs parameter if present, e.g. "audio/ogg; codecs=opus" -> "audio/ogg")
    const cleanMimeType = mimeType.split(';')[0].trim();
    
    const mediaRes = await axios.get(mediaUrl, {
      responseType: 'arraybuffer',
      headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}` }
    });
    
    const audioBuffer = Buffer.from(mediaRes.data);
    const base64Audio = audioBuffer.toString('base64');

    // Attempt Firebase Storage upload in background or try/catch so storage failure never breaks AI understanding
    let publicUrl = null;
    try {
      const ext = cleanMimeType.split('/')[1] || 'ogg';
      const filename = `whatsapp_media/${Date.now()}-${mediaId}.${ext}`;
      const fileUpload = bucket.file(filename);

      await fileUpload.save(audioBuffer, {
        contentType: cleanMimeType,
        public: true,
        metadata: {
          firebaseStorageDownloadTokens: Date.now()
        }
      });

      try {
        await fileUpload.makePublic();
        publicUrl = `https://storage.googleapis.com/${bucket.name}/${filename}`;
      } catch (e) {
        publicUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(filename)}?alt=media`;
      }
    } catch (storageErr) {
      console.warn("[WhatsApp] Firebase storage upload skipped or failed (media buffer preserved for AI):", storageErr.message);
    }

    if (!publicUrl) {
      try {
        const ext = (cleanMimeType.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '');
        const localDir = path.join(PUBLIC_DIR, 'uploads', 'whatsapp_media');
        if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
        const localFilename = `${Date.now()}-${mediaId}.${ext}`;
        fs.writeFileSync(path.join(localDir, localFilename), audioBuffer);
        publicUrl = `/uploads/whatsapp_media/${localFilename}`;
      } catch (diskErr) {}
    }
    
    return { 
      publicUrl: publicUrl || "", 
      mimeType: cleanMimeType, 
      base64: base64Audio 
    };
  } catch (error) {
    console.error("[WhatsApp] Failed to download media from Meta:", error.message);
    return null;
  }
}

/**
 * Process an incoming WhatsApp message.
 */
async function processIncomingWhatsApp(phoneNumber, customerName, msgObject, messageId) {
  let incomingMessage = "";
  let audioData = null;
  let imageData = null;
  
  if (msgObject.type === 'text') {
    incomingMessage = msgObject.text.body;
  } else if (msgObject.type === 'button') {
    incomingMessage = msgObject.button.text;
  } else if (msgObject.type === 'interactive') {
    if (msgObject.interactive.type === 'button_reply') {
        incomingMessage = msgObject.interactive.button_reply.title;
    } else if (msgObject.interactive.type === 'list_reply') {
        incomingMessage = msgObject.interactive.list_reply.title;
    } else {
        incomingMessage = "[Interactive Message]";
    }
  } else if (msgObject.type === 'audio') {
    console.log(`[WhatsApp] Downloading audio message...`);
    const media = await downloadWhatsAppMedia(msgObject.audio.id);
    if (media) {
      incomingMessage = `[Voice Message] ${media.publicUrl}`;
      audioData = media;
    } else {
      incomingMessage = "[Voice Message - Failed to download]";
    }
  } else if (msgObject.type === 'image') {
    console.log(`[WhatsApp] Downloading incoming image/screenshot...`);
    const media = await downloadWhatsAppMedia(msgObject.image.id);
    const caption = (msgObject.image.caption || '').trim();
    if (media) {
      incomingMessage = caption ? `[Image] ${media.publicUrl} | Caption: ${caption}` : `[Image] ${media.publicUrl}`;
      imageData = media;
    } else {
      incomingMessage = caption ? `[Image - Failed to download] ${caption}` : "[Image - Failed to download]";
    }
  }

  let referralData = null;
  if (msgObject.referral) {
    // Click-to-WhatsApp Ads attribution payload from Meta
    referralData = {
      source_type: msgObject.referral.source_type, // 'ad'
      source_id: msgObject.referral.source_id,     // Meta Ad ID
      source_url: msgObject.referral.source_url,   // Ad URL
      headline: msgObject.referral.headline,       // Ad Headline
      body: msgObject.referral.body,               // Ad Body
      media_type: msgObject.referral.media_type
    };
    console.log(`[WhatsApp CTWA] Incoming message initiated from Meta Ad:`, referralData);
  }

  let lead = null;
  let formattedHistory = [];

  // 1. Try finding or creating lead in Firestore (with fallback if database is offline)
  try {
    const leadsRef = db.collection('leads');
    const existingLeadSnap = await leadsRef.where('phone_number', '==', phoneNumber).limit(1).get();

    if (existingLeadSnap.empty) {
      const initialScore = referralData ? 55 : 15;
      const initialTier = getScoreTier(initialScore);
      const newLeadData = {
        phone_number: phoneNumber,
        customer_name: !isGenericLeadName(customerName) ? String(customerName).trim() : 'Unknown User',
        lead_score: initialScore,
        score_tier: initialTier,
        lead_status: initialTier,
        source: referralData ? 'META_CTWA_AD' : 'ORGANIC_WHATSAPP',
        ad_id: referralData ? referralData.source_id : null,
        ad_headline: referralData ? referralData.headline : null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      const newLeadRef = await leadsRef.add(newLeadData);
      lead = { id: newLeadRef.id, ...newLeadData };
      console.log(`[WhatsApp] Created new lead: ${lead.id} (score=${initialScore}, tier=${initialTier})`);
    } else {
      const leadDoc = existingLeadSnap.docs[0];
      lead = { id: leadDoc.id, ...leadDoc.data() };
      console.log(`[WhatsApp] Found existing lead: ${lead.id} (score=${resolveLegacyScore(lead)})`);

      if (referralData && !lead.ad_id) {
        await leadDoc.ref.update({
          ad_id: referralData.source_id,
          ad_headline: referralData.headline,
          source: 'META_CTWA_AD',
          updated_at: new Date().toISOString()
        });
      }
    }

    // Check permanent SPAM status or human handoff
    if (lead && (lead.is_spam || lead.lead_status === 'SPAM')) {
      console.log(`[WhatsApp] Lead ${phoneNumber} is marked as SPAM. AI auto-reply paused.`);
      await db.collection('conversations').add({
        lead_id: lead.id,
        sender: 'customer',
        message: incomingMessage,
        timestamp: new Date().toISOString()
      }).catch(() => {});
      return;
    }

    // 1-Minute Flood / Spam Detection (10+ messages in 60 seconds)
    const nowMs = Date.now();
    const recentTs = (incomingTimestampsByPhone.get(phoneNumber) || []).filter(t => nowMs - t < SPAM_WINDOW_MS);
    recentTs.push(nowMs);
    incomingTimestampsByPhone.set(phoneNumber, recentTs);

    if (recentTs.length >= SPAM_THRESHOLD) {
      console.warn(`[WhatsApp SPAM] ${phoneNumber} sent ${recentTs.length} messages in 1 minute. Marking as SPAM & pausing AI.`);
      if (lead) {
        await db.collection('leads').doc(lead.id).update({
          lead_status: 'SPAM',
          is_spam: true,
          human_needed: true,
          spam_detected_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }).catch(() => {});
        await db.collection('conversations').add({
          lead_id: lead.id,
          sender: 'system',
          message: 'AI_PAUSED',
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
      return;
    }

    // Check human handoff and pause logic
    if (lead && lead.human_needed && lead.assigned_agent) {
      console.log(`[WhatsApp] Human agent is explicitly assigned. AI skipping automatic response.`);
      await db.collection('conversations').add({
        lead_id: lead.id,
        sender: 'customer',
        message: incomingMessage,
        timestamp: new Date().toISOString()
      }).catch(() => {});
      return;
    }

    // Save incoming message, update lead unread count, and fetch history IN PARALLEL for fast response
    if (lead) {
      const incomingTimestamp = new Date().toISOString();
      const leadDocRef = db.collection('leads').doc(lead.id);
      const currentUnread = Number(lead.unread_count || 0);
      const baselineScore = resolveLegacyScore(lead);
      const baselineTier = getScoreTier(baselineScore);
      const leadUpdates = {
        unread_count: currentUnread + 1,
        last_message: incomingMessage.startsWith('[Voice Message]')
          ? '🎤 Voice Note'
          : (incomingMessage.startsWith('[Image]')
            ? '📷 Photo / Screenshot'
            : (incomingMessage.length > 50 ? incomingMessage.substring(0, 50) + '...' : incomingMessage)),
        last_message_sender: 'customer',
        last_message_at: incomingTimestamp,
        updated_at: incomingTimestamp
      };
      if (isGenericLeadName(lead.customer_name) && !isGenericLeadName(customerName)) {
        leadUpdates.customer_name = String(customerName).trim();
        lead.customer_name = leadUpdates.customer_name;
      }
      if (lead.lead_score === undefined || lead.lead_score === null || !Number.isFinite(Number(lead.lead_score))) {
        leadUpdates.lead_score = baselineScore;
        lead.lead_score = baselineScore;
      }
      if (!lead.score_tier || lead.lead_status === 'BROADCAST' || ['HOT', 'WARM', 'COLD', 'UNQUALIFIED'].includes(String(lead.lead_status || '').toUpperCase())) {
        leadUpdates.score_tier = baselineTier;
        leadUpdates.lead_status = baselineTier;
        lead.score_tier = baselineTier;
        lead.lead_status = baselineTier;
      }
      lead.unread_count = currentUnread + 1;

      const [, , historySnap] = await Promise.all([
        db.collection('conversations').add({
          lead_id: lead.id,
          sender: 'customer',
          message: incomingMessage,
          timestamp: incomingTimestamp
        }).catch(insertErr => {
          console.error('[WhatsApp] Failed to save customer message:', insertErr);
        }),
        leadDocRef.update(leadUpdates).catch(leadUpErr => {
          console.error('[WhatsApp] Failed to update lead unread status:', leadUpErr);
        }),
        db.collection('conversations').where('lead_id', '==', lead.id).get().catch(convErr => {
          console.warn('[WhatsApp] Failed to fetch conversation history:', convErr.message);
          return { empty: true, docs: [] };
        })
      ]);

      // Build chronological history (including current message if read raced ahead of write)
      let chronologicalHistory = [];
      if (historySnap && !historySnap.empty) {
        const allMsgs = historySnap.docs.map(doc => doc.data());
        allMsgs.sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
        chronologicalHistory = allMsgs.slice(-16);
      }
      const lastEntry = chronologicalHistory[chronologicalHistory.length - 1];
      if (!lastEntry || lastEntry.timestamp !== incomingTimestamp || lastEntry.sender !== 'customer') {
        chronologicalHistory.push({
          lead_id: lead.id,
          sender: 'customer',
          message: incomingMessage,
          timestamp: incomingTimestamp
        });
      }

      if (chronologicalHistory.length > 0) {
        
        // Anti-spam / deduplication: if the user sends the exact same message back-to-back within 5 minutes, ignore it.
        const userMessagesOnly = chronologicalHistory.filter(r => r.sender === 'customer');
        if (userMessagesOnly.length >= 2) {
          const currentMsgObj = userMessagesOnly[userMessagesOnly.length - 1];
          const prevMsgObj = userMessagesOnly[userMessagesOnly.length - 2];
          
          const currentMsg = currentMsgObj.message.trim().toLowerCase();
          const prevMsg = prevMsgObj.message.trim().toLowerCase();
          
          if (currentMsg === prevMsg) {
            const timeDiff = new Date(currentMsgObj.timestamp) - new Date(prevMsgObj.timestamp);
            const fiveMinutes = 5 * 60 * 1000;
            
            if (timeDiff < fiveMinutes) {
              console.log(`[WhatsApp] Ignoring consecutive duplicate message from user within 5 mins: "${currentMsg}"`);
              return; // Skip generating an AI response to prevent repeating the bot
            }
          }
        }

        // --- NEW: 10-Minute AI Pause Logic ---
        // Find the last admin interaction (admin message, 'AI_PAUSED', or 'AI_RESUMED')
        const humanInterventions = chronologicalHistory.filter(r => 
          r.sender === 'admin' || (r.sender === 'system' && (r.message === 'AI_PAUSED' || r.message === 'AI_RESUMED'))
        );
        let aiIsPaused = false;
        
        if (humanInterventions.length > 0) {
          const lastIntervention = humanInterventions[humanInterventions.length - 1];
          if (lastIntervention.message !== 'AI_RESUMED') {
            const timeSinceIntervention = new Date() - new Date(lastIntervention.timestamp);
            const tenMinutes = 10 * 60 * 1000;
            
            if (timeSinceIntervention < tenMinutes) {
              aiIsPaused = true;
              console.log(`[WhatsApp] AI is PAUSED. Human agent was active ${Math.round(timeSinceIntervention/1000)} seconds ago. Skipping response.`);
            }
          } else {
            console.log(`[WhatsApp] AI was manually RESUMED. Responding normally.`);
          }
        }
        
        if (aiIsPaused) {
           return; // Stop here, do not generate AI response
        }

        formattedHistory = chronologicalHistory.slice(0, -1).map(row => ({
          role: row.sender === 'customer' ? 'user' : 'model',
          text: row.message
        }));
      }
    }
  } catch (dbErr) {
    console.error('[WhatsApp] Firebase DB Error:', dbErr);
    console.warn('[WhatsApp] Proceeding with AI response using local knowledge base.');
  }

  // Send read receipt (blue ticks) in background so it never delays the AI reply
  if (messageId) {
    markMessageAsRead(messageId).catch(() => {});
  }

  // Check active AI training profile & resolve multi-campaign or organic discovery routing
  const globalActiveProfile = getActiveProfile();
  const { profiles: allProfiles } = listProfiles();
  const matchedCampaign = await matchCampaignForIncoming({ incomingMessage, referralData, lead });

  let targetProfile = null;
  let isOrganicDiscoveryMode = false;

  const hasManualOverride = Boolean(lead && lead.ai_profile_manual === true && lead.ai_profile_id);
  if (hasManualOverride) {
    targetProfile = getProfile(lead.ai_profile_id) || null;
  }

  if (!targetProfile && matchedCampaign && matchedCampaign.aiProfileId) {
    targetProfile = getProfile(matchedCampaign.aiProfileId);
  }

  if (!targetProfile) {
    const hasReferralOrCampaign = Boolean(referralData || matchedCampaign);
    const hasManualOrLockedProfile = Boolean(lead && lead.ai_profile_id && lead.ai_profile_auto_discover !== true);

    if (!hasReferralOrCampaign && !hasManualOrLockedProfile && Array.isArray(allProfiles) && allProfiles.length >= 2) {
      // Organic / direct customer without ad attribution: chat casually first & auto-pick the best training profile
      isOrganicDiscoveryMode = true;
    } else if (hasManualOrLockedProfile) {
      targetProfile = getProfile(lead.ai_profile_id) || globalActiveProfile;
    } else {
      targetProfile = globalActiveProfile;
    }
  }

  // Respect "Pause All AI" (when no campaign explicitly overrides the AI profile)
  if (!globalActiveProfile && !(matchedCampaign && matchedCampaign.aiProfileId && targetProfile)) {
    console.log(`[WhatsApp] All AI training profiles are currently PAUSED. Skipping AI auto-reply for ${phoneNumber}.`);
    return;
  }

  if (!isOrganicDiscoveryMode && !targetProfile) {
    console.log(`[WhatsApp] No active AI profile resolved. Skipping AI auto-reply for ${phoneNumber}.`);
    return;
  }

  if (matchedCampaign && lead) {
    lead.matched_campaign_id = matchedCampaign.meta_campaign_id || matchedCampaign.id || lead.matched_campaign_id || null;
    lead.matched_campaign_name = matchedCampaign.name || matchedCampaign.headline || lead.matched_campaign_name || null;
    if (matchedCampaign.welcomeMessage) lead.matched_welcome_message = matchedCampaign.welcomeMessage;
    if (matchedCampaign.prefilledMessage) lead.matched_prefilled_message = matchedCampaign.prefilledMessage;
  }
  if (targetProfile && lead) {
    lead.ai_profile_id = targetProfile.id;
    lead.ai_profile_name = targetProfile.name;
    lead.ai_profile_auto_discover = false;
  }

  // Instant personalized greeting for simple greetings (hi, hello, hey, hlo, good morning, etc.)
  const cleanGreetingMsg = incomingMessage.trim().toLowerCase().replace(/[!.,?]+$/g, '').trim();
  const timeGreetingMatch = cleanGreetingMsg.match(/^(good morning|good afternoon|good evening|good night|gm)$/i);
  const simpleGreetingMatch = /^(hi+|hello+|hey+|hlo+|hai+|helo+|hellow+)$/i.test(cleanGreetingMsg);

  if (timeGreetingMatch || simpleGreetingMatch) {
    const strippedName = (customerName || '')
      .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{2300}-\u{23FF}]/gu, '')
      .trim();

    const isActualName = strippedName &&
      !/^(unknown|customer|user|whatsapp customer)$/i.test(strippedName) &&
      !/^\+?\d{6,15}$/.test(strippedName);

    const displayName = isActualName ? strippedName : 'there';
    const brandName = (targetProfile && (targetProfile.businessName || targetProfile.name)) || envManager.getEnv('COMPANY_NAME') || 'our team';

    let greetingPrefix = 'Hi';
    if (timeGreetingMatch) {
      const raw = timeGreetingMatch[1].toLowerCase();
      if (raw === 'gm' || raw === 'good morning') greetingPrefix = 'Good morning';
      else if (raw === 'good afternoon') greetingPrefix = 'Good afternoon';
      else if (raw === 'good evening') greetingPrefix = 'Good evening';
      else if (raw === 'good night') greetingPrefix = 'Good night';
    }

    // 15-minute greeting cooldown check
    const nowMs = Date.now();
    const prevGreeting = recentGreetingStateByPhone.get(phoneNumber);
    const withinCooldown = prevGreeting && (nowMs - prevGreeting.lastGreetingAt < GREETING_COOLDOWN_MS);

    let instantReply = '';
    if (withinCooldown) {
      if (timeGreetingMatch && !prevGreeting.sentTimeGreeting) {
        instantReply = `${greetingPrefix} ${displayName}!`;
        prevGreeting.sentTimeGreeting = true;
      } else {
        console.log(`[WhatsApp] Ignoring extra greeting from ${phoneNumber} (15-min cooldown active).`);
        return;
      }
    } else {
      if (isOrganicDiscoveryMode) {
        // Organic casual greeting: ask what they are looking for without locking to a single campaign/profile
        instantReply = `${greetingPrefix} ${displayName}! How can I help you today?`;
      } else if (matchedCampaign && matchedCampaign.welcomeMessage) {
        const cleanWel = String(matchedCampaign.welcomeMessage).trim();
        instantReply = /^(hi|hello|hey|welcome)/i.test(cleanWel)
          ? cleanWel
          : `${greetingPrefix} ${displayName}! ${cleanWel}`;
      } else {
        instantReply = `${greetingPrefix} ${displayName}! Welcome to ${brandName}.`;
      }
      recentGreetingStateByPhone.set(phoneNumber, {
        lastGreetingAt: nowMs,
        sentTimeGreeting: Boolean(timeGreetingMatch)
      });
    }

    const wamid = await sendWhatsAppMessage(phoneNumber, instantReply);

    if (lead) {
      await db.collection('conversations').add({
        lead_id: lead.id,
        sender: 'ai',
        message: instantReply,
        wamid: wamid || null,
        timestamp: new Date().toISOString()
      }).catch(() => {});

      const greetLeadUpdates = {};
      if (targetProfile) {
        greetLeadUpdates.ai_profile_id = targetProfile.id;
        greetLeadUpdates.ai_profile_name = targetProfile.name;
        greetLeadUpdates.ai_profile_auto_discover = false;
      }
      if (matchedCampaign) {
        greetLeadUpdates.matched_campaign_id = matchedCampaign.meta_campaign_id || matchedCampaign.id || null;
        greetLeadUpdates.matched_campaign_name = matchedCampaign.name || matchedCampaign.headline || null;
        if (matchedCampaign.welcomeMessage) greetLeadUpdates.matched_welcome_message = matchedCampaign.welcomeMessage;
        if (matchedCampaign.prefilledMessage) greetLeadUpdates.matched_prefilled_message = matchedCampaign.prefilledMessage;
      }
      if (Object.keys(greetLeadUpdates).length > 0) {
        greetLeadUpdates.updated_at = new Date().toISOString();
        await db.collection('leads').doc(lead.id).update(greetLeadUpdates).catch(() => {});
      }
    }
    return;
  }

  let responseText = '';
  let leadData = {};

  if (isOrganicDiscoveryMode && !targetProfile) {
    console.log(`[WhatsApp Discovery] Evaluating organic message against ${allProfiles.length} saved AI profiles...`);
    const discovery = await classifyAndCasualDiscoveryReply(incomingMessage, allProfiles, formattedHistory, audioData, lead, imageData);
    if (discovery.selected_profile_id) {
      const resolvedDiscovered = getProfile(discovery.selected_profile_id);
      if (resolvedDiscovered) {
        targetProfile = resolvedDiscovered;
        isOrganicDiscoveryMode = false;
        if (lead) {
          lead.ai_profile_id = targetProfile.id;
          lead.ai_profile_name = targetProfile.name;
          lead.ai_profile_auto_discover = false;
        }
        console.log(`[WhatsApp Discovery] Matched organic lead to profile "${targetProfile.name}" (${targetProfile.id})!`);
      }
    }

    if (!targetProfile) {
      // Customer is still chatting casually / exploring -> keep casual discovery conversation open
      responseText = discovery.casual_response_text || '';
      leadData = { lead_score: 20, score_tier: 'LOW', urgency: 'LOW', human_needed: false };
    }
  }

  if (targetProfile) {
    // 2. RAG Search (only use autorickshaw knowledge.md if autorickshaw profile is selected)
    let context = '';
    if (targetProfile.id === 'autorickshaw_ads') {
      console.log(`[WhatsApp] Searching company knowledge base...`);
      context = await searchOqulixKnowledge(incomingMessage);
    }

    // 3. Gemini AI Response & Lead Qualification using campaign-matched or discovered profile
    console.log(`[WhatsApp] Generating AI response using profile "${targetProfile.name}" (${targetProfile.id})${matchedCampaign ? ` [Campaign: ${matchedCampaign.name || matchedCampaign.id}]` : ''}...`);
    const aiResult = await generateWhatsAppResponse(incomingMessage, context, formattedHistory, audioData, lead, targetProfile, imageData);
    responseText = aiResult.response_text;
    leadData = aiResult.lead_data || {};
  }

  console.log(`[WhatsApp] AI Response: "${responseText}"`);
  console.log(`[WhatsApp] Extracted Lead Data:`, leadData);

  // 3b. Duplicate UTR / Transaction Reuse Guard (prevents reusing the same GPay/UPI screenshot twice)
  if (imageData && leadData.payment_verified === true && leadData.payment_utr) {
    const cleanUtrKey = String(leadData.payment_utr).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    if (cleanUtrKey.length >= 6) {
      try {
        const utrRef = db.collection('used_payment_utrs').doc(cleanUtrKey);
        const existingUtrDoc = await utrRef.get();
        if (existingUtrDoc.exists) {
          console.warn(`[WhatsApp Payment] Duplicate UTR detected (${leadData.payment_utr}) from ${phoneNumber}! Rejecting reuse.`);
          leadData.payment_verified = false;
          leadData.human_needed = true;
          const expectedAmtLabel = targetProfile?.paymentAmount ? `₹${String(targetProfile.paymentAmount).replace(/^₹\s*/, '')}` : 'the package amount';
          const expectedUpiLabel = targetProfile?.paymentUpiId || 'our official UPI ID';
          const expectedPayeeLabel = targetProfile?.paymentPayeeName ? ` (${targetProfile.paymentPayeeName})` : '';
          responseText = `This transaction reference (${leadData.payment_utr}) has already been used earlier. Please make a fresh payment of ${expectedAmtLabel} to ${expectedUpiLabel}${expectedPayeeLabel} and share today's completed payment screenshot.`;
          sendSystemAlert({
            category: 'SALES',
            subType: 'PAYMENT',
            title: '⚠️ Duplicate Payment UTR Blocked!',
            message: `${lead?.customer_name || phoneNumber} sent an already-used UPI Reference (${leadData.payment_utr}).`,
            details: `Phone: ${phoneNumber}\nDate shown: ${leadData.payment_date_text || 'Unknown'}\nAmount shown: ${leadData.payment_amount || 'Unknown'}`
          }).catch(() => {});
        } else {
          await utrRef.set({
            utr: String(leadData.payment_utr).trim(),
            lead_id: lead?.id || null,
            phone_number: phoneNumber,
            amount: leadData.payment_amount || null,
            date_text: leadData.payment_date_text || null,
            verified_at: new Date().toISOString()
          });
        }
      } catch (utrErr) {
        console.warn('[WhatsApp Payment] UTR duplicate check skipped:', utrErr.message);
      }
    }
  }

  // 4. Send response back to customer on WhatsApp
  let wamid = null;
  if (responseText && responseText.trim().length > 0) {
    wamid = await sendWhatsAppMessage(phoneNumber, responseText);
  } else {
    console.log(`[WhatsApp] AI Response was empty. Skipping sending to WhatsApp.`);
  }

  // 4b. Automatically send Payment QR Code when customer is ready to pay, asks for QR/UPI, or AI promises to share QR
  const qrAllowed = Boolean(targetProfile && targetProfile.paymentQrImage && (targetProfile.paymentEnabled !== false));
  const aiPromisedQr = (
    /\b(qr\s*code|payment\s*qr|upi\s*qr)\b/i.test(responseText || '') &&
    /\b(share|send|sending|sharing|ayakk\w*|tharam|here\s+is|below)\b/i.test(responseText || '') &&
    !/\b(already|earlier|invalid|expired|old\s+date|remaining|balance|rejected|not\s+verified)\b/i.test(responseText || '')
  ) || /(qr|ക്യുആർ)\s*(കോഡ്)?\s*(അയ|ഷെയർ)/i.test(responseText || '');
  const customerAgreedOrAskedQr = /\b(qr|upi|scan|scanner|code|resend|send\s*again|payment|pay|ok\w*|yes|yep|yeah|sure|sheri|ready|start|cheyy\w*)\b/i.test(incomingMessage || '')
    || /(ക്യുആർ|പേയ്‌മെന്റ്|പേയ്മെന്റ്|ഓക്കേ|ശരി|അയക്ക)/.test(incomingMessage || '');
  const qrSentRecently = Boolean(
    lead && lead.qr_sent_at && (Date.now() - new Date(lead.qr_sent_at).getTime()) < 2 * 60 * 1000
  );
  const wantsQr = Boolean(qrAllowed) && !imageData && !qrSentRecently && (
    Boolean(leadData.send_payment_qr) ||
    (aiPromisedQr && customerAgreedOrAskedQr)
  );

  if (wantsQr) {
    (async () => {
      try {
        const rawBase = envManager.getEnv('RENDER_EXTERNAL_URL') || envManager.getEnv('BASE_URL') || detectedBaseUrl || '';
        const isLocalBase = !rawBase || /localhost|127\.0\.0\.1/i.test(rawBase);
        const baseUrl = isLocalBase ? 'https://meta-automation-9mr8.onrender.com' : rawBase.replace(/\/+$/, '');
        const qrImg = String(targetProfile.paymentQrImage).trim();
        const qrSendUrl = qrImg.startsWith('http') ? qrImg : `${baseUrl}${qrImg}`;
        const qrCaption = 'Scan & pay using any UPI app (GPay / PhonePe / Paytm) and share your payment screenshot here once completed.';
        const qrWamid = await sendWhatsAppMedia(phoneNumber, 'image', qrSendUrl, qrCaption);
        if (qrWamid && lead) {
          const qrNow = new Date().toISOString();
          await db.collection('conversations').add({
            lead_id: lead.id,
            sender: 'ai',
            message: `[Image] ${qrImg}`,
            wamid: qrWamid,
            timestamp: qrNow
          }).catch(() => {});
          await db.collection('leads').doc(lead.id).update({
            qr_sent: true,
            qr_sent_at: qrNow,
            last_message: '💳 Payment QR Code',
            last_message_sender: 'ai',
            last_message_at: qrNow,
            updated_at: qrNow
          }).catch(() => {});
          lead.qr_sent = true;
          lead.qr_sent_at = qrNow;
        }
      } catch (qrErr) {
        console.warn('[WhatsApp] Error auto-sending Payment QR:', qrErr.message);
      }
    })();
  }

  // 4c. Automatically send sample photos ONLY when selected profile enables sample photos & customer asks/shows 75+ intent (never right after customer sends a payment/image screenshot!)
  const effectiveScore = leadData.lead_score !== undefined
    ? normalizeLeadScore(leadData.lead_score, resolveLegacyScore(lead))
    : resolveLegacyScore(lead);
  const alreadySent = photosSentNumbers.has(phoneNumber) || (lead && lead.samples_sent);
  const explicitPhotoRequest = /\b(photo|photos|pic|pics|picture|pictures|image|images|sample|samples|demo|display|lightboard|poster|brochure|rate\s*card|models?|look\s*like|kanikk\w*)\b/i.test(incomingMessage) || /(ഫോട്ടോ|ചിത്രം|സാമ്പിൾ|കാണിക്ക|മോഡൽ|പോസ്റ്റർ)/.test(incomingMessage);
  const wantsPhotos = Boolean(targetProfile && targetProfile.sendSamplePhotos) && !imageData && !leadData.send_payment_qr && !leadData.payment_verified && (
    explicitPhotoRequest ||
    leadData.send_sample_photos ||
    (effectiveScore >= 75 && !alreadySent)
  );

  if (wantsPhotos) {
    // Send sample photo(s) via direct Meta media upload (or link fallback) AND log them into chat conversations
    (async () => {
      try {
        const rawBase = envManager.getEnv('RENDER_EXTERNAL_URL') || envManager.getEnv('BASE_URL') || detectedBaseUrl || '';
        const isLocalBase = !rawBase || /localhost|127\.0\.0\.1/i.test(rawBase);
        const baseUrl = isLocalBase ? 'https://meta-automation-9mr8.onrender.com' : rawBase.replace(/\/+$/, '');
        let sampleEntries = [];
        if (Array.isArray(targetProfile.sampleImages) && targetProfile.sampleImages.length > 0) {
          sampleEntries = targetProfile.sampleImages
            .filter(Boolean)
            .map(img => ({
              displayUrl: img,
              sendUrl: img.startsWith('http') ? img : `${baseUrl}${img}`
            }));
        } else if (targetProfile.id === 'autorickshaw_ads') {
          sampleEntries = [{
            displayUrl: '/images/autoads_screen_live.jpg',
            sendUrl: `${baseUrl}/images/autoads_screen_live.jpg`
          }];
        }

        if (sampleEntries.length > 0) {
          console.log(`[WhatsApp] Automatically sending ${sampleEntries.length} sample photo(s) to ${phoneNumber}...`);
          let sentAny = false;
          for (const entry of sampleEntries) {
            const imgWamid = await sendWhatsAppMedia(phoneNumber, 'image', entry.sendUrl);
            if (imgWamid) {
              sentAny = true;
              const imgNow = new Date().toISOString();
              if (lead) {
                await db.collection('conversations').add({
                  lead_id: lead.id,
                  sender: 'ai',
                  message: `[Image] ${entry.displayUrl}`,
                  wamid: imgWamid,
                  timestamp: imgNow
                }).catch(() => {});
                await db.collection('leads').doc(lead.id).update({
                  samples_sent: true,
                  last_message: '📷 Sample Photo',
                  last_message_sender: 'ai',
                  last_message_at: imgNow,
                  updated_at: imgNow
                }).catch(() => {});
              }
            }
            await new Promise(res => setTimeout(res, 600));
          }
          if (sentAny) {
            photosSentNumbers.add(phoneNumber);
            if (lead) lead.samples_sent = true;
          }
        }
      } catch (mediaErr) {
        console.warn('[WhatsApp] Error auto-sending sample images:', mediaErr.message);
      }
    })();
  }

  // 5. Save AI response and update lead in DB (if DB available)
  if (lead && responseText && responseText.trim().length > 0) {
    try {
      await db.collection('conversations').add({
        lead_id: lead.id,
        sender: 'ai',
        message: responseText,
        wamid: wamid || null,
        timestamp: new Date().toISOString()
      });

      const updates = {};
      if (targetProfile) {
        updates.ai_profile_id = targetProfile.id;
        updates.ai_profile_name = targetProfile.name;
        updates.ai_profile_auto_discover = false;
      }
      if (matchedCampaign) {
        updates.matched_campaign_id = matchedCampaign.meta_campaign_id || matchedCampaign.id || null;
        updates.matched_campaign_name = matchedCampaign.name || matchedCampaign.headline || null;
        if (matchedCampaign.welcomeMessage) updates.matched_welcome_message = matchedCampaign.welcomeMessage;
        if (matchedCampaign.prefilledMessage) updates.matched_prefilled_message = matchedCampaign.prefilledMessage;
        updates.source = 'META_CTWA_AD';
      }
      if (referralData?.source_id && referralData.source_id !== lead.ad_id) {
        updates.ad_id = referralData.source_id;
        updates.ad_headline = referralData.headline || lead.ad_headline || null;
        updates.source = 'META_CTWA_AD';
      }
      if (leadData.customer_name && !isGenericLeadName(leadData.customer_name) && isGenericLeadName(lead.customer_name)) {
        updates.customer_name = String(leadData.customer_name).trim();
      }
      if (leadData.company_name || leadData.business_type) {
        updates.business_type = leadData.company_name || leadData.business_type;
      }
      if (leadData.contact_phone) updates.contact_phone = String(leadData.contact_phone).trim();
      if (leadData.email) updates.email = String(leadData.email).trim();
      if (leadData.service_required) updates.service_required = leadData.service_required;
      if (leadData.requirements) updates.requirements = leadData.requirements;
      if (leadData.budget) updates.budget = leadData.budget;
      if (leadData.timeline) updates.timeline = leadData.timeline;
      if (leadData.urgency) updates.urgency = leadData.urgency;
      if (leadData.payment_verified === true) {
        updates.payment_verified = true;
        updates.payment_verified_at = new Date().toISOString();
        if (leadData.payment_utr) updates.payment_utr = String(leadData.payment_utr).trim();
        updates.crm_stage = 'CONVERTED';
        updates.human_needed = true;
        const expectedAmtLabel = targetProfile?.paymentAmount ? `₹${String(targetProfile.paymentAmount).replace(/^₹\s*/, '')}` : 'the required amount';
        sendSystemAlert({
          category: 'SALES',
          subType: 'PAYMENT',
          title: '💰 UPI Payment Screenshot Verified — Please Confirm Bank Credit!',
          message: `${updates.customer_name || lead.customer_name || phoneNumber} sent a visually verified payment screenshot (${leadData.payment_amount || expectedAmtLabel}${leadData.payment_utr ? `, UTR: ${leadData.payment_utr}` : ''}). Confirm in your GPay/bank app before activating.`,
          details: `Phone: ${phoneNumber}\nDate shown: ${leadData.payment_date_text || 'Today'}\nCompany: ${updates.business_type || lead.business_type || 'Pending'}\nProfile: ${targetProfile?.name || 'N/A'}`
        }).catch(() => {});
      }

      const computedScore = leadData.lead_score !== undefined
        ? normalizeLeadScore(leadData.lead_score, resolveLegacyScore(lead))
        : resolveLegacyScore(lead);
      const computedTier = getScoreTier(computedScore);
      updates.lead_score = computedScore;
      updates.score_tier = computedTier;
      updates.lead_status = computedTier;
      
      let newlyHigh = false;
      if (leadData.human_needed || computedScore >= 75) {
        updates.human_needed = true;
        if (!lead.sales_team_notified) {
          updates.sales_team_notified = true;
          newlyHigh = true;
        }
      }

      if (Object.keys(updates).length > 0) {
        const replyNow = new Date().toISOString();
        updates.last_message_at = replyNow;
        updates.updated_at = replyNow;
        await db.collection('leads').doc(lead.id).update(updates);
      }

      if (newlyHigh) {
        notifySalesTeam({ ...lead, ...updates }, incomingMessage);
      }
    } catch (err) {
      console.warn('[WhatsApp] Could not log interaction to Firebase:', err.message);
    }
  }
}

/**
 * Notifies the sales team about a High Score (75+) lead.
 */
function notifySalesTeam(leadData, lastMessage) {
  console.log(`\n=========================================`);
  console.log(`⭐ HIGH SCORE LEAD (${leadData.lead_score || 0}/100) ⭐`);
  console.log(`=========================================`);
  console.log(`Name: ${leadData.customer_name || 'Unknown'}`);
  console.log(`Phone: ${leadData.phone_number}`);
  console.log(`Business: ${leadData.business_type || 'Unknown'}`);
  console.log(`Service: ${leadData.service_required || 'Unknown'}`);
  console.log(`Timeline: ${leadData.timeline || 'Unknown'}`);
  console.log(`Urgency: ${leadData.urgency || 'UNKNOWN'}`);
  console.log(`Lead Score: ${leadData.lead_score || 0}/100`);
  console.log(`\nCustomer message:`);
  console.log(`"${lastMessage}"`);
  console.log(`\n⚡ Recommended action: Contact immediately.`);
  console.log(`=========================================\n`);

  // Skip duplicate LEAD alert if payment-verified alert was just dispatched on the same message
  if (leadData.payment_verified === true) return;

  const custName = leadData.customer_name || leadData.phone_number || 'Customer';
  const detailsLines = [
    `Phone: ${leadData.phone_number || 'Unknown'}`,
    `Score: ${leadData.lead_score || 0}/100 (${leadData.score_tier || 'HIGH'})`
  ];
  if (leadData.business_type) detailsLines.push(`Business: ${leadData.business_type}`);
  if (leadData.service_required) detailsLines.push(`Interested in: ${leadData.service_required}`);
  if (lastMessage) detailsLines.push(`Message: "${String(lastMessage).slice(0, 220)}"`);

  sendSystemAlert({
    category: 'SALES',
    subType: 'LEAD',
    title: '📞 Customer Needs Immediate Contact!',
    message: `${custName} needs follow-up from your sales team right away.`,
    details: detailsLines.join('\n'),
    dedupeKeyOverride: `SALES:LEAD:${leadData.id || leadData.phone_number}`
  }).catch(() => {});
}

module.exports = {
  processIncomingWhatsApp,
  sendWhatsAppMessage,
  sendWhatsAppMedia,
  recallWhatsAppMessage,
  getWhatsAppConfig,
  setDetectedBaseUrl,
  invalidateCampaignMatchCache
};
