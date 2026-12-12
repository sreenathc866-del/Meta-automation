require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');
const { getActiveProfile } = require('../services/ai-profiles');
const { sendSystemAlert } = require('../services/alert-notifier');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/**
 * Generates an answer using the Gemini API, grounded in the active AI training profile.
 * @param {string} question - The user's question.
 * @param {string} context - The relevant knowledge retrieved via RAG.
 * @param {Array} conversationHistory - Previous conversation context (optional).
 * @returns {Promise<string>} - Gemini's generated answer.
 */
async function generateOqulixAnswer(question, context, conversationHistory = []) {
  try {
    const activeProfile = getActiveProfile();
    const systemInstruction = activeProfile?.instructions || `You are a real, highly skilled human sales consultant. Keep answers short (1 to 3 sentences maximum), friendly, and natural. No emojis.`;

    // Construct history messages for the genai SDK.
    // The format expected by generateContent with history is a list of contents.
    const contents = [];
    
    // Add history if any
    for (const msg of conversationHistory) {
      contents.push({ role: msg.role === 'user' ? 'user' : 'model', parts: [{ text: msg.text }] });
    }
    
    // Add current question
    contents.push({ role: 'user', parts: [{ text: question }] });

    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: contents,
      config: {
        systemInstruction: systemInstruction,
        temperature: 0.7, // Natural, warm conversational tone
      }
    });

    return response.text;
  } catch (error) {
    console.error('Error generating answer with Gemini:', error);
    sendSystemAlert({
      category: 'AI',
      title: 'Voice/Web Gemini AI Error',
      message: error.message || String(error)
    }).catch(() => {});
    return "I'm sorry, I'm experiencing some technical difficulties right now. Can I help you with anything else or transfer you to a human agent?";
  }
}

module.exports = {
  generateOqulixAnswer
};
