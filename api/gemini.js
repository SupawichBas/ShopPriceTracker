/**
 * Vercel Serverless Function: ซ่อน GEMINI_API_KEY ไว้ฝั่งเซิร์ฟเวอร์
 * ปรับแต่งป้องกัน 504 Timeout:
 * - ตั้ง maxDuration = 60 วินาที
 * - จำกัดเวลาต่อ 1 โมเดลด้วย AbortController เพื่อไม่ให้ค้างรอโมเดลที่คนใช้เยอะจนติด 504
 * - จัดลำดับรุ่นความเร็วสูง (flash-lite -> flash) และจำรุ่นที่ตอบไวสุดไว้ใช้ทันทีในรอบถัดไป
 */

export const config = {
  maxDuration: 60
};

const FALLBACK_MODELS = ['gemini-3.8-flash-lite', 'gemini-3.8-flash', 'gemini-flash-lite-latest'];
let cachedModernModels = null;
let lastWorkingModel = null;

async function fetchWithTimeout(url, options = {}, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function getModernCandidateModels(apiKey) {
  if (cachedModernModels && cachedModernModels.length > 0) {
    if (lastWorkingModel && cachedModernModels.includes(lastWorkingModel)) {
      return [lastWorkingModel, ...cachedModernModels.filter((m) => m !== lastWorkingModel)];
    }
    return cachedModernModels;
  }

  try {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      {},
      3000
    );
    if (!res.ok) return FALLBACK_MODELS;
    const data = await res.json();
    const valid = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter(
        (n) =>
          n.startsWith('gemini-') &&
          !n.includes('1.0') &&
          !n.includes('1.5') &&
          !n.includes('2.0') &&
          !n.includes('2.5') &&
          !n.includes('tts') &&
          !n.includes('image') &&
          !n.includes('robotics') &&
          !n.includes('computer-use') &&
          !n.includes('thinking')
      );

    // เน้นรุ่น flash-lite ขึ้นก่อนเพื่อความเร็วสูง (1.5-4 วินาที) และลดโอกาสติดคิว 503/504
    valid.sort((a, b) => {
      const score = (name) => {
        if (name.includes('3.8') && name.includes('flash-lite')) return 100;
        if (name.includes('flash-lite')) return 95;
        if (name === 'gemini-3.8-flash') return 90;
        if (name.includes('3.8') && name.includes('flash')) return 85;
        if (name.includes('flash')) return 80;
        return 50;
      };
      return score(b) - score(a);
    });

    cachedModernModels = valid.length > 0 ? valid.slice(0, 3) : FALLBACK_MODELS;
    return cachedModernModels;
  } catch {
    return FALLBACK_MODELS;
  }
}

export default async function handler(req, res) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (req.method === 'GET') {
    return res.status(200).json({ configured: Boolean(apiKey) });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!apiKey) {
    return res.status(503).json({
      error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Environment Variables ของเซิร์ฟเวอร์'
    });
  }

  try {
    const parsedReq = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const bodyPayload = parsedReq.bodyPayload;
    if (!bodyPayload || !bodyPayload.contents) {
      return res.status(400).json({ error: 'รูปแบบคำขอไม่ถูกต้อง (missing bodyPayload)' });
    }

    const hasSearchTool = Array.isArray(bodyPayload.tools) && bodyPayload.tools.length > 0;
    const perAttemptTimeoutMs = hasSearchTool ? 12000 : 8000;

    const candidates = await getModernCandidateModels(apiKey);
    let lastStatus = 503;
    let lastErrText = '';

    for (const modelName of candidates) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
      try {
        const upstream = await fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload)
          },
          perAttemptTimeoutMs
        );

        if (upstream.ok) {
          lastWorkingModel = modelName;
          const data = await upstream.json();
          return res.status(200).json(data);
        }

        lastStatus = upstream.status;
        lastErrText = await upstream.text();

        if (lastStatus === 400 && lastErrText.includes('API_KEY_INVALID')) {
          return res.status(401).json({
            error: 'ค่า GEMINI_API_KEY ที่ตั้งไว้ในเซิร์ฟเวอร์ไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง'
          });
        }

        // กรณีโมเดลบางรุ่นไม่รองรับ google_search tool ให้สลับไปลองรุ่นถัดไปในลิสต์ก่อน
        if (lastStatus === 400 && hasSearchTool) {
          continue;
        }

        if (lastStatus === 400) {
          return res.status(400).json({
            error: `Gemini (${modelName}) 400: ${lastErrText.slice(0, 200)}`
          });
        }
      } catch (fetchErr) {
        // กรณีหมดเวลาต่อรอบ (AbortError) ให้สลับไปรุ่นสำรองทันที ไม่รอจนติด 504
        lastStatus = 504;
        lastErrText = fetchErr.message || 'Upstream timeout';
      }

      await new Promise((r) => setTimeout(r, 250));
    }

    return res.status(lastStatus).json({
      error:
        lastStatus === 503 || lastStatus === 504
          ? 'เซิร์ฟเวอร์ AI ใช้เวลาตอบนานเกินไปชั่วคราว กรุณากดลองใหม่อีกครั้งครับ'
          : `Gemini ตอบกลับ ${lastStatus}: ${lastErrText.slice(0, 180)}`
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
