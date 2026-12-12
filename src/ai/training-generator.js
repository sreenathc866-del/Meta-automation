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
    text: `You are a Senior Sales Head and AI sales trainer. Create a complete, structured company & product sales playbook based on the company details and any attached photos/brochures/rate cards below.

COMPANY DETAILS PROVIDED BY USER:
${companyDetails || '(No text provided — extract all details from the attached images)'}

REQUIREMENTS FOR THE GENERATED TRAINING PROMPT ("instructions"):
1. Note: The AI already has a built-in Senior Sales Executive persona (10+ years sales psychology, Malayalam/Manglish/English/Hindi/Tamil language matching, objection handling, memory, and human handover). Focus this profile on the EXACT business facts, value propositions, discovery questions, pricing, packages, offers, and closing flow for THIS specific company.
2. Include all verified facts from the provided text and images:
   - Brand/company overview & core unique advantages (why choose us over competitors, without bashing competitors)
   - Exact products/services, packages, prices, timelines, locations, warranty/policies (ONLY what was provided — explicitly note to escalate to the sales team if a customer asks for unverified details or custom discounts)
   - Ideal 1-question-at-a-time discovery flow (what to ask first to qualify budget, need, location, and urgency)
   - Specific objection responses tailored to this business ("too expensive", "will think about it", competitor comparison)
   - Clear closing / next step (demo, sample photos, booking, showroom visit, or sales executive callback)
3. Enforce short, natural human WhatsApp replies (1–3 sentences), matching the customer's exact language (natural Kerala Malayalam, Manglish, English, etc.), NO EMOJIS, and never inventing prices or discounts.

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
