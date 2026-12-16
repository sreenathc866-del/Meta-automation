/**
 * Dynamic Gemini AI Client Provider
 * Automatically switches API key / models or disconnects immediately when .env changes.
 */
const { GoogleGenAI } = require('@google/genai');
const envManager = require('../config/env-manager');

const GEMINI_ENV_KEYS = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'EMBEDDING_MODEL'];

let cachedApiKey = null;
let cachedClient = null;

function resetGeminiClient() {
  cachedApiKey = null;
  cachedClient = null;
}

envManager.onEnvChange((event) => {
  if (event.hasAny(GEMINI_ENV_KEYS) || event.fileExists === false) {
    const nextKey = envManager.getEnv('GEMINI_API_KEY', '');
    resetGeminiClient();
    if (nextKey) {
      console.log(`[Gemini] Configuration updated from .env -> model=${getGeminiModel()}`);
    } else {
      console.warn('[Gemini] GEMINI_API_KEY removed/cleared from .env -> Gemini client disconnected.');
    }
  }
});

function getGeminiApiKey() {
  return envManager.getEnv('GEMINI_API_KEY', '');
}

function getGeminiModel() {
  return envManager.getEnv('GEMINI_MODEL', 'gemini-3.5-flash-lite');
}

function getEmbeddingModel() {
  return envManager.getEnv('EMBEDDING_MODEL', 'gemini-embedding-2');
}

function isGeminiConfigured() {
  return Boolean(getGeminiApiKey());
}

function getGeminiClient() {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    resetGeminiClient();
    throw new Error('GEMINI_API_KEY is missing or removed from .env');
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function getGeminiStatus() {
  return {
    configured: isGeminiConfigured(),
    model: getGeminiModel(),
    embeddingModel: getEmbeddingModel()
  };
}

module.exports = {
  getGeminiClient,
  getGeminiApiKey,
  getGeminiModel,
  getEmbeddingModel,
  isGeminiConfigured,
  getGeminiStatus,
  resetGeminiClient
};
