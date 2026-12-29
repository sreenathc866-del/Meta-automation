/**
 * Meta Ads, Lead Gen, and Click-to-WhatsApp Router
 */
const express = require('express');
const router = express.Router();
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() });
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { db, bucket } = require('../services/firebase');
const metaAdsService = require('../services/meta-ads');
const whatsappHandler = require('../services/whatsapp-handler');
const { getWhatsAppConfig } = whatsappHandler;
const envManager = require('../config/env-manager');
const { sendSystemAlert } = require('../services/alert-notifier');
const { generateAdCreatives } = require('../ai/ad-gemini');

function notifyCampaignCacheChanged() {
  if (typeof whatsappHandler.invalidateCampaignMatchCache === 'function') {
    whatsappHandler.invalidateCampaignMatchCache();
  }
}

// Helper to verify admin token/session if configured (extensible for Firebase auth headers)
function checkAuth(req, res, next) {
  envManager.syncEnvIfChanged();
  // If REQUIRE_ADMIN_AUTH is true, verify Authorization bearer token
  const authHeader = req.headers.authorization;
  if (envManager.getEnv('REQUIRE_ADMIN_AUTH') === 'true' && !authHeader) {
    return res.status(401).json({ error: 'Unauthorized. Admin authorization header required.' });
  }
  next();
}

router.use(checkAuth);

/**
 * 1. Connected Accounts Discovery
 */
router.get('/accounts', async (req, res) => {
  const whatsappConnected = getWhatsAppConfig().configured;
  const metaAdsConfigured = metaAdsService.isMetaAdsConfigured();

  if (!metaAdsConfigured) {
    return res.json({
      success: true,
      metaAdsConnected: false,
      whatsappConnected,
      adAccounts: [],
      pages: [],
      metaError: 'META_ADS_ACCESS_TOKEN is not configured in .env'
    });
  }

  try {
    const adAccounts = await metaAdsService.getAdAccounts();
    const pages = await metaAdsService.getPagesAndInstagramAccounts();
    res.json({
      success: true,
      metaAdsConnected: adAccounts.length > 0 || pages.length > 0,
      adAccounts,
      pages,
      whatsappConnected
    });
  } catch (err) {
    const metaError = err.response?.data?.error?.message || err.message;
    console.error('Meta Accounts fetch error:', err.response?.data || err.message);
    res.json({
      success: true,
      metaAdsConnected: false,
      adAccounts: [],
      pages: [],
      whatsappConnected,
      metaError
    });
  }
});

const geoIpCache = new Map();
const GEO_IP_CACHE_TTL_MS = 60 * 60 * 1000;

function extractClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = forwarded || String(req.ip || '').trim();
  return raw.replace(/^::ffff:/, '');
}

function isPrivateOrLocalIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(ip)) return true;
  return false;
}

async function detectIpGeo(ip, cfCountry) {
  const cacheKey = ip || 'self';
  const cached = geoIpCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < GEO_IP_CACHE_TTL_MS) {
    return cached.data;
  }

  let data = {
    country_code: (cfCountry && /^[A-Z]{2}$/i.test(cfCountry)) ? cfCountry.toUpperCase() : '',
    country_name: '',
    region: '',
    city: '',
    lat: null,
    lon: null
  };

  try {
    const endpoint = (!isPrivateOrLocalIp(ip))
      ? `https://ipwho.is/${encodeURIComponent(ip)}`
      : `https://ipwho.is/`;
    const resp = await axios.get(endpoint, { timeout: 2500 });
    const d = resp.data || {};
    if (d.success !== false && d.country_code) {
      data = {
        country_code: String(d.country_code).toUpperCase(),
        country_name: d.country || '',
        region: d.region || '',
        city: d.city || '',
        lat: Number.isFinite(Number(d.latitude)) ? Number(d.latitude) : null,
        lon: Number.isFinite(Number(d.longitude)) ? Number(d.longitude) : null
      };
    }
  } catch (err) {
    // Silent fallback to header / timezone hint
  }

  geoIpCache.set(cacheKey, { data, ts: Date.now() });
  return data;
}

/**
 * 1b. Detect current user's country/region/city for local ad targeting suggestions
 */
router.get('/my-location', async (req, res) => {
  try {
    const ip = extractClientIp(req);
    const cfCountry = String(req.headers['cf-ipcountry'] || '').trim();
    const geo = await detectIpGeo(isPrivateOrLocalIp(ip) ? '' : ip, cfCountry);
    res.json({ success: true, ...geo });
  } catch (err) {
    res.json({ success: false, country_code: '', region: '', city: '' });
  }
});

/**
 * 2. Search Targeting (Interests and Locations)
 */
router.get('/targeting/search', async (req, res) => {
  try {
    const { type = 'adinterest', q, country_code, region, adAccountId } = req.query;
    if (!q) return res.json({ data: [] });

    let resolvedCountry = String(country_code || '').trim().toUpperCase();
    let resolvedRegion = String(region || '').trim();

    if (type === 'adgeolocation' && resolvedCountry !== 'ALL' && !/^[A-Z]{2}$/.test(resolvedCountry)) {
      const ip = extractClientIp(req);
      const cfCountry = String(req.headers['cf-ipcountry'] || '').trim();
      const geo = await detectIpGeo(isPrivateOrLocalIp(ip) ? '' : ip, cfCountry);
      resolvedCountry = geo.country_code || '';
      if (!resolvedRegion) resolvedRegion = geo.region || '';
    }

    const results = await metaAdsService.searchTargeting(type, q, {
      countryCode: resolvedCountry === 'ALL' ? '' : resolvedCountry,
      regionName: resolvedRegion,
      adAccountId: String(adAccountId || '').trim()
    });
    res.json({ data: results, detectedCountry: resolvedCountry, detectedRegion: resolvedRegion });
  } catch (err) {
    res.status(500).json({ error: err.response?.data?.error?.message || err.message });
  }
});

/**
 * 2b. Browse Meta Detailed Targeting Tree
 */
router.get('/targeting/browse', async (req, res) => {
  try {
    const results = await metaAdsService.browseTargeting(req.query.adAccountId || '');
    res.json({ data: results });
  } catch (err) {
    res.status(500).json({ error: err.response?.data?.error?.message || err.message });
  }
});

/**
 * 3. AI Generation of Ad Copy, Headlines, and Angles
 */
router.post('/generate-creative', async (req, res) => {
  try {
    const { productName, description, targetAudience, objective, platform, callToAction } = req.body;
    if (!productName || !description) {
      return res.status(400).json({ error: 'Product name and description are required.' });
    }

    const aiResult = await generateAdCreatives({
      productName,
      description,
      targetAudience,
      objective,
      platform,
      callToAction
    });

    res.json({ success: true, ...aiResult });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 4. Upload Ad Creative Image
 */
router.post('/upload-image', upload.single('image'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No image file provided' });
    const { adAccountId } = req.body;

    // 1. Save locally to public/uploads/ad_creatives for guaranteed instant preview
    const uploadsDir = path.join(process.cwd(), 'public', 'uploads', 'ad_creatives');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const localFilename = `ad-${Date.now()}-${sanitizedName}`;
    const localFilePath = path.join(uploadsDir, localFilename);
    fs.writeFileSync(localFilePath, file.buffer);

    let publicUrl = `/uploads/ad_creatives/${localFilename}`;

    // 2. Also try saving to Firebase Storage if bucket is configured
    try {
      const fbFilename = `ad_creatives/${localFilename}`;
      const fileUpload = bucket.file(fbFilename);
      await fileUpload.save(file.buffer, {
        contentType: file.mimetype,
        public: true
      });
      await fileUpload.makePublic();
      publicUrl = `https://storage.googleapis.com/${bucket.name}/${fbFilename}`;
    } catch (e) {
      // Keep local publicUrl as reliable fallback
    }

    // 3. Upload to Meta Ad Account if adAccountId is passed or configured
    let metaImageHash = null;
    const targetAdAccount = adAccountId || metaAdsService.getConfiguredAdAccountId();
    if (targetAdAccount && metaAdsService.isMetaAdsConfigured()) {
      try {
        const metaRes = await metaAdsService.uploadAdImage(targetAdAccount, file.buffer.toString('base64'), file.originalname);
        metaImageHash = metaRes.hash;
      } catch (metaErr) {
        console.warn('Could not sync image directly to Meta yet:', metaErr.message);
      }
    }

    res.json({
      success: true,
      publicUrl,
      imageHash: metaImageHash
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 4b. Upload Ad Creative Video (.mp4 / .mov)
 */
router.post('/upload-video', upload.single('video'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No video file provided' });
    const { adAccountId } = req.body;

    // 1. Save locally to public/uploads/ad_creatives for instant preview
    const uploadsDir = path.join(process.cwd(), 'public', 'uploads', 'ad_creatives');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const localFilename = `ad-video-${Date.now()}-${sanitizedName}`;
    const localFilePath = path.join(uploadsDir, localFilename);
    fs.writeFileSync(localFilePath, file.buffer);

    let publicUrl = `/uploads/ad_creatives/${localFilename}`;

    // 2. Try saving to Firebase Storage if bucket is configured
    try {
      const fbFilename = `ad_creatives/${localFilename}`;
      const fileUpload = bucket.file(fbFilename);
      await fileUpload.save(file.buffer, {
        contentType: file.mimetype || 'video/mp4',
        public: true
      });
      await fileUpload.makePublic();
      publicUrl = `https://storage.googleapis.com/${bucket.name}/${fbFilename}`;
    } catch (e) {
      // Keep local publicUrl as fallback
    }

    // 3. Upload video to Meta Ad Account (/advideos)
    let metaVideoId = null;
    const targetAdAccount = adAccountId || metaAdsService.getConfiguredAdAccountId();
    if (targetAdAccount && metaAdsService.isMetaAdsConfigured()) {
      try {
        const metaRes = await metaAdsService.uploadAdVideo(targetAdAccount, file.buffer, file.originalname, file.mimetype);
        metaVideoId = metaRes?.id || null;
      } catch (metaErr) {
        console.warn('[Meta Ads] Video upload to Meta warning:', metaErr.response?.data?.error?.message || metaErr.message);
      }
    }

    res.json({
      success: true,
      publicUrl,
      videoId: metaVideoId
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 5. Campaign Drafts (List, Create, Update)
 */
router.get('/campaigns', async (req, res) => {
  try {
    let storedCampaigns = [];
    try {
      const snapshot = await db.collection('ad_campaigns').get();
      storedCampaigns = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      storedCampaigns.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    } catch (dbErr) {
      console.warn('[Ads] Note: Could not fetch campaigns from DB:', dbErr.message);
    }

    // Fetch campaigns live from Meta Graph API (only if Meta Ads credentials exist in .env)
    let liveCampaigns = [];
    let metaLiveFetchSucceeded = false;
    if (metaAdsService.isMetaAdsConfigured() && metaAdsService.getConfiguredAdAccountId()) {
      try {
        const metaCamps = await metaAdsService.getLiveCampaigns();
        metaLiveFetchSucceeded = true;
        liveCampaigns = metaCamps.map(mc => {
          // Look for budget on campaign or its first adset
          let b = 0;
          if (mc.daily_budget) {
            b = parseInt(mc.daily_budget, 10) / 100;
          } else if (mc.adsets?.data?.length > 0 && mc.adsets.data[0].daily_budget) {
            b = parseInt(mc.adsets.data[0].daily_budget, 10) / 100;
          }

          const adsArr = mc.ads?.data || [];
          const firstAd = adsArr[0];
          const creativeInfo = metaAdsService.extractCreativeDetails(firstAd?.creative);

          return {
            id: mc.id,
            meta_campaign_id: mc.id,
            meta_ad_id: firstAd?.id || null,
            meta_ad_ids: adsArr.map(a => a.id).filter(Boolean),
            name: mc.name,
            destinationType: mc.objective || 'META_CAMPAIGN',
            dailyBudget: b,
            imageUrl: creativeInfo.imageUrl || '',
            headline: creativeInfo.headline || '',
            primaryText: creativeInfo.primaryText || '',
            ctaType: creativeInfo.ctaType || '',
            welcomeMessage: creativeInfo.welcomeMessage || '',
            prefilledMessage: creativeInfo.prefilledMessage || '',
            approved: true,
            published: true,
            status: mc.status || 'PAUSED',
            source: 'META_LIVE'
          };
        });
      } catch (metaErr) {
        console.warn('[Ads] Note: Could not fetch live campaigns from Meta:', metaErr.message);
      }
    }

    // Merge without duplicates (favor stored campaign for draft metadata, but sync published status and live status)
    const liveById = new Map(liveCampaigns.map(lc => [lc.id, lc]));
    
    // For stored campaigns that have been published to Meta:
    // Only clean up deleted/archived campaigns when live Meta sync actually succeeded
    const validStored = [];
    for (const c of storedCampaigns) {
      if (c.meta_campaign_id) {
        if (metaLiveFetchSucceeded && !liveById.has(c.meta_campaign_id)) {
          // Campaign was deleted/archived on Meta! Auto-delete from DB so it doesn't linger
          try {
            await db.collection('ad_campaigns').doc(c.id).delete();
            console.log(`[Ads Sync] Auto-cleaned deleted Meta campaign ${c.meta_campaign_id} (doc: ${c.id})`);
          } catch (cleanErr) {
            console.warn('[Ads Sync] Failed to delete orphaned campaign doc:', cleanErr.message);
          }
          continue; // do not include in response
        }
        const live = liveById.get(c.meta_campaign_id);
        if (live) {
          validStored.push({
            ...c,
            status: live.status,
            dailyBudget: live.dailyBudget || c.dailyBudget,
            meta_ad_id: c.meta_ad_id || live.meta_ad_id || null,
            meta_ad_ids: Array.isArray(live.meta_ad_ids) && live.meta_ad_ids.length > 0 ? live.meta_ad_ids : (c.meta_ad_ids || []),
            imageUrl: c.imageUrl || live.imageUrl || '',
            headline: c.headline || live.headline || '',
            primaryText: c.primaryText || live.primaryText || '',
            welcomeMessage: c.welcomeMessage || live.welcomeMessage || '',
            prefilledMessage: c.prefilledMessage || live.prefilledMessage || '',
            source: 'META_LIVE'
          });
        } else {
          validStored.push(c);
        }
      } else {
        // Unsaved or unpublished local draft
        validStored.push(c);
      }
    }

    const storedMetaIds = new Set(validStored.map(c => c.meta_campaign_id || c.id));
    const combined = [
      ...validStored,
      ...liveCampaigns.filter(lc => !storedMetaIds.has(lc.id))
    ];

    res.json(combined);
  } catch (err) {
    res.json([]);
  }
});

router.post('/campaigns/draft', async (req, res) => {
  try {
    const campaignData = {
      ...req.body,
      status: 'DRAFT',
      approved: false, // Strict requirement: Not published without manual approval
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    const docRef = await db.collection('ad_campaigns').add(campaignData);
    notifyCampaignCacheChanged();
    res.json({ success: true, id: docRef.id, campaign: { id: docRef.id, ...campaignData } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function invalidateAdsCache() {
  // Live campaigns are queried directly from Meta; placeholder for future cache invalidation hooks.
}

router.put('/campaigns/:id/live', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await metaAdsService.updateLiveCampaign(id, req.body || {});

    try {
      const snap = await db.collection('ad_campaigns').where('meta_campaign_id', '==', String(id)).get();
      const syncPayload = {
        ...(req.body || {}),
        meta_campaign_id: String(id),
        updated_at: new Date().toISOString()
      };
      if (req.body?.adId) syncPayload.meta_ad_id = String(req.body.adId);
      if (result?.adId && !syncPayload.meta_ad_id) syncPayload.meta_ad_id = String(result.adId);
      if (result?.adSetId) syncPayload.meta_adset_id = String(result.adSetId);
      if (result?.creativeId) syncPayload.meta_creative_id = String(result.creativeId);
      delete syncPayload.adSetId;
      delete syncPayload.adId;

      if (!snap.empty) {
        await Promise.all(snap.docs.map(doc => doc.ref.update(syncPayload)));
      } else {
        await db.collection('ad_campaigns').add({
          ...syncPayload,
          published: true,
          approved: true,
          status: 'PAUSED',
          source: 'META_LIVE',
          created_at: new Date().toISOString()
        });
      }
      notifyCampaignCacheChanged();
    } catch (syncErr) {
      console.warn('[Meta Ads] Firestore sync warning on live update:', syncErr.message);
    }

    invalidateAdsCache();
    res.json({ success: true, ...result });
  } catch (err) {
    const metaErr = err.response?.data?.error;
    res.status(500).json({ error: metaErr?.error_user_msg || metaErr?.message || err.message });
  }
});

router.put('/campaigns/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = {
      ...req.body,
      approved: false, // Invalidate approval on material setting changes
      updated_at: new Date().toISOString()
    };

    await db.collection('ad_campaigns').doc(id).update(updates);
    notifyCampaignCacheChanged();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/campaigns/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await db.collection('ad_campaigns').doc(id).delete();
    res.json({ success: true, message: 'Campaign draft deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 6. Explicit Campaign Manual Approval
 */
router.post('/campaigns/:id/approve', async (req, res) => {
  try {
    const { id } = req.params;
    const { approvedBy = 'Admin' } = req.body;

    await db.collection('ad_campaigns').doc(id).update({
      approved: true,
      approved_by: approvedBy,
      approved_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

    res.json({ success: true, message: 'Campaign successfully approved and ready for publishing.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 7. Publish Campaign to Meta Marketing API
 */
router.post('/campaigns/:id/publish', async (req, res) => {
  let createdMetaCampaignId = null;
  try {
    const { id } = req.params;
    const campDoc = await db.collection('ad_campaigns').doc(id).get();
    if (!campDoc.exists) return res.status(404).json({ error: 'Campaign draft not found' });

    const c = campDoc.data();

    if (c.published && c.meta_campaign_id) {
      return res.status(400).json({
        error: `Campaign is already published to Meta (ID: ${c.meta_campaign_id}).`
      });
    }

    if (!c.approved) {
      return res.status(400).json({
        error: 'Manual approval required before publishing campaign to Meta. Please review and approve.'
      });
    }

    if (!c.adAccountId || !c.pageId) {
      return res.status(400).json({ error: 'Ad Account ID and Facebook Page ID are required to publish.' });
    }

    // Step 1: Determine Meta Objective & Optimization Goal based on Destination
    const destination = c.destinationType || 'WHATSAPP';
    let metaObjective = c.objective || 'OUTCOME_LEADS';
    let optimizationGoal = 'LEAD_GENERATION';
    let destinationType = destination;

    if (destination === 'WHATSAPP') {
      // Native WhatsApp Message Engagement Campaign (Click-to-WhatsApp Engagement)
      metaObjective = 'OUTCOME_ENGAGEMENT';
      optimizationGoal = 'CONVERSATIONS';
      destinationType = 'WHATSAPP';
    } else if (destination === 'AWARENESS') {
      metaObjective = 'OUTCOME_AWARENESS';
      optimizationGoal = 'REACH';
      destinationType = 'UNDEFINED';
    } else if (destination === 'WEBSITE') {
      metaObjective = 'OUTCOME_TRAFFIC';
      optimizationGoal = 'LINK_CLICKS';
      destinationType = 'WEBSITE';
    } else if (destination === 'ENGAGEMENT') {
      metaObjective = 'OUTCOME_ENGAGEMENT';
      optimizationGoal = 'POST_ENGAGEMENT';
      destinationType = 'UNDEFINED';
    } else if (destination === 'APP_PROMOTION') {
      metaObjective = 'OUTCOME_APP_PROMOTION';
      optimizationGoal = 'LINK_CLICKS';
      destinationType = 'WEBSITE';
    } else if (destination === 'SALES') {
      metaObjective = 'OUTCOME_SALES';
      optimizationGoal = 'LINK_CLICKS';
      destinationType = 'WEBSITE';
    }

    // Step 1: Create Meta Campaign
    const metaCamp = await metaAdsService.createCampaign(c.adAccountId, {
      name: c.name,
      objective: metaObjective,
      status: 'PAUSED'
    });
    createdMetaCampaignId = metaCamp?.id || null;

    // Step 2: Create Meta Ad Set
    const dailyBudgetCents = Math.round(Number(c.dailyBudget || 500) * 100);
    const metaAdSet = await metaAdsService.createAdSet(c.adAccountId, {
      campaignId: metaCamp.id,
      name: `${c.name} - AdSet`,
      dailyBudgetInCents: dailyBudgetCents,
      optimizationGoal: optimizationGoal,
      targeting: c.targeting,
      destinationType: destinationType,
      pageId: c.pageId,
      startTime: c.startTime || undefined,
      endTime: c.endTime || undefined
    });

    // Step 3: Create Meta Ad Creative (Image or Video)
    const isVideoDraft = String(c.mediaType || '').toUpperCase() === 'VIDEO' || Boolean(c.videoId || c.videoUrl);
    let resolvedVideoId = c.videoId || null;
    if (isVideoDraft && !resolvedVideoId && c.videoUrl && c.videoUrl.startsWith('/uploads/')) {
      const diskVideoPath = path.join(process.cwd(), 'public', c.videoUrl.replace(/^\/+/, ''));
      if (fs.existsSync(diskVideoPath)) {
        const videoBuf = fs.readFileSync(diskVideoPath);
        const upRes = await metaAdsService.uploadAdVideo(c.adAccountId, videoBuf, path.basename(diskVideoPath));
        resolvedVideoId = upRes?.id || null;
      }
    }

    const resolvedInstagramActorId = c.instagramActorId || await metaAdsService.resolvePageInstagramActorId(c.pageId);

    const metaCreative = await metaAdsService.createAdCreative(c.adAccountId, {
      name: `${c.name} - Creative`,
      pageId: c.pageId,
      instagramActorId: resolvedInstagramActorId,
      mediaType: isVideoDraft ? 'VIDEO' : 'IMAGE',
      imageHash: c.imageHash,
      imageUrl: c.imageUrl,
      videoId: resolvedVideoId,
      thumbnailHash: c.thumbnailHash || c.imageHash,
      thumbnailUrl: c.thumbnailUrl || c.imageUrl,
      headline: c.headline,
      primaryText: c.primaryText,
      description: c.description,
      callToActionType: c.callToActionType || (
        c.destinationType === 'WHATSAPP' ? 'WHATSAPP_MESSAGE' :
        c.destinationType === 'SALES' ? 'SHOP_NOW' :
        c.destinationType === 'APP_PROMOTION' ? 'INSTALL_MOBILE_APP' :
        c.destinationType === 'LEAD_GENERATION' ? 'SIGN_UP' :
        'LEARN_MORE'
      ),
      whatsappPhoneNumber: c.whatsappPhoneNumber || envManager.getEnv('WHATSAPP_PHONE_NUMBER_ID', ''),
      websiteUrl: c.websiteUrl,
      leadGenFormId: c.leadGenFormId,
      welcomeMessage: c.welcomeMessage || '',
      prefilledMessage: c.prefilledMessage || '',
      advantageMusic: Boolean(c.advantageMusic)
    });

    // Step 4: Create Meta Ad
    const metaAd = await metaAdsService.createAd(c.adAccountId, {
      name: `${c.name} - Ad`,
      adSetId: metaAdSet.id,
      creativeId: metaCreative.id,
      status: 'PAUSED' // Delivery only activated upon explicit user authorization
    });

    // Step 5: Save Published Details in Firestore
    await db.collection('ad_campaigns').doc(id).update({
      status: 'PAUSED',
      published: true,
      meta_campaign_id: metaCamp.id,
      meta_adset_id: metaAdSet.id,
      meta_creative_id: metaCreative.id,
      meta_ad_id: metaAd.id,
      published_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });
    notifyCampaignCacheChanged();

    res.json({
      success: true,
      metaCampaignId: metaCamp.id,
      metaAdSetId: metaAdSet.id,
      metaAdId: metaAd.id
    });
  } catch (err) {
    if (createdMetaCampaignId) {
      console.warn(`[Meta Ads] Rolling back orphan Meta campaign ${createdMetaCampaignId} after publish failure...`);
      await metaAdsService.deleteCampaign(createdMetaCampaignId).catch(() => {});
    }
    const metaErr = err.response?.data?.error;
    const errorDetails = metaErr?.error_user_msg || metaErr?.message || err.message;
    console.error('Meta Publish Error:', metaErr || err.message);
    sendSystemAlert({
      category: 'META',
      title: 'Meta Ads Campaign Publish Failed',
      message: errorDetails,
      details: JSON.stringify(metaErr || {}, null, 2)
    }).catch(() => {});
    res.status(500).json({ error: errorDetails });
  }
});

/**
 * 8. Pause / Resume Campaign in Meta
 */
router.post('/campaigns/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body; // 'ACTIVE' or 'PAUSED'

    if (!['ACTIVE', 'PAUSED'].includes(status)) {
      return res.status(400).json({ error: "Status must be 'ACTIVE' or 'PAUSED'" });
    }

    let metaCampaignId = id;

    // Check if ID exists in Firestore
    try {
      const campDoc = await db.collection('ad_campaigns').doc(id).get();
      if (campDoc.exists) {
        const c = campDoc.data();
        if (c.meta_campaign_id) {
          metaCampaignId = c.meta_campaign_id;
        }
        await db.collection('ad_campaigns').doc(id).update({
          status: status,
          updated_at: new Date().toISOString()
        });
      }
    } catch (dbErr) {
      console.warn('[Ads Status] Firestore lookup skipped or failed:', dbErr.message);
    }

    // Direct toggle on Meta Graph API
    await metaAdsService.updateCampaignStatus(metaCampaignId, status);

    res.json({ success: true, status, id: metaCampaignId });
  } catch (err) {
    const errMsg = err.response?.data?.error?.message || err.message;
    console.error('[Ads Status Error]:', err.response?.data || err.message);
    sendSystemAlert({
      category: 'META',
      title: 'Meta Ads Status Update Failed',
      message: errMsg
    }).catch(() => {});
    res.status(500).json({ error: errMsg });
  }
});

/**
 * 9. Campaign Insights / Analytics
 */
router.get('/campaigns/:id/insights', async (req, res) => {
  try {
    const { id } = req.params;
    const allowedPresets = ['today', 'last_30d', 'maximum'];
    const datePreset = allowedPresets.includes(String(req.query.datePreset || ''))
      ? String(req.query.datePreset)
      : 'maximum';
    let metaCampaignId = id;
    let c = {};

    try {
      const campDoc = await db.collection('ad_campaigns').doc(id).get();
      if (campDoc.exists) {
        c = campDoc.data();
        if (c.meta_campaign_id) {
          metaCampaignId = c.meta_campaign_id;
        }
      }
    } catch (dbErr) {
      console.warn('[Ads Insights] Firestore lookup skipped:', dbErr.message);
    }

    let metaInsights = null;
    if (metaCampaignId) {
      try {
        metaInsights = await metaAdsService.getCampaignInsights(metaCampaignId, datePreset);
      } catch (e) {
        console.warn('Meta Insights warning:', e.message);
      }
    }

    // Query CRM Firestore for attributed WhatsApp conversations and leads
    let attributedLeadsCount = 0;
    try {
      const leadsSnap = await db.collection('leads')
        .where('campaign_id', '==', id)
        .get();
      attributedLeadsCount = leadsSnap.size;
    } catch (e) {}

    res.json({
      success: true,
      datePreset,
      dailyBudget: c.dailyBudget || null,
      metaInsights: metaInsights || {
        spend: '0.00',
        impressions: '0',
        reach: '0',
        clicks: '0',
        cpc: '0.00'
      },
      attributedLeadsCount,
      campaign: c
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 9. Fetch Full Ad Poster / Creative & Targeting Details for a Campaign
 */
router.get('/campaigns/:id/details', async (req, res) => {
  try {
    const { id } = req.params;
    let stored = null;
    let metaCampaignId = id;

    try {
      const campDoc = await db.collection('ad_campaigns').doc(id).get();
      if (campDoc.exists) {
        stored = { id: campDoc.id, ...campDoc.data() };
        metaCampaignId = stored.meta_campaign_id || null;
      } else {
        const byMetaSnap = await db.collection('ad_campaigns').where('meta_campaign_id', '==', id).limit(1).get();
        if (!byMetaSnap.empty) {
          const d = byMetaSnap.docs[0];
          stored = { id: d.id, ...d.data() };
          metaCampaignId = stored.meta_campaign_id || id;
        }
      }
    } catch (dbErr) {
      console.warn('[Ads Details] Firestore lookup skipped:', dbErr.message);
    }

    let liveDetails = null;
    if (metaCampaignId && metaAdsService.isMetaAdsConfigured()) {
      try {
        liveDetails = await metaAdsService.getCampaignDetails(metaCampaignId);
      } catch (metaErr) {
        console.warn('[Ads Details] Meta Graph lookup warning:', metaErr.response?.data?.error?.message || metaErr.message);
      }
    }

    if (!stored && !liveDetails) {
      return res.status(404).json({ success: false, error: 'Campaign not found' });
    }

    const fallbackAds = [];
    if (stored && (stored.imageUrl || stored.videoUrl || stored.headline || stored.primaryText)) {
      const isVid = String(stored.mediaType || '').toUpperCase() === 'VIDEO' || Boolean(stored.videoId || stored.videoUrl);
      fallbackAds.push({
        adId: stored.meta_ad_id || stored.id,
        adName: stored.name || 'Ad Creative',
        adStatus: stored.status || 'DRAFT',
        imageUrl: stored.thumbnailUrl || stored.imageUrl || '',
        videoUrl: stored.videoUrl || '',
        isVideo: isVid,
        headline: stored.headline || '',
        primaryText: stored.primaryText || '',
        ctaType: stored.destinationType === 'WEBSITE' ? 'LEARN_MORE' : 'WHATSAPP_MESSAGE',
        destinationUrl: stored.websiteUrl || ''
      });
    }

    const liveFirstAd = liveDetails?.ads?.[0] || null;
    const merged = {
      id: stored?.id || liveDetails?.id || id,
      metaCampaignId: metaCampaignId || liveDetails?.id || null,
      adSetId: liveDetails?.adSetId || stored?.meta_adset_id || null,
      adId: liveDetails?.adId || stored?.meta_ad_id || liveFirstAd?.adId || null,
      pageId: liveDetails?.pageId || stored?.pageId || null,
      rawTargeting: liveDetails?.rawTargeting || stored?.targeting || null,
      aiProfileId: stored?.aiProfileId || '',
      aiProfileName: stored?.aiProfileName || '',
      advantageMusic: Boolean(stored?.advantageMusic),
      name: liveDetails?.name || stored?.name || 'Untitled Campaign',
      status: liveDetails?.status || stored?.status || 'DRAFT',
      objective: liveDetails?.objective || stored?.destinationType || 'META_CAMPAIGN',
      dailyBudget: liveDetails?.dailyBudget || stored?.dailyBudget || stored?.budget || 0,
      welcomeMessage: stored?.welcomeMessage || liveFirstAd?.welcomeMessage || '',
      prefilledMessage: stored?.prefilledMessage || liveFirstAd?.prefilledMessage || '',
      createdTime: liveDetails?.createdTime || stored?.created_at || null,
      startTime: liveDetails?.startTime || stored?.startDate || null,
      stopTime: liveDetails?.stopTime || stored?.endDate || null,
      ads: (liveDetails?.ads && liveDetails.ads.length > 0) ? liveDetails.ads : fallbackAds,
      targeting: liveDetails?.targeting || {
        ageMin: stored?.ageMin || 18,
        ageMax: stored?.ageMax || 65,
        genders: stored?.gender || 'ALL',
        locations: Array.isArray(stored?.locations) ? stored.locations.map(l => typeof l === 'string' ? l : (l.name || l.key)) : (stored?.location ? [stored.location] : []),
        interests: Array.isArray(stored?.interests) ? stored.interests.map(i => typeof i === 'string' ? i : (i.name || i.id)) : []
      },
      isLiveMeta: Boolean(metaCampaignId)
    };

    res.json({ success: true, campaign: merged, details: merged });
  } catch (err) {
    console.error('[Ads Details Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
