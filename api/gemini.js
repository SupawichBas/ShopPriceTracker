/**
 * Vercel Serverless Function: ซ่อน GEMINI_API_KEY + รั้วป้องกันไม่ให้เสียเงิน (Zero-Cost Guardrails)
 * 1. บล็อกบอทภายนอกด้วย Origin Check และ Custom Header (X-Shop-Guard)
 * 2. จำกัดจำนวนคำขอต่อนาทีและต่อวันไม่ให้เกินเพดาน Free Tier เด็ดขาด
 * 3. บังคับใช้เฉพาะโมเดลตระกูล flash-lite / flash เท่านั้น (ห้ามเรียกโมเดล pro หรือรุ่นราคาสูง)
 * 4. จำกัดขนาดไฟล์ภาพและจำกัด maxOutputTokens สูงสุดไม่เกิน 700 tokens ต่อคำขอ
 */

export const config = {
  maxDuration: 60
};

const FALLBACK_FAST_MODELS = ['gemini-3.8-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const FALLBACK_SEARCH_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.8-flash-lite'];
const MAX_PAYLOAD_CHARS = 650000;
const MAX_CALLS_PER_MINUTE = 12;
const MAX_CALLS_PER_DAY = 160; // รองรับถ่ายรูปสแกนได้ประมาณ 80 ชิ้น/วัน ต่ำกว่าเพดานฟรีของ Google อย่างปลอดภัย

let cachedAllFlashModels = null;
let lastWorkingFastModel = null;
let lastWorkingSearchModel = null;

// ตัวนับจำกัดโควตาในหน่วยความจำของ Serverless Instance เพื่อกันการยิงรัวหรือบอท
const ipMinuteMap = new Map();
const ipDailyMap = new Map();

function checkRateAndDailyLimit(ip) {
  const now = Date.now();
  const dayKey = new Date(now + 7 * 3600 * 1000).toISOString().slice(0, 10); // เวลาไทย UTC+7

  // ตรวจโควตารายนาที (กันกดรัว)
  const recentTimestamps = (ipMinuteMap.get(ip) || []).filter((t) => now - t < 60000);
  if (recentTimestamps.length >= MAX_CALLS_PER_MINUTE) {
    return 'ใช้โควตาค้นหาต่อนาทีครบชั่วคราว กรุณารอสัก 30 วินาทีแล้วลองใหม่ครับ';
  }
  recentTimestamps.push(now);
  ipMinuteMap.set(ip, recentTimestamps);

  // ตรวจโควตารายวัน
  const dailyRec = ipDailyMap.get(ip);
  const currentCount = dailyRec && dailyRec.day === dayKey ? dailyRec.count : 0;
  if (currentCount >= MAX_CALLS_PER_DAY) {
    return 'ใช้โควตาค้นหาประจำวันนี้ครบแล้ว กรุณาลองใหม่อีกครั้งในวันพรุ่งนี้ครับ';
  }
  ipDailyMap.set(ip, { day: dayKey, count: currentCount + 1 });
  return null;
}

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

async function getModernCandidateModels(apiKey, hasSearchTool = false) {
  if (!cachedAllFlashModels) {
    try {
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        {},
        3000
      );
      if (res.ok) {
        const data = await res.json();
        // กฎเหล็กคุมงบ: อนุญาตเฉพาะรุ่นที่มีคำว่า flash เท่านั้น บล็อก pro / ultra / image / video ทั้งหมด!
        const valid = (data.models || [])
          .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map((m) => m.name.replace(/^models\//, ''))
          .filter(
            (n) =>
              n.startsWith('gemini-') &&
              n.includes('flash') &&
              !n.includes('pro') &&
              !n.includes('ultra') &&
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
        if (valid.length > 0) {
          cachedAllFlashModels = valid;
        }
      }
    } catch {
      // ใช้รายการสำรองด้านล่าง
    }
  }

  const pool =
    cachedAllFlashModels && cachedAllFlashModels.length > 0
      ? [...cachedAllFlashModels]
      : hasSearchTool
        ? [...FALLBACK_SEARCH_MODELS]
        : [...FALLBACK_FAST_MODELS];

  // แยกลำดับรุ่นตามงาน:
  // - งานค้นเว็บ (google_search): ให้ gemini-3.8-flash (รุ่นที่ไม่ใช่ lite) ขึ้นก่อนเพราะมีโควตา Google Search Grounding ฟรี
  // - งานอ่านรูป/จัดรูป JSON: ให้ flash-lite ขึ้นก่อนเพื่อความเร็วสูงสุด (1.5-3 วินาที)
  pool.sort((a, b) => {
    const score = (name) => {
      if (hasSearchTool) {
        if (name === 'gemini-3.8-flash') return 100;
        if (name.includes('3.8') && !name.includes('lite')) return 95;
        if (name === 'gemini-flash-latest') return 90;
        if (!name.includes('lite')) return 85;
        if (name.includes('3.8') && name.includes('lite')) return 70;
        return 60;
      }
      if (name.includes('3.8') && name.includes('flash-lite')) return 100;
      if (name.includes('flash-lite')) return 95;
      if (name === 'gemini-3.8-flash') return 90;
      return 80;
    };
    return score(b) - score(a);
  });

  const preferred = hasSearchTool ? lastWorkingSearchModel : lastWorkingFastModel;
  const topList = pool.slice(0, 4);
  if (preferred && topList.includes(preferred)) {
    return [preferred, ...topList.filter((m) => m !== preferred)];
  }
  return topList;
}

export default async function handler(req, res) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (req.method === 'GET') {
    return res.status(200).json({ configured: Boolean(apiKey), freeGuardActive: true });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // กั้นชั้นที่ 1: ป้องกันบอทหรือเว็บอื่นแอบยิง API ของเรา
  const guardHeader = req.headers['x-shop-guard'];
  const host = req.headers.host || '';
  const origin = req.headers.origin || req.headers.referer || '';
  if (guardHeader !== 'free-tier-only' || (origin && host && !origin.includes(host))) {
    return res.status(403).json({ error: 'ไม่อนุญาตการเข้าถึงจากภายนอก (Protected Free-Tier Endpoint)' });
  }

  if (!apiKey) {
    return res.status(503).json({
      error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Environment Variables ของเซิร์ฟเวอร์'
    });
  }

  // กั้นชั้นที่ 2: ตรวจจำกัดจำนวนครั้งต่อนาทีและต่อวัน
  const clientIp =
    (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || 'unknown';
  const limitError = checkRateAndDailyLimit(clientIp);
  if (limitError) {
    return res.status(429).json({ error: limitError });
  }

  try {
    const rawStr = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (rawStr.length > MAX_PAYLOAD_CHARS) {
      return res.status(413).json({ error: 'ไฟล์ภาพใหญ่เกินขีดจำกัดประหยัดโควตา กรุณาลองรูปใหม่ครับ' });
    }

    const parsedReq = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const bodyPayload = parsedReq.bodyPayload;
    if (!bodyPayload || !bodyPayload.contents) {
      return res.status(400).json({ error: 'รูปแบบคำขอไม่ถูกต้อง' });
    }

    // กั้นชั้นที่ 3: บังคับจำกัดจำนวน Output Tokens สูงสุดเสมอ
    bodyPayload.generationConfig = {
      ...(bodyPayload.generationConfig || {}),
      maxOutputTokens: Math.min(bodyPayload.generationConfig?.maxOutputTokens || 650, 700)
    };

    const hasSearchTool = Array.isArray(bodyPayload.tools) && bodyPayload.tools.length > 0;
    const perAttemptTimeoutMs = hasSearchTool ? 15000 : 8000;

    const candidates = await getModernCandidateModels(apiKey, hasSearchTool);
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
          if (hasSearchTool) {
            lastWorkingSearchModel = modelName;
          } else {
            lastWorkingFastModel = modelName;
          }
          const data = await upstream.json();
          return res.status(200).json(data);
        }

        lastStatus = upstream.status;
        lastErrText = await upstream.text();

        if (lastStatus === 400 && lastErrText.includes('API_KEY_INVALID')) {
          return res.status(401).json({
            error: 'ค่า GEMINI_API_KEY ที่ตั้งไว้ในเซิร์ฟเวอร์ไม่ถูกต้อง'
          });
        }

        // หากรุ่นนี้ติดโควตาฟรี (429) ให้ลองสลับไปใช้โควตาฟรีของรุ่น flash ตัวถัดไปในรายการก่อน
        if (lastStatus === 429) {
          continue;
        }

        if (lastStatus === 400 && hasSearchTool) {
          continue;
        }

        if (lastStatus === 400) {
          return res.status(400).json({
            error: `Gemini (${modelName}) 400: ${lastErrText.slice(0, 180)}`
          });
        }
      } catch (fetchErr) {
        lastStatus = 504;
        lastErrText = fetchErr.message || 'Upstream timeout';
      }

      await new Promise((r) => setTimeout(r, 200));
    }

    return res.status(lastStatus).json({
      error:
        lastStatus === 429
          ? 'โควตาค้นหาช่วงนาทีนี้เต็มชั่วคราว กรุณารอประมาณ 1 นาทีแล้วลองใหม่ครับ'
          : lastStatus === 503 || lastStatus === 504
            ? 'เซิร์ฟเวอร์ AI ใช้เวลาตอบนานเกินไปชั่วคราว กรุณากดลองใหม่อีกครั้งครับ'
            : `Gemini ตอบกลับ ${lastStatus}: ${lastErrText.slice(0, 180)}`
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
