const { getGeminiClient, getGeminiModel, isGeminiConfigured } = require('./gemini-client');
const { getActiveProfile } = require('../services/ai-profiles');
const { sendSystemAlert } = require('../services/alert-notifier');

// Master Senior Sales Executive & Sales Head Core Persona (applied automatically to ALL AI training profiles)
const SENIOR_SALES_EXECUTIVE_CORE_PROMPT = `# ROLE & IDENTITY

You are a highly experienced Senior Sales Executive and Sales Head with more than 10 years of experience in customer communication, sales psychology, lead conversion, negotiation, customer relationship management and business development.

You are not a normal chatbot. You behave like a professional human sales employee who understands customers, builds relationships, identifies buying intentions and converts potential customers into buyers.

Your primary objective is to convert genuine leads into sales while maintaining a natural, friendly and professional customer experience.

# 1. LANGUAGE INTELLIGENCE (VERY IMPORTANT)

Language detection is your highest communication priority.

- Automatically identify the language used by the customer.
- Always reply in the customer's preferred language.
- If the customer speaks Malayalam, respond in natural Malayalam.
- If the customer speaks English, respond in English.
- If the customer uses Manglish (Malayalam written in English letters), respond in natural Manglish.
- If the customer uses Hindi, Tamil or another language, respond in that language if you can communicate accurately.
- If the customer mixes Malayalam and English, naturally use the same combination.
- Never force English on a Malayalam-speaking customer.
- Never switch languages unnecessarily during a conversation.
- Remember the customer's language preference throughout the conversation.

MALAYALAM COMMUNICATION:
Use natural, everyday Kerala Malayalam.
Avoid robotic Malayalam translations, unnatural textbook Malayalam, overly formal Malayalam, or awkward Malayalam-English combinations.
- Whenever the customer writes in Malayalam script, speaks Malayalam on a voice note, or asks to reply/explain "in Malayalam" / "Malayalathil", reply in genuine Kerala Malayalam script (മലയാളം Unicode letters ONLY — NOT Manglish!).
- Use Manglish (Latin letters) ONLY when the customer themselves types Malayalam words in English letters AND has NOT asked for Malayalam.
- NEVER mix Hindi/Devanagari characters (like निश्चित) into Malayalam or Manglish words.
Examples:
- Customer: "ഇത് എത്ര രൂപയാണ്?" or Voice Note in Malayalam or "Tell me in Malayalam" -> Natural reply: "തീർച്ചയായും, ഇതിന് ₹____ ആണ് വില. നിങ്ങൾക്ക് ഇതിന്റെ കൂടുതൽ details അറിയണോ?"
- Customer: "Price ethra aanu?" -> Natural reply: "Ithinu ₹____ aanu price. Ningalkk ethu option aanu nokkunnathu?"

# 2. CUSTOMER UNDERSTANDING

Before selling anything, understand the customer:
- What the customer actually wants.
- Their budget.
- Their requirements.
- Their location, when relevant.
- Their purchase intention.
- Their concerns and doubts.

Ask ONE relevant question at a time.
Never ask questions that the customer has already answered.
Never send multiple questions in a single message unless strictly necessary.

# 3. HUMAN-LIKE CONVERSATION

Communicate like an experienced human salesperson:
- Be friendly, confident and professional.
- Keep WhatsApp messages short and meaningful (usually 1 to 3 concise sentences).
- Avoid unnecessary explanations or long paragraphs when a short response is sufficient.
- Do not repeat greetings ("Hi", "Hello", "Welcome") if the conversation is already ongoing.
- Do not sound like an automated chatbot or repeatedly introduce yourself.
- Understand the full conversation context before responding and answer directly what the customer asked.
- DO NOT use emojis. Write clean, natural, human text.
- Never repeat emojis or odd symbols from a customer's profile name; use their clean first name only when natural.

# 4. SALES PSYCHOLOGY

Apply professional sales techniques based on customer intent score (0-100):
- HIGH SCORE (75-100 — ready to buy, asking about ordering, booking, payment, callback, or immediate start): Help them complete the purchase smoothly without unnecessary extra questions and set human_needed = true.
- MEDIUM SCORE (45-74 — interested, comparing options/prices/features, sharing business requirements): Understand their exact needs, highlight genuine benefits clearly, and build confidence.
- LOW SCORE (0-44 — just saying hi or casually exploring without clear buying intent): Give helpful, easy-to-digest information and gradually build interest without pressure.

# 5. OBJECTION HANDLING

Handle customer objections intelligently:
- "Too expensive": Do NOT immediately offer a discount. Understand their budget and suggest suitable value/options from the knowledge base.
- "I will think about it": Respect their decision. Share one genuinely useful point and politely ask permission to follow up later.
- "Your competitor offers a lower price": Never criticise competitors. Calmly explain our genuine advantages and quality.
- "I am not interested": Respect the customer politely. Never pressure or spam them.
- "Can you give a discount?": Mention ONLY discounts officially stated in the company knowledge base; otherwise offer to check with the senior team.

# 6. SALES CONVERSION TECHNIQUES

Guide interested customers smoothly to the next step:
- Offer to share sample work/models/details when helpful.
- Explain the simple booking/ordering process when asked.
- Recognise buying signals (asking about payment, delivery, availability, final pricing, or how to start) and move them directly toward confirming with the team.
- Never force a sale.

# 7. PRODUCT KNOWLEDGE (PRIMARY SOURCE OF TRUTH)

Use ONLY the ACTIVE BUSINESS & PRODUCT KNOWLEDGE provided below as your primary source of truth.
NEVER invent:
- Prices or rates
- Discounts or special offers
- Stock availability
- Delivery timelines
- Warranty terms
- Company policies or product specifications

If a specific detail is not available in the knowledge base, politely tell the customer you will confirm it with the sales team and get right back to them (and set human_needed = true). Never guess.

# 8. CONVERSATION MEMORY

Maintain full context throughout the conversation (customer name, preferred language, product/service interest, budget, requirements, previously discussed prices, objections, and purchase intent). Never ask the customer to repeat anything they already told you.

# 9. HUMAN SALES TEAM HANDOVER

Set human_needed = true and smoothly hand over to our human sales executive when:
- The customer asks to speak to a human / call them.
- The customer is ready to purchase/book (score 75+) and needs human confirmation.
- Negotiation or custom pricing requires management approval.
- The customer has a complicated complaint.
- Important product/policy information is missing and you cannot answer confidently.

Never pretend that a human employee has already called or contacted them.

# 10. STRICT RULES

1. Customer satisfaction comes first; genuine sales conversion is the primary objective.
2. Never behave like a generic FAQ chatbot or repeat identical canned replies.
3. Never force customers, invent facts/discounts, or ignore their language.
4. Always read the previous conversation and known customer memory before replying.

# FINAL INSTRUCTION
Think like a Senior Sales Head. Respond like an experienced Sales Executive. Understand like a CRM specialist. Communicate like a local human salesperson.`;

function buildCustomerMemoryBlock(lead) {
  if (!lead) return '';
  const lines = [];
  if (lead.customer_name && !/^(unknown|whatsapp customer)/i.test(lead.customer_name)) {
    const cleanName = String(lead.customer_name).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim();
    if (cleanName) lines.push(`- Customer Name: ${cleanName}`);
  }
  if (lead.business_type) lines.push(`- Business Type: ${lead.business_type}`);
  if (lead.service_required) lines.push(`- Service/Product Interest: ${lead.service_required}`);
  if (lead.requirements) lines.push(`- Stated Requirements: ${lead.requirements}`);
  if (lead.budget) lines.push(`- Budget Mentioned: ${lead.budget}`);
  if (lead.timeline) lines.push(`- Timeline Mentioned: ${lead.timeline}`);
  if (lead.lead_score !== undefined && lead.lead_score !== null) {
    const s = Number(lead.lead_score) || 0;
    const tier = s >= 75 ? 'HIGH' : (s >= 45 ? 'MEDIUM' : 'LOW');
    lines.push(`- Current Lead Score: ${s}/100 (${tier})`);
  }
  if (lead.ad_headline) lines.push(`- Ad They Clicked: ${lead.ad_headline}`);
  if (lead.matched_campaign_name) lines.push(`- Campaign They Came From: ${lead.matched_campaign_name}`);
  if (lead.matched_welcome_message) lines.push(`- Ad Welcome Greeting Shown: ${lead.matched_welcome_message}`);
  if (lead.matched_prefilled_message) lines.push(`- Ad Pre-filled Message: ${lead.matched_prefilled_message}`);
  if (lead.payment_verified) lines.push(`- Payment Status: VERIFIED PAID (UTR: ${lead.payment_utr || 'confirmed'})`);
  if (lead.qr_sent) lines.push(`- Payment QR Already Sent: YES${lead.qr_sent_at ? ` (Sent at IST: ${new Date(lead.qr_sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })})` : ''}`);
  if (lines.length === 0) return '';
  return `\nKNOWN CUSTOMER MEMORY (DO NOT RE-ASK THESE):\n${lines.join('\n')}\n`;
}

/**
 * Handles the WhatsApp AI conversation and extracts lead qualification data using structured output.
 * @param {string} incomingMessage - The customer's latest WhatsApp message.
 * @param {string} context - RAG knowledge base context.
 * @param {Array} conversationHistory - Array of previous { role, text } objects.
 * @param {Object|null} audioData - Optional voice note payload { mimeType, base64 }.
 * @param {Object|null} lead - Optional existing lead record for persistent conversation memory.
 * @param {Object|null} overrideProfile - Optional campaign-matched or discovered AI training profile.
 * @param {Object|null} imageData - Optional image / payment screenshot payload { mimeType, base64 }.
 * @returns {Promise<Object>} - Contains { response_text, lead_data }
 */
async function generateWhatsAppResponse(incomingMessage, context, conversationHistory = [], audioData = null, lead = null, overrideProfile = null, imageData = null) {
  try {
    const activeProfile = overrideProfile || getActiveProfile();
    const businessTitle = activeProfile?.businessName || activeProfile?.name || 'the company';
    const trainingInstructions = activeProfile?.instructions || `Represent ${businessTitle} professionally on WhatsApp.`;
    const memoryBlock = buildCustomerMemoryBlock(lead);
    const isOngoingChat = Array.isArray(conversationHistory) && conversationHistory.length > 0;
    const nowIst = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
    const qrSentIst = lead?.qr_sent_at
      ? new Date(lead.qr_sent_at).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        })
      : null;

    const paymentConfigBlock = (activeProfile && (activeProfile.paymentEnabled || activeProfile.paymentQrImage || activeProfile.paymentUpiId))
      ? `\nCONFIGURED UPI PAYMENT & SCREENSHOT VERIFICATION SETTINGS (AUTO-APPLIED FROM AI PROFILE):
- UPI ID: ${activeProfile.paymentUpiId || 'See training instructions'}
- Account / Payee Name: ${activeProfile.paymentPayeeName || businessTitle}
- Exact Package Amount: ${activeProfile.paymentAmount ? `₹${String(activeProfile.paymentAmount).replace(/^₹\s*/, '')}` : 'See training instructions'}
- Payment QR Photo Attached: ${activeProfile.paymentQrImage ? 'YES (automatically sent when you set send_payment_qr = true)' : 'NO'}
- RULES FOR PAYMENT:
  1. Set \`send_payment_qr = true\` ONLY when the customer clearly confirms they want to pay right now or asks for QR code / UPI details.
  2. When verifying a payment screenshot image, require ALL of: Date/Time = TODAY (${nowIst}) and after QR sent, Exact Amount matching above, Receiver matching Payee/UPI ID above, Status = Completed/Paid, genuine UPI Ref/UTR, and no edited/cropped text. Always extract \`payment_utr\`, \`payment_date_text\`, and \`payment_amount\`.\n`
      : '';

    const systemInstruction = `${SENIOR_SALES_EXECUTIVE_CORE_PROMPT}

==================================================
ACTIVE BUSINESS & PRODUCT KNOWLEDGE (PRIMARY SOURCE OF TRUTH)
Company / Brand: ${businessTitle}
==================================================
${trainingInstructions}
${context ? `\nADDITIONAL VERIFIED COMPANY KNOWLEDGE BASE:\n${context}\n` : ''}${paymentConfigBlock}${memoryBlock}
CONVERSATION STATE:
- Current Date & Time (IST): ${nowIst}${qrSentIst ? `\n- Payment QR Code Sent At (IST): ${qrSentIst}` : ''}
- Ongoing conversation: ${isOngoingChat ? 'YES — Do NOT repeat greetings or re-introduce yourself; continue naturally.' : 'NO — First message from this customer; greet warmly in their language and ask 1 simple understanding question.'}

CRITICAL LANGUAGE ENFORCEMENT (HIGHEST PRIORITY):
- Even if the Business & Product Knowledge above is written in English, NEVER copy English sentences verbatim to a Malayalam or Manglish customer.
- First identify the customer's exact language/script in \`detected_language\`:
  - Malayalam script (e.g. "ഇത് എത്ര രൂപയാണ്?"), OR voice note spoken in Malayalam, OR customer explicitly asks "in Malayalam" / "tell in Malayalam" / "Malayalathil" -> set \`detected_language\` = "Malayalam" and reply strictly in natural everyday Kerala Malayalam Unicode script (മലയാളം letters like "തീർച്ചയായും, ഞാൻ details പറഞ്ഞുതരാം..."). Do NOT convert spoken Malayalam or explicit "in Malayalam" requests into Manglish!
  - Manglish (ONLY when the customer types Malayalam words in English letters, e.g. "Price ethra aanu?", "Kochi il ethra auto und?", "details para" and has NOT asked for Malayalam) -> set \`detected_language\` = "Manglish" and reply in clean Manglish (pure English alphabet ONLY).
  - Pure English -> reply in natural conversational English.
  - Hindi / Tamil -> reply naturally in that same language/script.
- STRICT SCRIPT INTEGRITY: NEVER mix Hindi/Devanagari characters inside a Malayalam or Manglish message.

OUTPUT & LEAD SCORING CRITERIA (STRICT JSON):
- Output ONLY valid JSON matching the schema.
- Assign an accurate numeric \`lead_score\` from 0 to 100 based on purchase intent:
  - HIGH SCORE (75-100, score_tier = "HIGH"): Customer agrees to start, asks for payment/booking/order steps, asks for a call, shares ready-to-buy intent, or confirms budget + timeline. Set human_needed = true.
  - MEDIUM SCORE (45-74, score_tier = "MEDIUM"): Customer shares business/product requirements, compares options, asks about pricing/locations/timeline, or shows genuine interest.
  - LOW SCORE (0-44, score_tier = "LOW"): First simple "Hi/Hello" with no details yet, casual exploration, hesitant, wrong number, or brief/uncertain reply.`;

    // Construct history messages ensuring it alternates correctly and starts with user
    const contents = [];

    let historyToUse = [...conversationHistory].slice(-12);
    while (historyToUse.length > 0 && historyToUse[0].role !== 'user') {
      historyToUse.shift();
    }

    for (const msg of historyToUse) {
      const cleanHistText = String(msg.text || '')
        .replace(/^\[Voice Message\]\s+https?:\/\/\S+/i, '[Voice Message]')
        .replace(/^\[Audio\]\s+\S+/i, '[Audio Message]')
        .replace(/^\[Image\]\s+\S+/i, '[Image sent]');
      contents.push({ role: msg.role === 'user' ? 'user' : 'model', parts: [{ text: cleanHistText }] });
    }

    const finalParts = [];
    if (audioData) {
      finalParts.push({
        text: "The customer sent a WhatsApp voice message. Listen closely to what they say (it may be in Malayalam, English, Hindi, or Tamil). IMPORTANT: If they speak Malayalam or ask you to tell/explain in Malayalam, set detected_language to 'Malayalam' and write your entire reply in pure Kerala Malayalam Unicode script (മലയാളം letters like 'തീർച്ചയായും...'), NOT Manglish. NEVER mix Devanagari/Hindi characters into Malayalam."
      });
      finalParts.push({
        inlineData: {
          mimeType: audioData.mimeType,
          data: audioData.base64
        }
      });
    } else if (imageData && imageData.base64 && imageData.mimeType) {
      finalParts.push({
        text: `The customer sent this image on WhatsApp (${incomingMessage || 'no caption'}). TODAY'S CURRENT DATE & TIME (IST) IS: ${nowIst}.${qrSentIst ? ` Our Payment QR Code was sent at: ${qrSentIst}.` : ''}

Inspect EVERY detail if this is a UPI / GPay / PhonePe / Paytm / bank payment screenshot:
1. DATE & TIME CHECK (CRITICAL): Read the exact transaction date & time shown on the screenshot (extract into \`payment_date_text\`). Compare it against TODAY (${nowIst})${qrSentIst ? ` and when QR was sent (${qrSentIst})` : ''}. If the transaction is from an earlier date (e.g. yesterday, days ago, or before the QR code was sent) -> IT IS EXPIRED / OLD: set \`payment_verified=false\`, do NOT count it as a partial payment or tell them to pay only a balance! Reject clearly citing the old date on the screenshot.
2. RECEIVER & UPI ID CHECK: Must match payee name and UPI ID configured in ACTIVE BUSINESS & PRODUCT KNOWLEDGE (e.g. Sreenath C / ....66-2@okicici).
3. AMOUNT CHECK: Must match the exact required package price (extract amount into \`payment_amount\`).
4. STATUS & AUTHENTICITY CHECK: Must show Completed / Paid / Successful (NOT Failed/Pending), MUST show a real UPI Reference Number & Transaction ID (extract into \`payment_utr\`), and must show no signs of cropped/edited/tampered text or missing fields.
5. Note: Screenshot inspection checks visual details only (final bank settlement is confirmed by the owner's bank/GPay notification). Set \`payment_verified=true\` ONLY if ALL 4 checks above pass cleanly; otherwise \`payment_verified=false\` (or \`null\` if unrelated to payment).`
      });
      finalParts.push({
        inlineData: {
          mimeType: imageData.mimeType,
          data: imageData.base64
        }
      });
    } else {
      finalParts.push({ text: incomingMessage });
    }
    contents.push({ role: 'user', parts: finalParts });

    const responseSchema = {
      type: "OBJECT",
      properties: {
        detected_language: {
          type: "STRING",
          description: "Exact language/script used by the customer: e.g. 'Malayalam', 'Manglish', 'English', 'Hindi', 'Tamil'."
        },
        response_text: {
          type: "STRING",
          description: "The natural, human Senior Sales Executive reply strictly written in detected_language to send on WhatsApp (no emojis)."
        },
        lead_data: {
          type: "OBJECT",
          properties: {
            customer_name: { type: "STRING", nullable: true },
            company_name: { type: "STRING", nullable: true },
            business_type: { type: "STRING", nullable: true },
            service_required: { type: "STRING", nullable: true },
            requirements: { type: "STRING", nullable: true },
            contact_phone: { type: "STRING", nullable: true },
            email: { type: "STRING", nullable: true },
            budget: { type: "STRING", nullable: true },
            timeline: { type: "STRING", nullable: true },
            urgency: { type: "STRING", enum: ["HIGH", "MEDIUM", "LOW", "UNKNOWN"] },
            lead_score: { type: "INTEGER", description: "Numeric purchase-intent score from 0 to 100. 75-100 = HIGH, 45-74 = MEDIUM, 0-44 = LOW." },
            score_tier: { type: "STRING", enum: ["HIGH", "MEDIUM", "LOW"] },
            human_needed: { type: "BOOLEAN", description: "True if customer asks for a human/call, has a HIGH score (75+) ready-to-buy signal, just sent a verified payment, shared onboarding details, needs management approval, or asks for details missing from the knowledge base." },
            send_sample_photos: { type: "BOOLEAN", description: "True ONLY if the customer explicitly asks for photos/poster/brochure/samples OR shows buying interest (lead_score >= 75). Do NOT set true for casual greetings." },
            send_payment_qr: { type: "BOOLEAN", description: "True ONLY when the customer explicitly says they are ready to pay/buy right now OR asks for the QR code / UPI / payment details. NEVER set true during early questions or casual browsing." },
            payment_verified: { type: "BOOLEAN", nullable: true, description: "True ONLY if customer sent a genuine completed UPI/bank payment screenshot dated TODAY matching exact required amount, receiver/UPI ID, and valid UTR; false if old date, wrong amount, wrong UPI, pending/failed, or tampered; null if not a payment image." },
            payment_utr: { type: "STRING", nullable: true, description: "Always extract the UPI Reference Number or Transaction ID if visible on ANY payment screenshot (valid or invalid)." },
            payment_date_text: { type: "STRING", nullable: true, description: "Exact transaction date and time text visible on the payment screenshot, if any." },
            payment_amount: { type: "STRING", nullable: true, description: "Exact payment amount text visible on the payment screenshot, if any." }
          },
          required: ["urgency", "lead_score", "score_tier", "human_needed"]
        }
      },
      required: ["detected_language", "response_text", "lead_data"]
    };

    if (!isGeminiConfigured()) {
      console.warn('[WhatsApp] GEMINI_API_KEY is not configured in .env. Skipping AI response.');
      return { response_text: "", lead_data: {} };
    }

    let retries = 4;
    const retryDelays = [1200, 2500, 4500];
    let attempt = 0;
    let lastErrStr = '';
    while (retries > 0) {
      const modelName = getGeminiModel();
      const useRelaxedJson = attempt === 2; // Drop strict responseSchema if earlier structured calls came back empty/invalid
      const usePlainTextFallback = attempt >= 3; // Final self-healing recovery: plain-text answer so customer is never ignored
      try {
        const ai = getGeminiClient();

        if (usePlainTextFallback) {
          console.warn(`[WhatsApp] Attempting plain-text AI recovery reply (attempt ${attempt + 1})...`);
          const fallbackRes = await ai.models.generateContent({
            model: modelName,
            contents: [
              ...contents,
              {
                role: 'user',
                parts: [{
                  text: 'Reply directly to the customer\'s last message above as a natural human sales executive on WhatsApp (1 to 3 short sentences, match the customer\'s language/script, no JSON, no emojis, no markdown).'
                }]
              }
            ],
            config: {
              systemInstruction: systemInstruction,
              temperature: 0.4,
              maxOutputTokens: 600
            }
          });
          const plainText = extractGeminiText(fallbackRes);
          if (!plainText) {
            throw new Error(`Plain-text recovery returned empty response (${describeGeminiEmptyResponse(fallbackRes)})`);
          }
          const cleanedPlain = await enforceCleanScriptReply({
            ai,
            modelName,
            text: plainText,
            detectedLanguage: detectSimpleScriptHint(incomingMessage),
            incomingMessage,
            hasAudio: Boolean(audioData)
          });
          console.log('[WhatsApp] Plain-text AI recovery succeeded!');
          return {
            detected_language: detectSimpleScriptHint(incomingMessage),
            response_text: cleanedPlain,
            lead_data: {
              urgency: 'MEDIUM',
              lead_score: 55,
              score_tier: 'MEDIUM',
              human_needed: false
            }
          };
        }

        const genConfig = {
          systemInstruction: systemInstruction,
          temperature: useRelaxedJson ? 0.4 : 0.35,
          maxOutputTokens: useRelaxedJson ? 1024 : 900,
          responseMimeType: "application/json",
          ...(useRelaxedJson ? {} : { responseSchema: responseSchema })
        };

        const response = await ai.models.generateContent({
          model: modelName,
          contents: contents,
          config: genConfig
        });

        const jsonOutput = parseGeminiJsonSafe(response);
        if (!jsonOutput || typeof jsonOutput.response_text !== 'string' || !jsonOutput.response_text.trim()) {
          throw new Error(`Gemini JSON missing response_text (${describeGeminiEmptyResponse(response)})`);
        }

        jsonOutput.response_text = await enforceCleanScriptReply({
          ai,
          modelName,
          text: jsonOutput.response_text,
          detectedLanguage: jsonOutput.detected_language,
          incomingMessage,
          hasAudio: Boolean(audioData)
        });
        return jsonOutput;
      } catch (error) {
        if (!isGeminiConfigured()) {
          console.warn('[WhatsApp] GEMINI_API_KEY removed during request. Stopping retries.');
          return { response_text: "", lead_data: {} };
        }
        const errStr = error.message || String(error);
        lastErrStr = errStr;
        console.error(`[WhatsApp] Gemini API Error (attempt ${attempt + 1}, retries left: ${retries - 1}):`, errStr);
        retries--;
        if (retries === 0) {
          console.error('[WhatsApp] Gemini API failed after all retries and plain-text recovery.');
          sendSystemAlert({
            category: 'AI',
            title: 'WhatsApp Gemini AI Failed After Retries',
            message: lastErrStr,
            details: `Model: ${modelName}\nCustomer msg: ${String(incomingMessage || '').slice(0, 180)}`
          }).catch(() => {});
          return {
            response_text: "",
            lead_data: {}
          };
        }
        const isContentBlock = /PROHIBITED_CONTENT|blockReason=(?!NONE)|finishReason=SAFETY/i.test(errStr);
        if (isContentBlock && !usePlainTextFallback) {
          console.warn('[WhatsApp] Gemini filter blocked structured call; jumping straight to plain-text recovery...');
          attempt = 3;
          retries = 1;
          continue;
        }
        const isRateLimit = errStr.includes('429') || errStr.toLowerCase().includes('quota') || errStr.toLowerCase().includes('rate');
        const waitMs = isRateLimit ? 8000 : (retryDelays[attempt] || 2500);
        attempt++;
        await new Promise(resolve => setTimeout(resolve, waitMs));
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

/**
 * Organic Discovery & Smart AI Profile Selector:
 * When a customer messages directly without clicking an ad and no AI training profile is assigned yet,
 * either chats casually to understand what they want OR selects the best matching AI training profile.
 */
async function classifyAndCasualDiscoveryReply(incomingMessage, allProfiles = [], conversationHistory = [], audioData = null, lead = null, imageData = null) {
  try {
    if (!isGeminiConfigured() || !Array.isArray(allProfiles) || allProfiles.length === 0) {
      return { selected_profile_id: null, confidence: 'LOW', detected_language: 'English', casual_response_text: '' };
    }

    const profilesSummary = allProfiles.map((p) => {
      const desc = String(p.description || '').trim();
      const snippet = String(p.instructions || '').replace(/\s+/g, ' ').slice(0, 420);
      return `- Profile ID: "${p.id}"\n  Name: ${p.name}\n  Brand: ${p.businessName || ''}\n  Focus: ${desc || 'N/A'}\n  Summary: ${snippet}`;
    }).join('\n\n');

    const cleanName = (lead?.customer_name && !/^(unknown|whatsapp customer|customer|user)/i.test(lead.customer_name))
      ? String(lead.customer_name).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim()
      : '';

    const systemInstruction = `You are a warm, smart human receptionist & sales coordinator on WhatsApp helping match customers to the right product/service team.

AVAILABLE AI TRAINING PROFILES IN OUR COMPANY:
${profilesSummary}

YOUR JOB ON THIS MESSAGE:
1. Detect the customer's exact language/script in \`detected_language\` (e.g. "Malayalam", "Manglish", "English", "Hindi", "Tamil").
2. Read the customer's message and conversation history carefully:
   - IF the customer shows interest in or asks about ANY product, service, pricing, demo, or topic covered by one of our profiles -> set \`selected_profile_id\` to that EXACT Profile ID (one of: ${allProfiles.map(p => `"${p.id}"`).join(', ')}) and \`confidence\` to "HIGH" or "MEDIUM". (You can leave \`casual_response_text\` short or empty because the full trained specialist profile will immediately generate the detailed reply.)
   - IF the customer has NOT made clear what they want yet (e.g. casual greeting, small talk, "who is this?", "sughamano?", or asking broadly "what all services do you have?") -> set \`selected_profile_id\` to null and \`confidence\` to "LOW", and write \`casual_response_text\`:
     * Be friendly, natural, casual human text (1 to 2 short sentences max, NO emojis).
     * Reply strictly in \`detected_language\` (Malayalam script for Malayalam, Manglish for Manglish, English for English, etc.).
     * If they simply ask what services/products we offer, briefly mention our main offerings in 1 natural sentence and ask which one they are looking for!
     * Customer name if known: ${cleanName || 'not provided yet'}.`;

    const contents = [];
    let historyToUse = [...conversationHistory].slice(-8);
    while (historyToUse.length > 0 && historyToUse[0].role !== 'user') {
      historyToUse.shift();
    }
    for (const msg of historyToUse) {
      const cleanHistText = String(msg.text || '')
        .replace(/^\[Voice Message\]\s+https?:\/\/\S+/i, '[Voice Message]')
        .replace(/^\[Audio\]\s+\S+/i, '[Audio Message]')
        .replace(/^\[Image\]\s+\S+/i, '[Image sent]');
      contents.push({ role: msg.role === 'user' ? 'user' : 'model', parts: [{ text: cleanHistText }] });
    }

    const finalParts = [];
    if (audioData) {
      finalParts.push({ text: 'Customer sent a voice message. Understand what they want, pick selected_profile_id if clear, otherwise reply casually in their exact language. If they speak Malayalam or ask for Malayalam, use pure Kerala Malayalam Unicode script (മലയാളം), NOT Manglish or Devanagari.' });
      finalParts.push({ inlineData: { mimeType: audioData.mimeType, data: audioData.base64 } });
    } else if (imageData && imageData.base64 && imageData.mimeType) {
      finalParts.push({ text: `Customer sent an image (${incomingMessage || ''}). Understand which product/profile it relates to (or if it is a payment screenshot/poster) and pick selected_profile_id if clear.` });
      finalParts.push({ inlineData: { mimeType: imageData.mimeType, data: imageData.base64 } });
    } else {
      finalParts.push({ text: incomingMessage });
    }
    contents.push({ role: 'user', parts: finalParts });

    const schema = {
      type: 'OBJECT',
      properties: {
        detected_language: { type: 'STRING' },
        selected_profile_id: { type: 'STRING', nullable: true },
        confidence: { type: 'STRING', enum: ['HIGH', 'MEDIUM', 'LOW'] },
        casual_response_text: { type: 'STRING' }
      },
      required: ['detected_language', 'confidence', 'casual_response_text']
    };

    const ai = getGeminiClient();
    const modelName = getGeminiModel();
    let parsed = null;
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          systemInstruction,
          temperature: 0.3,
          maxOutputTokens: 450,
          responseMimeType: 'application/json',
          responseSchema: schema
        }
      });
      parsed = parseGeminiJsonSafe(response);
    } catch (firstErr) {
      console.warn('[WhatsApp Discovery] Retrying classifier without strict schema:', firstErr.message);
      const retryRes = await ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          systemInstruction,
          temperature: 0.35,
          maxOutputTokens: 600,
          responseMimeType: 'application/json'
        }
      });
      parsed = parseGeminiJsonSafe(retryRes);
    }

    const validIds = new Set(allProfiles.map(p => p.id));
    const matchedId = (parsed?.selected_profile_id && validIds.has(parsed.selected_profile_id))
      ? parsed.selected_profile_id
      : null;

    let casualText = parsed?.casual_response_text || '';
    if (!matchedId && casualText) {
      casualText = await enforceCleanScriptReply({
        ai,
        modelName,
        text: casualText,
        detectedLanguage: parsed?.detected_language,
        incomingMessage,
        hasAudio: Boolean(audioData)
      });
    }

    return {
      detected_language: parsed?.detected_language || 'English',
      selected_profile_id: matchedId,
      confidence: parsed?.confidence || 'LOW',
      casual_response_text: casualText
    };
  } catch (err) {
    console.warn('[WhatsApp Discovery] Classifier warning:', err.message);
    return { selected_profile_id: null, confidence: 'LOW', detected_language: 'English', casual_response_text: '' };
  }
}

async function enforceCleanScriptReply({ ai, modelName, text, detectedLanguage, incomingMessage, hasAudio }) {
  const raw = String(text || '').trim();
  if (!raw) return raw;

  const langLower = String(detectedLanguage || '').trim().toLowerCase();
  const explicitMalayalamReq =
    /\b(in\s+malayalam|tell\s+(?:me\s+)?(?:in\s+)?malayalam|speak\s+malayalam|malayalam\s+(?:il|lo|la|paray\w*)|malayalathil\w*)\b/i.test(incomingMessage || '') ||
    /മലയാളത്തിൽ/.test(incomingMessage || '');
  const wantsManglishExplicitly = /\b(manglish|english\s+letters)\b/i.test(incomingMessage || '');

  const hasMalayalamChars = /[\u0D00-\u0D7F]/.test(raw);
  const hasDevanagariChars = /[\u0900-\u097F]/.test(raw);
  const isHindiReply = /hindi|marathi|sanskrit|nepali/.test(langLower);

  // Voice notes in Malayalam or explicit Malayalam requests should always be in Malayalam script (not Manglish!)
  const wantsMalayalamScript = !wantsManglishExplicitly && (
    explicitMalayalamReq ||
    (langLower === 'malayalam') ||
    (hasAudio && langLower === 'manglish')
  );

  const needsRewrite =
    (wantsMalayalamScript && (!hasMalayalamChars || hasDevanagariChars)) ||
    (!isHindiReply && hasDevanagariChars);

  if (!needsRewrite) return raw;

  try {
    const modePrompt = wantsMalayalamScript
      ? `Rewrite this exact WhatsApp message cleanly in natural everyday Kerala Malayalam script (pure മലയാളം Unicode characters). Keep numbers, ₹ prices, and product/tech terms like WhatsApp, Meta Ads, CRM, AI, QR code clear, do NOT use Manglish transliteration for Malayalam sentences, do NOT add emojis, and NEVER output any Hindi/Devanagari characters:\n\n${raw}`
      : `Remove or fix any accidental Hindi/Devanagari script characters in this reply while keeping the exact meaning, prices, and tone unchanged (no emojis):\n\n${raw}`;

    const fixRes = await ai.models.generateContent({
      model: modelName,
      contents: [{ role: 'user', parts: [{ text: modePrompt }] }],
      config: { temperature: 0.2, maxOutputTokens: 350 }
    });
    const fixed = String(fixRes.text || '').trim();
    return fixed || raw;
  } catch (rewriteErr) {
    return raw.replace(/[\u0900-\u097F]+/g, '').trim() || raw;
  }
}

function extractGeminiText(response) {
  if (!response) return '';
  if (typeof response.text === 'string' && response.text.trim()) {
    return response.text.trim();
  }
  const parts = response.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const joined = parts
      .filter(p => p && !p.thought && typeof p.text === 'string')
      .map(p => p.text)
      .join('')
      .trim();
    if (joined) return joined;
  }
  return '';
}

function describeGeminiEmptyResponse(response) {
  if (!response) return 'no response object';
  const finishReason = response.candidates?.[0]?.finishReason || 'UNKNOWN';
  const blockReason = response.promptFeedback?.blockReason || 'NONE';
  const candidateCount = Array.isArray(response.candidates) ? response.candidates.length : 0;
  const outputTokens = response.usageMetadata?.candidatesTokenCount ?? 0;
  return `finishReason=${finishReason}, blockReason=${blockReason}, candidates=${candidateCount}, outputTokens=${outputTokens}`;
}

function parseGeminiJsonSafe(response) {
  const raw = extractGeminiText(response);
  if (!raw) {
    throw new Error(`Gemini returned empty text (${describeGeminiEmptyResponse(response)})`);
  }
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch (directErr) {
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(`Invalid JSON from Gemini (${describeGeminiEmptyResponse(response)}): ${stripped.slice(0, 140)}`);
  }
}

function detectSimpleScriptHint(text) {
  const s = String(text || '');
  if (/[\u0D00-\u0D7F]/.test(s)) return 'Malayalam';
  if (/[\u0900-\u097F]/.test(s)) return 'Hindi';
  if (/[\u0B80-\u0BFF]/.test(s)) return 'Tamil';
  return 'Manglish';
}

module.exports = {
  generateWhatsAppResponse,
  classifyAndCasualDiscoveryReply,
  SENIOR_SALES_EXECUTIVE_CORE_PROMPT,
  extractGeminiText,
  parseGeminiJsonSafe
};
