import { ALLOWED_MODELS } from './lib/gemini.mjs';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    serverKeyConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    models: ALLOWED_MODELS,
    neuralTtsAvailable: true
  });
}
