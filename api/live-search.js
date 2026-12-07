/**
 * Vercel Serverless Function: ค้นหาข้อมูลราคาและลิงก์สินค้าจริงจากหน้าเว็บสาธารณะ
 * (ไม่ต้องใช้ Google Search Grounding ของ Gemini จึงไม่ติดโควตา 429 และใช้งานฟรี 100%)
 */

export const config = {
  maxDuration: 30
};

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchTextTimeout(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
      },
      signal: controller.signal
    });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchDuckDuckGo(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const html = await fetchTextTimeout(url, 5000);
  if (!html) return [];

  const links = [];
  const linkRegex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRegex.exec(html)) !== null) {
    let href = m[1];
    const uddg = href.match(/uddg=([^&]+)/);
    if (uddg) {
      try {
        href = decodeURIComponent(uddg[1]);
      } catch {
        // keep original href
      }
    }
    links.push({ title: decodeHtmlEntities(m[2]), url: href });
  }

  const snippets = [];
  const snipRegex = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = snipRegex.exec(html)) !== null) {
    snippets.push(decodeHtmlEntities(m[1]));
  }

  return links.slice(0, 10).map((item, idx) => ({
    title: item.title,
    url: item.url,
    snippet: snippets[idx] || ''
  }));
}

function extractJsonLdPrices(html, fallbackTitle, url, storeCode) {
  const results = [];
  const ldRegex = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = ldRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of items) {
        const offers = obj?.offers;
        const priceVal = Array.isArray(offers)
          ? offers[0]?.price || offers[0]?.lowPrice
          : offers?.price || offers?.lowPrice;
        const priceNum = Number(priceVal);
        if (priceNum > 0) {
          results.push({
            store_code: storeCode,
            title: obj.name || fallbackTitle,
            price: priceNum,
            url
          });
        }
      }
    } catch {
      // ignore invalid JSON-LD block
    }
  }
  return results;
}

function detectStoreCodeFromUrl(url) {
  const u = (url || '').toLowerCase();
  if (u.includes('makro.pro')) return 'makro';
  if (u.includes('lotuss.com')) return 'lotuss';
  if (u.includes('bigc.co.th')) return 'bigc';
  if (u.includes('tops.co.th')) return 'tops';
  if (u.includes('7eleven.co.th') || u.includes('allonline')) return 'seven';
  if (u.includes('shopee.co.th')) return 'shopee';
  if (u.includes('lazada.co.th')) return 'lazada';
  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const guardHeader = req.headers['x-shop-guard'];
  const host = req.headers.host || '';
  const origin = req.headers.origin || req.headers.referer || '';
  if (guardHeader !== 'free-tier-only' || (origin && host && !origin.includes(host))) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const query = String(body.query || '').trim();
    const storeCodes = Array.isArray(body.storeCodes) ? body.storeCodes : [];
    if (!query) {
      return res.status(400).json({ error: 'Missing query' });
    }

    const wantMakro = storeCodes.length === 0 || storeCodes.includes('makro');
    const wantTops = storeCodes.length === 0 || storeCodes.includes('tops');

    // ค้นหาหน้าสินค้าจริงและราคาจากเว็บสาธารณะแบบขนาน (ใช้เวลา ~1.5-2.5 วินาที)
    const [storeResults, priceSnippets, topsHtml] = await Promise.all([
      searchDuckDuckGo(`${query} makro.pro lotuss.com bigc.co.th tops.co.th`),
      searchDuckDuckGo(`${query} ราคา บาท แม็คโคร โลตัส บิ๊กซี ท็อปส์ เซเว่น`),
      wantTops
        ? fetchTextTimeout(`https://www.tops.co.th/th/search/${encodeURIComponent(query)}`, 4500)
        : Promise.resolve('')
    ]);

    const allWebItems = [...storeResults, ...priceSnippets];
    const directProductUrls = {};
    const makroProductCandidates = [];

    for (const item of allWebItems) {
      const code = detectStoreCodeFromUrl(item.url);
      if (code && !directProductUrls[code]) {
        directProductUrls[code] = item.url;
      }
      if (
        wantMakro &&
        code === 'makro' &&
        item.url.includes('/p/') &&
        !makroProductCandidates.some((x) => x.url === item.url)
      ) {
        makroProductCandidates.push(item);
      }
    }

    const directPrices = [];

    // ดึงราคาจริงจาก Schema.org JSON-LD ของ Makro PRO สูงสุด 2 รายการ (เช่น ขวดเดี่ยว + ยกลัง)
    if (makroProductCandidates.length > 0) {
      const makroPages = await Promise.all(
        makroProductCandidates.slice(0, 2).map(async (item) => {
          const html = await fetchTextTimeout(item.url, 4000);
          return html ? extractJsonLdPrices(html, item.title, item.url, 'makro') : [];
        })
      );
      for (const arr of makroPages) {
        directPrices.push(...arr);
      }
    }

    // ดึงราคาจริงจาก Tops Online HTML ถ้ามี
    if (topsHtml) {
      const topsJsonLd = extractJsonLdPrices(
        topsHtml,
        query,
        `https://www.tops.co.th/th/search/${encodeURIComponent(query)}`,
        'tops'
      );
      directPrices.push(...topsJsonLd.slice(0, 2));
    }

    // คัดเฉพาะ snippet ที่มีประโยชน์ส่งให้ AI สกัดข้อมูล
    const uniqueSnippets = [];
    const seenUrls = new Set();
    for (const item of allWebItems) {
      if (!item.url || seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      uniqueSnippets.push({
        store_hint: detectStoreCodeFromUrl(item.url) || 'web',
        title: item.title.slice(0, 110),
        snippet: item.snippet.slice(0, 180),
        url: item.url
      });
      if (uniqueSnippets.length >= 12) break;
    }

    return res.status(200).json({
      directPrices,
      webSnippets: uniqueSnippets,
      directProductUrls
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Live search failed' });
  }
}
