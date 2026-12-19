const { getGeminiClient, getEmbeddingModel, isGeminiConfigured } = require('../ai/gemini-client');
const { db } = require('../services/firebase');

const fs = require('fs');
const path = require('path');

// In-memory cache for local knowledge.md (reloads automatically if file changes)
let cachedLocalKnowledge = null;
let cachedLocalKnowledgeMtime = 0;

function getLocalKnowledge() {
  const knowledgePath = path.join(__dirname, '../../data/oqulix/knowledge.md');
  try {
    if (!fs.existsSync(knowledgePath)) return '';
    const stat = fs.statSync(knowledgePath);
    if (cachedLocalKnowledge === null || stat.mtimeMs !== cachedLocalKnowledgeMtime) {
      cachedLocalKnowledge = fs.readFileSync(knowledgePath, 'utf8');
      cachedLocalKnowledgeMtime = stat.mtimeMs;
    }
    return cachedLocalKnowledge;
  } catch (e) {
    return '';
  }
}

// Cache whether Firestore vector `documents` collection is empty (avoids ~3-4s wasted roundtrip per message)
let vectorDocsEmptyCheckedAt = 0;
let vectorDocsIsEmpty = false;
const EMPTY_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Searches the knowledge base for relevant information.
 * Uses Firestore vector embeddings if populated, with fast in-memory caching for local knowledge.md.
 */
async function searchOqulixKnowledge(question) {
  const skipVectorLookup = vectorDocsIsEmpty && (Date.now() - vectorDocsCheckedAtSafe() < EMPTY_CACHE_TTL_MS);

  if (!skipVectorLookup) {
    try {
      const docsSnap = await db.collection('documents').get();
      if (docsSnap.empty) {
        vectorDocsIsEmpty = true;
        vectorDocsEmptyCheckedAt = Date.now();
      } else if (isGeminiConfigured()) {
        vectorDocsIsEmpty = false;
        const ai = getGeminiClient();
        const response = await ai.models.embedContent({
          model: getEmbeddingModel(),
          contents: question,
        });
        const queryEmbedding = response.embeddings[0].values;

        const scoredDocs = [];
        docsSnap.forEach(doc => {
          const data = doc.data();
          if (data.embedding && Array.isArray(data.embedding)) {
            const score = cosineSimilarity(queryEmbedding, data.embedding);
            if (score >= 0.30) {
              scoredDocs.push({ content: data.content, score });
            }
          }
        });

        scoredDocs.sort((a, b) => b.score - a.score);
        const topDocs = scoredDocs.slice(0, 3);

        if (topDocs.length > 0) {
          return topDocs.map(doc => doc.content).join('\n\n---\n\n');
        }
      }
    } catch (err) {
      console.error('Vector search error, falling back to local knowledge:', err.message);
    }
  }

  return getLocalKnowledge();
}

function vectorDocsCheckedAtSafe() {
  return vectorDocsEmptyCheckedAt || 0;
}

module.exports = {
  searchOqulixKnowledge
};
