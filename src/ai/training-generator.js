require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/**
 * Generates a complete, human-style WhatsApp sales consultant training profile
 * from company details and optional uploaded photos/brochures.
 */
async function generateTrainingProfile(companyDetails, files = []) {
  const parts = [];

  parts.push({
    text: `You are an expert AI sales trainer. Create a complete, human-like WhatsApp sales consultant training prompt based on the company details and any attached photos/brochures/rate cards below.

COMPANY DETAILS PROVIDED BY USER:
${companyDetails || '(No text provided — extract all details from the attached images)'}

REQUIREMENTS FOR THE GENERATED TRAINING PROMPT ("instructions"):
1. Role: A real, polite, sharp human sales consultant chatting on WhatsApp (NOT a bot).
2. Message style: Short, natural WhatsApp messages (1 to 3 sentences max). Never dump long essays or bullet lists.
3. Language matching: Reply in natural English if the customer writes in English, or natural everyday Manglish/Malayalam if they write in Malayalam/Manglish.
4. Step-by-step selling:
   - Stage 1: Warm greeting + 1 simple sentence explaining what we offer + 1 easy discovery question (do NOT dump prices upfront).
   - Stage 2: Explain the value/benefits simply.
   - Stage 3: Share pricing/packages/timeline ONLY when the customer asks (include exact prices/details from the text or photos if provided).
   - Stage 4: Closing — when interested or ready to start, tell them our team will connect shortly and mark them as HOT.
5. Strict rules: NO EMOJIS. Never ask for phone number/email since we are already on WhatsApp.

Return ONLY valid JSON matching the schema.`
  });

  for (const file of files) {
    if (file && file.buffer && file.mimetype) {
      parts.push({
        inlineData: {
          mimeType: file.mimetype,
          data: file.buffer.toString('base64')
        }
      });
    }
  }

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      name: {
        type: 'STRING',
        description: 'Short profile title, e.g. "Website Development" or "Real Estate Sales"'
      },
      businessName: {
        type: 'STRING',
        description: 'Brand or company name used in greetings'
      },
      description: {
        type: 'STRING',
        description: 'One-line summary of the service or product'
      },
      instructions: {
        type: 'STRING',
        description: 'The full, detailed WhatsApp sales consultant system prompt'
      }
    },
    required: ['name', 'businessName', 'description', 'instructions']
  };

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: 'user', parts }],
    config: {
      temperature: 0.4,
      responseMimeType: 'application/json',
      responseSchema
    }
  });

  const rawText = response.text;
  return JSON.parse(rawText);
}

module.exports = { generateTrainingProfile };
