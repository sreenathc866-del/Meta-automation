/**
 * Meta Marketing API Service
 * Supports Facebook & Instagram Ads creation, editing, pausing/resuming,
 * insights reporting, Click-to-WhatsApp ads, and Lead Gen forms.
 * Dynamically reads credentials & API version from .env on every call.
 */
const baseAxios = require('axios');
const https = require('https');
const FormData = require('form-data');
const envManager = require('../config/env-manager');

// Force IPv4-only HTTPS agent (avoids Render Node 20+ Happy Eyeballs ENETUNREACH on unreachable IPv6)
const metaIpv4Agent = new https.Agent({ family: 4, keepAlive: false });
const axios = baseAxios.create({
  timeout: 30000,
  httpsAgent: metaIpv4Agent
});

axios.interceptors.response.use(null, async (err) => {
  const cfg = err && err.config;
  if (!cfg || cfg.__metaRetryCount >= 2 || cfg.data instanceof FormData) return Promise.reject(err);
  const subErrors = Array.isArray(err.errors) ? err.errors.map(e => `${e.code || ''} ${e.message || ''}`).join(' ') : '';
  const errText = `${err.code || ''} ${err.message || ''} ${subErrors}`;
  const isConnectFailure = /ETIMEDOUT|ENETUNREACH|ECONNREFUSED|EAI_AGAIN/i.test(errText) && !err.response;
  if (!isConnectFailure) return Promise.reject(err);
  cfg.__metaRetryCount = (cfg.__metaRetryCount || 0) + 1;
  await new Promise((r) => setTimeout(r, cfg.__metaRetryCount * 1000));
  return axios(cfg);
});

const META_ADS_ENV_KEYS = [
  'META_ADS_ACCESS_TOKEN',
  'META_AD_ACCOUNT_ID',
  'META_GRAPH_API_VERSION',
  'COMPANY_WEBSITE_URL'
];

envManager.onEnvChange((event) => {
  if (event.hasAny(META_ADS_ENV_KEYS) || event.fileExists === false) {
    if (isMetaAdsConfigured()) {
      console.log(
        `[Meta Ads] Configuration updated from .env -> adAccountId=${getConfiguredAdAccountId() || '(auto)'}, version=${getGraphApiVersion()}`
      );
    } else {
      console.warn('[Meta Ads] META_ADS_ACCESS_TOKEN removed/cleared from .env -> Meta Ads disconnected.');
    }
  }
});

function getGraphApiVersion() {
  return envManager.getEnv('META_GRAPH_API_VERSION', 'v20.0');
}

function getGraphBaseUrl() {
  return `https://graph.facebook.com/${getGraphApiVersion()}`;
}

/**
 * Returns the Meta Ads access token strictly from META_ADS_ACCESS_TOKEN in .env.
 * If removed or cleared, Meta Ads cleanly disconnects.
 */
function getMetaAccessToken() {
  return envManager.getEnv('META_ADS_ACCESS_TOKEN', '');
}

function getConfiguredAdAccountId() {
  return envManager.getEnv('META_AD_ACCOUNT_ID', '');
}

function isMetaAdsConfigured() {
  return Boolean(getMetaAccessToken());
}

function getMetaAdsStatus() {
  return {
    configured: isMetaAdsConfigured(),
    adAccountId: getConfiguredAdAccountId() || null,
    graphApiVersion: getGraphApiVersion()
  };
}

function normalizeAdAccountId(id) {
  const clean = String(id || '').trim();
  if (!clean) return '';
  return clean.startsWith('act_') ? clean : `act_${clean}`;
}

/**
 * Get connected Ad Accounts accessible by the access token.
 * Prioritizes META_AD_ACCOUNT_ID from .env when set.
 */
async function getAdAccounts() {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const graphBaseUrl = getGraphBaseUrl();
  const configuredId = getConfiguredAdAccountId();
  const normalizedConfigured = normalizeAdAccountId(configuredId);
  const configuredDigits = normalizedConfigured.replace(/^act_/, '');

  let accounts = [];
  try {
    const response = await axios.get(`${graphBaseUrl}/me/adaccounts`, {
      params: {
        fields: 'id,account_id,name,account_status,currency,timezone_name,amount_spent,balance,funding_source_details,min_daily_budget,business{id,name}',
        access_token: token
      }
    });

    accounts = response.data?.data || [];
  } catch (err) {
    console.warn('[Meta Ads] /me/adaccounts call warning:', err.response?.data?.error?.message || err.message);
  }

  // If META_AD_ACCOUNT_ID is specified in .env, prioritize it first (or fetch it directly)
  if (normalizedConfigured) {
    const matchIdx = accounts.findIndex(
      (a) => a.id === normalizedConfigured || String(a.account_id) === configuredDigits
    );
    if (matchIdx !== -1) {
      const [matched] = accounts.splice(matchIdx, 1);
      return [matched, ...accounts];
    }

    try {
      const directRes = await axios.get(`${graphBaseUrl}/${normalizedConfigured}`, {
        params: {
          fields: 'id,account_id,name,account_status,currency,timezone_name,amount_spent,balance,funding_source_details,min_daily_budget,business{id,name}',
          access_token: token
        }
      });
      if (directRes.data && directRes.data.id) {
        return [directRes.data, ...accounts];
      }
    } catch (directErr) {
      console.warn('[Meta Ads] Direct ad account lookup warning:', directErr.response?.data?.error?.message || directErr.message);
    }
  }

  return accounts;
}

/**
 * Get connected Facebook Pages and their linked Instagram Professional Accounts.
 */
async function getPagesAndInstagramAccounts() {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const graphBaseUrl = getGraphBaseUrl();
  const response = await axios.get(`${graphBaseUrl}/me/accounts`, {
    params: {
      fields: 'id,name,phone,access_token,category,instagram_business_account{id,username,profile_picture_url},connected_instagram_account{id,username,profile_picture_url}',
      access_token: token
    }
  });

  const pages = response.data?.data || [];

  // Fallback check: resolve page-linked or page-backed IG accounts using the Page Access Token
  await Promise.all(pages.map(async (page) => {
    const bizId = page.instagram_business_account?.id || null;
    const connId = page.connected_instagram_account?.id || null;
    if (bizId) {
      page.resolved_instagram_actor_id = bizId;
      page.instagram_connection_type = 'business';
      return;
    }
    if (connId) {
      page.resolved_instagram_actor_id = connId;
      page.instagram_connection_type = 'connected';
      return;
    }

    if (page.access_token) {
      try {
        const igRes = await axios.get(`${graphBaseUrl}/${page.id}`, {
          params: {
            fields: 'instagram_accounts{id,username},page_backed_instagram_accounts{id}',
            access_token: page.access_token
          }
        });
        const pageIg = igRes.data?.instagram_accounts?.data?.[0] || null;
        const pageBackedIg = igRes.data?.page_backed_instagram_accounts?.data?.[0] || null;
        if (pageIg?.id) {
          page.page_instagram_account = pageIg;
          page.resolved_instagram_actor_id = pageIg.id;
          page.instagram_connection_type = 'page_instagram';
          return;
        }
        if (pageBackedIg?.id) {
          page.page_backed_instagram_account = pageBackedIg;
          page.resolved_instagram_actor_id = pageBackedIg.id;
          page.instagram_connection_type = 'page_backed';
          return;
        }
      } catch (e) {
        // Non-fatal: older pages or restricted tokens may not return page_backed_instagram_accounts
      }
    }

    page.resolved_instagram_actor_id = null;
    page.instagram_connection_type = 'none';
  }));

  return pages;
}

async function resolvePageInstagramActorId(pageId) {
  if (!pageId) return null;
  try {
    const pages = await getPagesAndInstagramAccounts();
    const match = pages.find(p => String(p.id) === String(pageId)) || pages[0];
    return match?.resolved_instagram_actor_id || null;
  } catch (e) {
    return null;
  }
}

/**
 * Browse Meta's full detailed targeting category tree for an Ad Account.
 */
async function browseTargeting(adAccountId) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const response = await axios.get(`${getGraphBaseUrl()}/${cleanAccountId}/targetingbrowse`, {
    params: {
      access_token: token
    }
  });

  return response.data?.data || [];
}

/**
 * Search interest targeting or location targeting using Meta's search API.
 * When searching 'adgeolocation' with a user's countryCode / regionName,
 * local regions & neighborhoods matching the user's current location are fetched
 * first via Meta's country_code filter and ranked ahead of foreign places.
 */
async function searchTargeting(type = 'adinterest', query, options = {}) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const graphBase = getGraphBaseUrl();
  const cleanType = String(type || 'adinterest').trim();
  const countryCode = String(options.countryCode || '').trim().toUpperCase();
  const regionName = String(options.regionName || '').trim().toLowerCase();

  if (cleanType === 'detailed' || cleanType === 'all') {
    const cleanAccountId = normalizeAdAccountId(options.adAccountId || getConfiguredAdAccountId());
    const requests = [];
    if (cleanAccountId) {
      requests.push(
        axios.get(`${graphBase}/${cleanAccountId}/targetingsearch`, {
          params: {
            q: query,
            limit: 25,
            access_token: token
          }
        })
      );
    }
    requests.push(
      axios.get(`${graphBase}/search`, {
        params: {
          type: 'adinterest',
          q: query,
          limit: 20,
          access_token: token
        }
      })
    );

    const settled = await Promise.allSettled(requests);
    const seen = new Set();
    const merged = [];
    for (const res of settled) {
      if (res.status !== 'fulfilled') continue;
      const items = res.value.data?.data || [];
      for (const item of items) {
        if (!item || !item.id) continue;
        const rawType = String(item.type || 'interests').trim().toLowerCase();
        const normType = rawType === 'adinterest' ? 'interests' : rawType;
        const uid = `${normType}:${item.id}`;
        if (seen.has(uid)) continue;
        seen.add(uid);
        merged.push({ ...item, type: normType });
      }
    }
    return merged;
  }

  if (cleanType === 'adgeolocation' && /^[A-Z]{2}$/.test(countryCode)) {
    const localReq = axios.get(`${graphBase}/search`, {
      params: {
        type: 'adgeolocation',
        q: query,
        country_code: countryCode,
        limit: 20,
        access_token: token
      }
    });
    const globalReq = axios.get(`${graphBase}/search`, {
      params: {
        type: 'adgeolocation',
        q: query,
        limit: 10,
        access_token: token
      }
    });

    const [localRes, globalRes] = await Promise.allSettled([localReq, globalReq]);
    const localItems = localRes.status === 'fulfilled' ? (localRes.value.data?.data || []) : [];
    const globalItems = globalRes.status === 'fulfilled' ? (globalRes.value.data?.data || []) : [];

    const seen = new Set();
    const merged = [];
    for (const item of [...localItems, ...globalItems]) {
      const uid = `${item.key || ''}:${item.type || ''}:${item.name || ''}`;
      if (seen.has(uid)) continue;
      seen.add(uid);
      merged.push(item);
    }

    const qLower = String(query || '').trim().toLowerCase();
    const rankLoc = (loc) => {
      let score = 0;
      const cc = String(loc.country_code || '').toUpperCase();
      const reg = String(loc.region || '').toLowerCase();
      const name = String(loc.name || '').toLowerCase();
      if (cc === countryCode) score += 200;
      if (cc === countryCode && regionName && (reg.includes(regionName) || regionName.includes(reg))) score += 400;
      if (name === qLower) score += 120;
      else if (name.startsWith(qLower)) score += 80;
      else if (name.includes(qLower)) score += 30;
      if (['city', 'neighborhood', 'subcity', 'region'].includes(String(loc.type || '').toLowerCase())) score += 15;
      return score;
    };

    merged.sort((a, b) => rankLoc(b) - rankLoc(a));
    return merged;
  }

  const response = await axios.get(`${graphBase}/search`, {
    params: {
      type: cleanType,
      q: query,
      access_token: token
    }
  });

  return response.data?.data || [];
}

/**
 * Browse Meta's full detailed targeting category tree for an Ad Account.
 */
async function browseTargeting(adAccountId) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const response = await axios.get(`${getGraphBaseUrl()}/${cleanAccountId}/targetingbrowse`, {
    params: {
      access_token: token
    }
  });

  return response.data?.data || [];
}

/**
 * Upload an ad image to the Ad Account's image library.
 */
async function uploadAdImage(adAccountId, imageBase64, filename = 'ad-creative.jpg') {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const response = await axios.post(
    `${getGraphBaseUrl()}/${cleanAccountId}/adimages`,
    {
      filename: filename,
      bytes: imageBase64
    },
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    }
  );

  const images = response.data?.images;
  if (!images) throw new Error('Failed to retrieve uploaded image hash from Meta');

  // Format is { [filename]: { hash: '...', url: '...' } }
  const firstKey = Object.keys(images)[0];
  return images[firstKey];
}

/**
 * Upload an ad video (.mp4 / .mov) to the Ad Account's video library.
 */
async function uploadAdVideo(adAccountId, videoBuffer, filename = 'ad-video.mp4', mimeType = 'video/mp4') {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const form = new FormData();
  form.append('title', filename);
  form.append('source', videoBuffer, {
    filename: filename,
    contentType: mimeType || 'video/mp4'
  });

  const response = await axios.post(
    `${getGraphBaseUrl()}/${cleanAccountId}/advideos`,
    form,
    {
      params: { access_token: token },
      headers: {
        ...form.getHeaders()
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      timeout: 120000
    }
  );

  return response.data; // { id: '<video_id>' }
}

/**
 * Create a Campaign
 */
async function createCampaign(adAccountId, { name, objective, status = 'PAUSED', dailyBudget }) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const payload = {
    name: name,
    objective: objective, // e.g. OUTCOME_LEADS, OUTCOME_TRAFFIC, OUTCOME_SALES
    status: status, // Defaults to PAUSED until verified & published
    special_ad_categories: ['NONE'],
    is_adset_budget_sharing_enabled: false
  };

  const response = await axios.post(`${getGraphBaseUrl()}/${cleanAccountId}/campaigns`, payload, {
    params: { access_token: token }
  });

  return response.data; // { id: '...' }
}

/**
 * Create an Ad Set (Targeting, Placements, Budget)
 */
async function createAdSet(adAccountId, {
  campaignId,
  name,
  dailyBudgetInCents,
  billingEvent = 'IMPRESSIONS',
  optimizationGoal = 'LEAD_GENERATION', // or 'LINK_CLICKS', 'CONVERSATIONS'
  targeting,
  startTime,
  endTime,
  destinationType = 'WHATSAPP', // 'WHATSAPP', 'LEAD_GENERATION', 'WEBSITE'
  pageId
}) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const payload = {
    campaign_id: campaignId,
    name: name,
    daily_budget: dailyBudgetInCents,
    billing_event: billingEvent,
    optimization_goal: optimizationGoal,
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
    status: 'PAUSED',
    targeting: targeting || {
      geo_locations: { countries: ['IN'] },
      age_min: 18,
      age_max: 65,
      targeting_automation: { advantage_audience: 1 }
    }
  };

  if (startTime) payload.start_time = startTime;
  if (endTime) payload.end_time = endTime;

  if (destinationType === 'WHATSAPP') {
    payload.destination_type = 'WHATSAPP';
    if (pageId) {
      payload.promoted_object = { page_id: pageId };
    }
  }

  const response = await axios.post(`${getGraphBaseUrl()}/${cleanAccountId}/adsets`, payload, {
    params: { access_token: token }
  });

  return response.data;
}

/**
 * Create an Ad Creative (supports both Image `link_data` and Video `video_data`)
 */
async function createAdCreative(adAccountId, {
  name,
  pageId,
  instagramActorId,
  mediaType = 'IMAGE',
  imageHash,
  imageUrl,
  videoId,
  thumbnailHash,
  thumbnailUrl,
  headline,
  primaryText,
  description,
  callToActionType = 'WHATSAPP_MESSAGE', // or 'LEARN_MORE', 'SIGN_UP'
  whatsappPhoneNumber,
  websiteUrl,
  leadGenFormId,
  welcomeMessage,
  prefilledMessage,
  advantageMusic = false
}) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');
  const graphBaseUrl = getGraphBaseUrl();

  let destLink = '';
  if (callToActionType === 'WHATSAPP_MESSAGE') {
    const cleanDigits = (whatsappPhoneNumber || envManager.getEnv('WHATSAPP_PHONE_NUMBER_ID', '')).replace(/[^0-9]/g, '');
    destLink = `https://wa.me/${cleanDigits}`;
  } else {
    destLink = websiteUrl || envManager.getEnv('COMPANY_WEBSITE_URL', '');
  }

  const cleanWelcome = String(welcomeMessage || '').trim();
  const cleanPrefilled = String(prefilledMessage || '').trim();
  let pageWelcomeJson = null;
  if (callToActionType === 'WHATSAPP_MESSAGE' && (cleanWelcome || cleanPrefilled)) {
    const welcomeObj = {
      type: 'VISUAL_EDITOR',
      version: 2,
      landing_screen_type: 'welcome_message',
      media_type: 'text',
      text_format: {
        ...(cleanPrefilled ? { customer_action_type: 'autofill_message' } : {}),
        message: {
          text: cleanWelcome || 'Hi! Please let us know how we can help you.',
          ...(cleanPrefilled ? {
            autofill_message: { content: cleanPrefilled }
          } : {})
        }
      }
    };
    pageWelcomeJson = JSON.stringify(welcomeObj);
  }

  const isVideoCreative = String(mediaType || '').toUpperCase() === 'VIDEO' || Boolean(videoId);
  let objectStorySpec;

  if (isVideoCreative) {
    if (!videoId) throw new Error('Meta Video ID is required to publish a Video Ad.');
    const videoData = {
      video_id: String(videoId),
      message: primaryText || '',
      title: headline || '',
      call_to_action: {
        type: callToActionType,
        value: {
          link: destLink
        }
      }
    };
    if (pageWelcomeJson) {
      videoData.page_welcome_message = pageWelcomeJson;
    }
    const finalThumbHash = thumbnailHash || imageHash;
    const finalThumbUrl = thumbnailUrl || imageUrl;
    if (finalThumbHash) {
      videoData.image_hash = finalThumbHash;
    } else if (finalThumbUrl) {
      videoData.image_url = finalThumbUrl;
    }
    objectStorySpec = {
      page_id: pageId,
      ...(instagramActorId ? { instagram_user_id: String(instagramActorId) } : {}),
      video_data: videoData
    };
  } else {
    const linkData = {
      message: primaryText,
      name: headline,
      description: description,
      call_to_action: {
        type: callToActionType
      }
    };
    if (pageWelcomeJson) {
      linkData.page_welcome_message = pageWelcomeJson;
    }

    if (imageHash) {
      linkData.image_hash = imageHash;
    } else if (imageUrl) {
      linkData.picture = imageUrl;
    }

    if (callToActionType !== 'WHATSAPP_MESSAGE' && leadGenFormId) {
      linkData.lead_gen_form_id = leadGenFormId;
    } else {
      linkData.link = destLink;
    }

    objectStorySpec = {
      page_id: pageId,
      ...(instagramActorId ? { instagram_user_id: String(instagramActorId) } : {}),
      link_data: linkData
    };
  }

  const payload = {
    name: name,
    object_story_spec: objectStorySpec
  };

  if (advantageMusic) {
    const isVideoCreative = Boolean(objectStorySpec.video_data);
    payload.degrees_of_freedom_spec = {
      creative_features_spec: isVideoCreative
        ? { audio: { enroll_status: 'OPT_IN' } }
        : {
            audio: { enroll_status: 'OPT_IN' },
            image_templates: { enroll_status: 'OPT_IN' },
            image_touchups: { enroll_status: 'OPT_IN' },
            text_optimizations: { enroll_status: 'OPT_IN' }
          }
    };
  }

  let response;
  try {
    response = await axios.post(`${graphBaseUrl}/${cleanAccountId}/adcreatives`, payload, {
      params: { access_token: token }
    });
  } catch (err) {
    const errMsg = String(err.response?.data?.error?.message || err.message || '');
    const subcode = err.response?.data?.error?.error_subcode;
    const hasWelcome = Boolean(
      payload.object_story_spec?.link_data?.page_welcome_message ||
      payload.object_story_spec?.video_data?.page_welcome_message
    );

    // If Meta rejects instagram_actor_id (IG actor ID vs Graph IG User ID mismatch), fallback to Page-only creative
    if (payload.object_story_spec.instagram_actor_id && (errMsg.includes('instagram_actor_id') || subcode === 1359000)) {
      console.warn('[Meta Ads] instagram_actor_id rejected by Meta. Retrying creative with Facebook Page identity...');
      delete payload.object_story_spec.instagram_actor_id;
      response = await axios.post(`${graphBaseUrl}/${cleanAccountId}/adcreatives`, payload, {
        params: { access_token: token }
      });
    } else if (hasWelcome && /welcome_message|autofill|ice_breaker|page_welcome_message/i.test(errMsg)) {
      console.warn('[Meta Ads] page_welcome_message rejected by Meta for this account. Retrying creative without page_welcome_message...');
      if (payload.object_story_spec.link_data) delete payload.object_story_spec.link_data.page_welcome_message;
      if (payload.object_story_spec.video_data) delete payload.object_story_spec.video_data.page_welcome_message;
      response = await axios.post(`${graphBaseUrl}/${cleanAccountId}/adcreatives`, payload, {
        params: { access_token: token }
      });
    } else if (payload.degrees_of_freedom_spec && /degrees_of_freedom|creative_features_spec|audio/i.test(errMsg)) {
      console.warn('[Meta Ads] degrees_of_freedom_spec.audio rejected by Meta for this account. Retrying without auto-music...');
      delete payload.degrees_of_freedom_spec;
      response = await axios.post(`${graphBaseUrl}/${cleanAccountId}/adcreatives`, payload, {
        params: { access_token: token }
      });
    } else {
      throw err;
    }
  }

  return response.data;
}

/**
 * Create an Ad
 */
async function createAd(adAccountId, {
  name,
  adSetId,
  creativeId,
  status = 'PAUSED'
}) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const cleanAccountId = normalizeAdAccountId(adAccountId || getConfiguredAdAccountId());
  if (!cleanAccountId) throw new Error('META_AD_ACCOUNT_ID missing in .env');

  const payload = {
    name: name,
    adset_id: adSetId,
    creative: { creative_id: creativeId },
    status: status
  };

  const response = await axios.post(`${getGraphBaseUrl()}/${cleanAccountId}/ads`, payload, {
    params: { access_token: token }
  });

  return response.data;
}

const adIdToCampaignCache = new Map();

/**
 * Resolve a Meta Ad ID (from Click-to-WhatsApp referral.source_id) to its parent Meta Campaign ID.
 */
async function getAdCampaignId(adId) {
  const cleanId = String(adId || '').trim();
  if (!cleanId) return null;
  if (adIdToCampaignCache.has(cleanId)) return adIdToCampaignCache.get(cleanId);

  const token = getMetaAccessToken();
  if (!token) return null;
  try {
    const res = await axios.get(`${getGraphBaseUrl()}/${cleanId}`, {
      params: {
        fields: 'id,campaign_id,name',
        access_token: token
      }
    });
    const campaignId = res.data?.campaign_id ? String(res.data.campaign_id) : null;
    if (campaignId) adIdToCampaignCache.set(cleanId, campaignId);
    return campaignId;
  } catch (err) {
    return null;
  }
}

/**
 * Fetch all campaigns directly from Meta Graph API
 */
async function getLiveCampaigns(adAccountId) {
  const token = getMetaAccessToken();
  if (!token) return [];
  const configuredId = adAccountId || getConfiguredAdAccountId();
  if (!configuredId) return [];
  const cleanAccountId = normalizeAdAccountId(configuredId);

  try {
    const res = await axios.get(`${getGraphBaseUrl()}/${cleanAccountId}/campaigns`, {
      params: {
        fields: 'id,name,status,objective,daily_budget,lifetime_budget,created_time,start_time,adsets.limit(5){id,name,daily_budget,status,targeting},ads.limit(5){id,name,status,creative{id,name,title,body,image_url,thumbnail_url,object_story_spec,call_to_action_type}}',
        access_token: token,
        limit: 50
      }
    });
    return res.data?.data || [];
  } catch (err) {
    console.warn('[Meta Ads] getLiveCampaigns error:', err.response?.data?.error?.message || err.message);
    return [];
  }
}

/**
 * Extract normalized creative fields (poster image, headline, primary text, CTA) from a Meta Ad Creative object
 */
function extractCreativeDetails(creative) {
  if (!creative || typeof creative !== 'object') return {};
  const spec = creative.object_story_spec || {};
  const linkData = spec.link_data || {};
  const videoData = spec.video_data || {};
  const photoData = spec.photo_data || {};

  const imageUrl = creative.image_url
    || linkData.picture
    || videoData.image_url
    || photoData.url
    || creative.thumbnail_url
    || '';

  const primaryText = linkData.message
    || videoData.message
    || photoData.caption
    || creative.body
    || '';

  const headline = linkData.name
    || videoData.title
    || creative.title
    || creative.name
    || '';

  const description = linkData.description || '';
  const ctaType = linkData.call_to_action?.type
    || videoData.call_to_action?.type
    || creative.call_to_action_type
    || '';
  const destinationUrl = linkData.link
    || linkData.call_to_action?.value?.link
    || videoData.call_to_action?.value?.link
    || '';

  let welcomeMessage = '';
  let prefilledMessage = '';
  const rawPwm = linkData.page_welcome_message || videoData.page_welcome_message;
  if (rawPwm) {
    try {
      const pwm = typeof rawPwm === 'string' ? JSON.parse(rawPwm) : rawPwm;
      welcomeMessage = pwm?.text_format?.message?.text || '';
      prefilledMessage = pwm?.text_format?.message?.autofill_message?.content
        || pwm?.autofill_message?.content
        || pwm?.text_format?.autofill_message?.text
        || pwm?.text_format?.message?.ice_breakers?.[0]?.title
        || '';
    } catch (e) {}
  }

  return {
    creativeId: creative.id || null,
    imageUrl,
    imageHash: linkData.image_hash || videoData.image_hash || '',
    videoId: videoData.video_id || '',
    thumbnailUrl: creative.thumbnail_url || imageUrl,
    primaryText,
    headline,
    description,
    ctaType,
    destinationUrl,
    welcomeMessage,
    prefilledMessage,
    isVideo: Boolean(videoData.video_id)
  };
}

/**
 * Fetch full Campaign Details including Ad Creatives/Posters & Targeting from Meta Graph API
 */
async function getCampaignDetails(campaignId) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const response = await axios.get(`${getGraphBaseUrl()}/${campaignId}`, {
    params: {
      fields: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time,start_time,stop_time,adsets{id,name,status,daily_budget,targeting,promoted_object},ads{id,name,status,effective_status,creative{id,name,title,body,image_url,thumbnail_url,object_story_spec,effective_object_story_id,call_to_action_type}}',
      access_token: token
    }
  });

  const data = response.data || {};
  const adsets = data.adsets?.data || [];
  const adsRaw = data.ads?.data || [];

  const ads = adsRaw.map((ad) => ({
    adId: ad.id,
    adName: ad.name,
    adStatus: ad.effective_status || ad.status,
    ...extractCreativeDetails(ad.creative)
  }));

  const firstAdSet = adsets[0] || null;
  const firstAd = adsRaw[0] || null;
  const firstTargeting = firstAdSet?.targeting || {};
  const geo = firstTargeting.geo_locations || {};
  const locations = [];
  if (Array.isArray(geo.cities)) {
    geo.cities.forEach(c => locations.push(`${c.name || c.key}${c.radius ? ` (${c.radius}${c.distance_unit || 'km'})` : ''}`));
  }
  if (Array.isArray(geo.regions)) {
    geo.regions.forEach(r => locations.push(r.name || r.key));
  }
  if (Array.isArray(geo.countries) && locations.length === 0) {
    locations.push(...geo.countries);
  }
  const interests = [];
  if (Array.isArray(firstTargeting.flexible_spec)) {
    firstTargeting.flexible_spec.forEach(fs => {
      if (Array.isArray(fs.interests)) {
        fs.interests.forEach(i => interests.push(i.name || i.id));
      }
    });
  }
  const genders = Array.isArray(firstTargeting.genders)
    ? firstTargeting.genders.map(g => (g === 1 ? 'Men' : (g === 2 ? 'Women' : 'All'))).join(', ')
    : 'All';

  let budget = 0;
  if (data.daily_budget) budget = parseInt(data.daily_budget, 10) / 100;
  else if (adsets[0]?.daily_budget) budget = parseInt(adsets[0].daily_budget, 10) / 100;

  return {
    id: data.id,
    name: data.name,
    status: data.effective_status || data.status,
    objective: data.objective,
    dailyBudget: budget,
    createdTime: data.created_time,
    startTime: data.start_time,
    stopTime: data.stop_time,
    adSetId: firstAdSet?.id || null,
    adId: firstAd?.id || null,
    pageId: firstAdSet?.promoted_object?.page_id || firstAd?.creative?.object_story_spec?.page_id || null,
    rawTargeting: firstAdSet?.targeting || null,
    ads,
    targeting: {
      ageMin: firstTargeting.age_min || 18,
      ageMax: firstTargeting.age_max || 65,
      genders,
      locations,
      interests
    }
  };
}

/**
 * Update an existing Live Meta Campaign, its primary Ad Set, and optionally attach an updated Creative to its Ad.
 */
async function updateLiveCampaign(campaignId, updates = {}) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const graphBaseUrl = getGraphBaseUrl();

  let adSetId = updates.adSetId || null;
  let adId = updates.adId || null;
  let pageId = updates.pageId || null;
  let instagramActorId = updates.instagramActorId || null;

  if (!adSetId || !adId || !pageId) {
    const infoRes = await axios.get(`${graphBaseUrl}/${campaignId}`, {
      params: {
        fields: 'id,adsets{id,promoted_object},ads{id,creative{object_story_spec}}',
        access_token: token
      }
    });
    const info = infoRes.data || {};
    const firstAdSet = info.adsets?.data?.[0];
    const firstAd = info.ads?.data?.[0];
    if (!adSetId && firstAdSet?.id) adSetId = firstAdSet.id;
    if (!adId && firstAd?.id) adId = firstAd.id;
    if (!pageId) {
      pageId = firstAdSet?.promoted_object?.page_id || firstAd?.creative?.object_story_spec?.page_id || null;
    }
    if (!instagramActorId) {
      instagramActorId = firstAd?.creative?.object_story_spec?.instagram_user_id || firstAd?.creative?.object_story_spec?.instagram_actor_id || null;
    }
  }

  if (!instagramActorId && pageId) {
    instagramActorId = await resolvePageInstagramActorId(pageId);
  }

  if (updates.name) {
    await axios.post(
      `${graphBaseUrl}/${campaignId}`,
      { name: String(updates.name).trim() },
      { params: { access_token: token } }
    );
  }

  if (adSetId && (updates.dailyBudget !== undefined || updates.targeting || updates.endTime)) {
    const adSetPayload = {};
    if (updates.dailyBudget !== undefined && Number(updates.dailyBudget) > 0) {
      adSetPayload.daily_budget = Math.round(Number(updates.dailyBudget) * 100);
    }
    if (updates.targeting && typeof updates.targeting === 'object') {
      adSetPayload.targeting = JSON.stringify(updates.targeting);
    }
    if (updates.endTime) {
      const endMs = new Date(updates.endTime).getTime();
      if (!Number.isNaN(endMs)) {
        adSetPayload.end_time = Math.floor(endMs / 1000);
      }
    }
    if (Object.keys(adSetPayload).length > 0) {
      await axios.post(
        `${graphBaseUrl}/${adSetId}`,
        adSetPayload,
        { params: { access_token: token } }
      );
    }
  }

  const hasCreativeChange = Boolean(
    updates.primaryText !== undefined ||
    updates.headline !== undefined ||
    updates.description !== undefined ||
    updates.imageHash ||
    updates.imageUrl ||
    updates.videoId ||
    updates.welcomeMessage !== undefined ||
    updates.prefilledMessage !== undefined
  );

  let updatedCreativeId = null;
  if (adId && pageId && hasCreativeChange) {
    const cleanAccountId = normalizeAdAccountId(updates.adAccountId || getConfiguredAdAccountId());
    if (cleanAccountId) {
      const isVideo = String(updates.mediaType || '').toUpperCase() === 'VIDEO' || Boolean(updates.videoId || updates.videoUrl);
      const newCreative = await createAdCreative(cleanAccountId, {
        name: `${updates.name || 'Campaign'} - Updated Creative`,
        pageId,
        instagramActorId,
        mediaType: isVideo ? 'VIDEO' : 'IMAGE',
        imageHash: updates.imageHash,
        imageUrl: updates.imageUrl,
        videoId: updates.videoId,
        thumbnailHash: updates.thumbnailHash || updates.imageHash,
        thumbnailUrl: updates.thumbnailUrl || updates.imageUrl,
        headline: updates.headline,
        primaryText: updates.primaryText,
        description: updates.description,
        callToActionType: updates.callToActionType || (updates.destinationType === 'WEBSITE' ? 'LEARN_MORE' : 'WHATSAPP_MESSAGE'),
        whatsappPhoneNumber: updates.whatsappPhoneNumber,
        websiteUrl: updates.websiteUrl,
        welcomeMessage: updates.welcomeMessage || '',
        prefilledMessage: updates.prefilledMessage || '',
        advantageMusic: Boolean(updates.advantageMusic)
      });
      updatedCreativeId = newCreative?.id || null;
      if (updatedCreativeId) {
        await axios.post(
          `${graphBaseUrl}/${adId}`,
          { creative: JSON.stringify({ creative_id: updatedCreativeId }) },
          { params: { access_token: token } }
        );
      }
    }
  }

  return { success: true, campaignId, adSetId, adId, creativeId: updatedCreativeId };
}

/**
 * Delete an orphan Meta Campaign (used for rollback when AdSet/Creative/Ad creation fails).
 */
async function deleteCampaign(campaignId) {
  const token = getMetaAccessToken();
  if (!token || !campaignId) return null;
  const response = await axios.delete(`${getGraphBaseUrl()}/${campaignId}`, {
    params: { access_token: token }
  });
  return response.data;
}

/**
 * Update Campaign Status (ACTIVE, PAUSED) along with its Ad Sets and Ads
 */
async function updateCampaignStatus(campaignId, status) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');
  const graphBaseUrl = getGraphBaseUrl();

  const response = await axios.post(
    `${graphBaseUrl}/${campaignId}`,
    { status: status },
    { params: { access_token: token } }
  );

  // Also update all child Ad Sets and Ads so Meta actually delivers when resumed
  try {
    const childrenRes = await axios.get(`${graphBaseUrl}/${campaignId}`, {
      params: {
        fields: 'adsets{id},ads{id}',
        access_token: token
      }
    });
    const adsets = childrenRes.data?.adsets?.data || [];
    const ads = childrenRes.data?.ads?.data || [];

    await Promise.all([
      ...adsets.map(as =>
        axios.post(`${graphBaseUrl}/${as.id}`, { status }, { params: { access_token: token } }).catch(() => {})
      ),
      ...ads.map(ad =>
        axios.post(`${graphBaseUrl}/${ad.id}`, { status }, { params: { access_token: token } }).catch(() => {})
      )
    ]);
  } catch (childErr) {
    console.warn('[Meta Ads] Warning updating child adsets/ads status:', childErr.message);
  }

  return response.data;
}

/**
 * Fetch Campaign Insights / Performance (summary + daily trend series)
 */
async function getCampaignInsights(campaignId, datePreset = 'maximum') {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const allowedPresets = ['today', 'last_30d', 'maximum'];
  const cleanPreset = allowedPresets.includes(String(datePreset)) ? String(datePreset) : 'maximum';
  const baseUrl = `${getGraphBaseUrl()}/${campaignId}/insights`;

  const [summaryRes, dailyRes] = await Promise.allSettled([
    axios.get(baseUrl, {
      params: {
        fields: 'impressions,reach,spend,clicks,cpc,cpm,ctr,frequency,actions,cost_per_action_type',
        date_preset: cleanPreset,
        access_token: token
      }
    }),
    axios.get(baseUrl, {
      params: {
        fields: 'date_start,spend,impressions,reach,actions,cost_per_action_type',
        date_preset: cleanPreset,
        time_increment: 1,
        access_token: token
      }
    })
  ]);

  if (summaryRes.status === 'rejected') {
    throw summaryRes.reason;
  }

  const summary = summaryRes.value.data?.data?.[0] || null;
  const dailySeries = dailyRes.status === 'fulfilled' ? (dailyRes.value.data?.data || []) : [];

  if (!summary) return null;
  return {
    ...summary,
    daily_series: dailySeries
  };
}

/**
 * Fetch Lead Details from Meta Lead Gen Webhook ID
 */
async function getLeadDetails(leadgenId) {
  const token = getMetaAccessToken();
  if (!token) throw new Error('META_ADS_ACCESS_TOKEN missing in .env');

  const response = await axios.get(`${getGraphBaseUrl()}/${leadgenId}`, {
    params: {
      fields: 'id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data',
      access_token: token
    }
  });

  return response.data;
}

module.exports = {
  getGraphApiVersion,
  getGraphBaseUrl,
  getMetaAccessToken,
  getConfiguredAdAccountId,
  isMetaAdsConfigured,
  getMetaAdsStatus,
  getAdAccounts,
  getPagesAndInstagramAccounts,
  resolvePageInstagramActorId,
  searchTargeting,
  browseTargeting,
  uploadAdImage,
  uploadAdVideo,
  createCampaign,
  createAdSet,
  createAdCreative,
  createAd,
  updateCampaignStatus,
  updateLiveCampaign,
  deleteCampaign,
  getCampaignInsights,
  getCampaignDetails,
  extractCreativeDetails,
  getAdCampaignId,
  getLeadDetails,
  getLiveCampaigns
};
