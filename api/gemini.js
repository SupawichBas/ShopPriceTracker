/**
 * Vercel Serverless Function: ซ่อน GEMINI_API_KEY ไว้ฝั่งเซิร์ฟเวอร์
 * ทำให้คนในบ้านเปิดเว็บปุ๊บ ถ่ายรูปและสแกนค้นราคาทุกห้างได้ทันทีโดยไม่ต้องกรอกคีย์เอง
 * และคีย์ไม่หลุดไปที่เบราว์เซอร์หรือ GitHub
 */

const PRIMARY_MODEL = 'gemini-3.8-flash';
let cachedModernModels = null;

async function getModernCandidateModels(apiKey) {
  if (cachedModernModels && cachedModernModels.length > 0) return cachedModernModels;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    );
    if (!res.ok) return [PRIMARY_MODEL];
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

    valid.sort((a, b) => {
      const score = (name) => {
        if (name === PRIMARY_MODEL) return 100;
        if (name.includes('3.8') && name.includes('flash-lite')) return 95;
        if (name.includes('3.8') && name.includes('flash')) return 90;
        if (name.includes('flash-lite')) return 85;
        if (name.includes('flash')) return 80;
        return 50;
      };
      return score(b) - score(a);
    });

    cachedModernModels = valid.length > 0 ? valid.slice(0, 5) : [PRIMARY_MODEL];
    return cachedModernModels;
  } catch {
    return [PRIMARY_MODEL];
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
      error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Environment Variables ของเซิร์ฟเวอร์ (Vercel หรือไฟล์ .env)'
    });
  }

  try {
    const parsedReq = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const bodyPayload = parsedReq.bodyPayload;
    if (!bodyPayload || !bodyPayload.contents) {
      return res.status(400).json({ error: 'รูปแบบคำขอไม่ถูกต้อง (missing bodyPayload)' });
    }

    const candidates = await getModernCandidateModels(apiKey);
    let lastStatus = 500;
    let lastErrText = '';

    for (let round = 0; round < 2; round++) {
      for (const modelName of candidates) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const upstream = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload)
        });

        if (upstream.ok) {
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

        if (lastStatus === 400) {
          return res.status(400).json({
            error: `Gemini (${modelName}) 400: ${lastErrText.slice(0, 200)}`
          });
        }

        await new Promise((r) => setTimeout(r, 800));
      }
    }

    return res.status(lastStatus).json({
      error:
        lastStatus === 503
          ? 'เซิร์ฟเวอร์ AI มีผู้ใช้งานหนาแน่นชั่วคราว (503) กรุณาลองใหม่อีกครั้งในอีกสักครู่ครับ'
          : `Gemini ตอบกลับ ${lastStatus}: ${lastErrText.slice(0, 200)}`
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
