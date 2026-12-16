const axios = require('axios');
const envManager = require('../config/env-manager');

/**
 * Converts text to speech using Fish Audio API.
 * 
 * @param {string} text - The text to synthesize.
 * @returns {Promise<Buffer>} - The generated audio buffer.
 */
async function textToSpeech(text) {
  const apiKey = envManager.getEnv('FISH_AUDIO_API_KEY');
  const voiceId = envManager.getEnv('FISH_AUDIO_VOICE_ID');
  if (!apiKey) {
    throw new Error('FISH_AUDIO_API_KEY is missing from .env.');
  }
  if (!voiceId) {
    throw new Error('FISH_AUDIO_VOICE_ID is missing from .env.');
  }
  if (!text || text.trim() === '') {
    throw new Error('Text is empty.');
  }

  try {
    const response = await axios.post(
      'https://api.fish.audio/v1/tts',
      {
        text: text,
        reference_id: voiceId,
        format: "mp3",
        mp3_bitrate: 64, // Reduce bitrate for phone calls
        latency: "normal"
      },
      {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        responseType: 'arraybuffer' // Request binary audio response
      }
    );

    return Buffer.from(response.data);
  } catch (error) {
    console.error('Fish Audio TTS Error:', error.response?.data?.toString() || error.message);
    throw new Error('Failed to generate audio with Fish Audio TTS.');
  }
}

module.exports = {
  textToSpeech
};
