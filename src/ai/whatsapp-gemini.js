  require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');
const { getActiveProfile } = require('../services/ai-profiles');
const { sendSystemAlert } = require('../services/alert-notifier');

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/**
 * Handles the WhatsApp AI conversation and extracts lead qualification data using structured output.
 * @param {string} incomingMessage - The customer's latest WhatsApp message.
 * @param {string} context - RAG knowledge base context.
 * @param {Array} conversationHistory - Array of previous { role, text } objects.
 * @returns {Promise<Object>} - Contains { response_text, lead_data }
 */
async function generateWhatsAppResponse(incomingMessage, context, conversationHistory = [], audioData = null) {
  try {
    const activeProfile = getActiveProfile();
    const trainingInstructions = activeProfile?.instructions || `You are a helpful human sales consultant chatting on WhatsApp. Keep replies short (1-3 sentences), friendly, and natural. No emojis.`;

    const systemInstruction = `${trainingInstructions}

${context ? `ADDITIONAL REFERENCE KNOWLEDGE:\n${context}\n` : ''}
CONVERSATION & EMOJI RULES:
- DO NOT use emojis. Write clean, natural, human text.
- Never repeat greetings ("Hi", "Hello") if the conversation is already ongoing.
- Never address the customer using emojis or odd symbols. If their name has emojis or symbols, never repeat them—use their clean first name or "there".
- Output valid JSON matching the schema.

LEAD SCORING & STATUS CRITERIA:
- HOT (Score 80-100): Customer agrees to start, says "Yes", asks for payment details, or wants to book/start right now. Set human_needed to true.
- WARM (Score 50-79): Customer shares business details, project requirements, asks about pricing/locations/timeline, or engages with genuine interest.
- COLD (Score 20-49): Slow to respond, hesitant, or asking one-word generic questions.
- UNQUALIFIED (Score 0-19): Just said "Hi/Hello" with no details yet, wrong number, or spam.`;

    // Construct history messages ensuring it alternates correctly and starts with user
    const contents = [];
    
    // Filter out any starting 'model' messages which Gemini API rejects
    let historyToUse = [...conversationHistory];
    while (historyToUse.length > 0 && historyToUse[0].role !== 'user') {
      historyToUse.shift();
    }

    for (const msg of historyToUse) {
      contents.push({ role: msg.role === 'user' ? 'user' : 'model', parts: [{ text: msg.text }] });
    }
    let finalParts = [];
    if (audioData) {
      finalParts.push({ 
        text: "User sent a WhatsApp voice message. Listen closely to what the user says in the audio (which may be in Malayalam, Manglish, or English). Reply naturally to what they asked or said in the same language they spoke." 
      });
      finalParts.push({
        inlineData: {
          mimeType: audioData.mimeType,
          data: audioData.base64
        }
      });
    } else {
      finalParts.push({ text: incomingMessage });
    }
    contents.push({ role: 'user', parts: finalParts });

    // We define the JSON schema we want Gemini to return
    const responseSchema = {
      type: "OBJECT",
      properties: {
        response_text: {
          type: "STRING",
          description: "The natural conversational reply to send to the customer on WhatsApp."
        },
        lead_data: {
          type: "OBJECT",
          properties: {
            customer_name: { type: "STRING", nullable: true },
            business_type: { type: "STRING", nullable: true },
            service_required: { type: "STRING", nullable: true },
            requirements: { type: "STRING", nullable: true },
            budget: { type: "STRING", nullable: true },
            timeline: { type: "STRING", nullable: true },
            urgency: { type: "STRING", enum: ["HIGH", "MEDIUM", "LOW", "UNKNOWN"] },
            lead_score: { type: "INTEGER" },
            lead_status: { type: "STRING", enum: ["HOT", "WARM", "COLD", "UNQUALIFIED"] },
            human_needed: { type: "BOOLEAN", description: "True if the customer explicitly asks for a human or is a HOT lead requiring immediate attention." },
            send_sample_photos: { type: "BOOLEAN", description: "True if the customer showed interest, asked for photos, sample ad screens, rates, or should be shown the 3 proof photos." }
          },
          required: ["urgency", "lead_score", "lead_status", "human_needed"]
        }
      },
      required: ["response_text", "lead_data"]
    };

    let retries = 5;
    while (retries > 0) {
      try {
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: contents,
          config: {
            systemInstruction: systemInstruction,
            temperature: 0.2, // Low temperature for consistent JSON extraction
            responseMimeType: "application/json",
            responseSchema: responseSchema,
          }
        });

        // Parse the JSON output
        const jsonOutput = JSON.parse(response.text);
        return jsonOutput;
      } catch (error) {
        console.error(`[WhatsApp] Gemini API Error (Retries left: ${retries - 1}):`, error.message || error);
        retries--;
        if (retries === 0) {
          console.error('[WhatsApp] Gemini API failed after all retries. Silently ignoring to prevent AI-like fallback messages.');
          sendSystemAlert({
            category: 'AI',
            title: 'WhatsApp Gemini AI Failed After Retries',
            message: error.message || String(error),
            details: `Model: ${GEMINI_MODEL}`
          }).catch(() => {});
          return {
            response_text: "", // Empty string so we don't send a robotic fallback
            lead_data: {}
          };
        }
        // Wait 12 seconds before retrying to ensure we pass Google's 1-minute rate limit window
        await new Promise(resolve => setTimeout(resolve, 12000));
      }
    }
  } catch (outerError) {
    console.error('[WhatsApp] Unhandled error in generateWhatsAppResponse:', outerError.message || outerError);
    sendSystemAlert({
      category: 'AI',
      title: 'Unhandled AI Error in WhatsApp Response',
      message: outerError.message || String(outerError)
    }).catch(() => {});
    return { response_text: "", lead_data: {} };
  }
}

module.exports = {
  generateWhatsAppResponse
};
