/**
 * บริการหลักพร้อมระบบดักป้องกันไม่ให้เสียเงิน (Zero-Cost Protection):
 * 1. แคชผลลัพธ์ในเครื่อง 24 ชั่วโมง (ค้นซ้ำสินค้าเดิมในวันเดียวกัน ใช้ 0 โควตา / 0 บาท)
 * 2. จำกัดเพดานสแกนสูงสุด 80 ครั้ง/วัน/เครื่อง (ต่ำกว่าเพดานโควตาฟรีของ Google เสมอ)
 * 3. ป้องกันการกดปุ่มซ้ำรัว (Cooldown 2.5 วินาที)
 * 4. ส่ง Header เฉพาะแอป (X-Shop-Guard: free-tier-only) และล็อก maxOutputTokens
 */

const SELECTED_STORES_STORAGE_KEY = 'fsp_selected_stores_v1';
const DAILY_QUOTA_STORAGE_KEY = 'fsp_daily_free_quota_v1';
const PRICE_CACHE_STORAGE_KEY = 'fsp_price_cache_24h_v1';

export const DAILY_FREE_SCAN_LIMIT = 80;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 ชั่วโมง
const COOLDOWN_MS = 2500;
let lastActionTimestamp = 0;

export const SUPERMARKETS = [
  {
    code: 'makro',
    name: 'แม็คโคร (Makro)',
    shortName: 'แม็คโคร',
    isPhysicalChain: true,
    domainHint: 'makro.pro',
    sourceTitle: 'เว็บ Makro PRO',
    searchUrlTemplate: 'https://www.makro.pro/th/c/search?q={query}'
  },
  {
    code: 'lotuss',
    name: "โลตัส (Lotus's)",
    shortName: 'โลตัส',
    isPhysicalChain: true,
    domainHint: 'lotuss.com',
    sourceTitle: "เว็บ Lotus's Online",
    searchUrlTemplate: 'https://www.lotuss.com/th/search/{query}'
  },
  {
    code: 'bigc',
    name: 'บิ๊กซี (Big C)',
    shortName: 'บิ๊กซี',
    isPhysicalChain: true,
    domainHint: 'bigc.co.th',
    sourceTitle: 'เว็บ Big C Online',
    searchUrlTemplate: 'https://www.bigc.co.th/search?q={query}'
  },
  {
    code: 'tops',
    name: 'ท็อปส์ (Tops)',
    shortName: 'ท็อปส์',
    isPhysicalChain: true,
    domainHint: 'tops.co.th',
    sourceTitle: 'เว็บ Tops Online',
    searchUrlTemplate: 'https://www.tops.co.th/th/search/{query}'
  },
  {
    code: 'seven',
    name: 'เซเว่น (7-Eleven)',
    shortName: 'เซเว่น',
    isPhysicalChain: true,
    domainHint: '7eleven.co.th',
    sourceTitle: 'เว็บ ALL ONLINE / 7-Eleven',
    searchUrlTemplate: 'https://www.allonline.7eleven.co.th/search/?q={query}'
  },
  {
    code: 'shopee',
    name: 'Shopee Thailand',
    shortName: 'Shopee',
    isPhysicalChain: false,
    domainHint: 'shopee.co.th',
    sourceTitle: 'เว็บ Shopee',
    searchUrlTemplate: 'https://shopee.co.th/search?keyword={query}'
  },
  {
    code: 'lazada',
    name: 'Lazada Thailand',
    shortName: 'Lazada',
    isPhysicalChain: false,
    domainHint: 'lazada.co.th',
    sourceTitle: 'เว็บ Lazada',
    searchUrlTemplate: 'https://www.lazada.co.th/catalog/?q={query}'
  }
];

function getTodayKey() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function getDailyQuotaUsage() {
  const today = getTodayKey();
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_QUOTA_STORAGE_KEY) || '{}');
    const used = raw.day === today ? Number(raw.used || 0) : 0;
    return { day: today, used, limit: DAILY_FREE_SCAN_LIMIT };
  } catch {
    return { day: today, used: 0, limit: DAILY_FREE_SCAN_LIMIT };
  }
}

function assertDailyQuotaAvailable() {
  const info = getDailyQuotaUsage();
  if (info.used >= info.limit) {
    throw new Error(
      `ใช้โควตาค้นหาประจำวันนี้ครบแล้ว (${info.limit}/${info.limit} ครั้ง) ยังสามารถกดลิงก์เปิดดูหน้าเว็บห้างได้ตามปกติครับ`
    );
  }
}

function recordOneDailyScan() {
  const info = getDailyQuotaUsage();
  try {
    localStorage.setItem(
      DAILY_QUOTA_STORAGE_KEY,
      JSON.stringify({ day: info.day, used: info.used + 1 })
    );
  } catch {
    // ignore storage errors
  }
}

export function checkCooldownGuard() {
  const now = Date.now();
  if (now - lastActionTimestamp < COOLDOWN_MS) {
    throw new Error('กรุณารอสักครู่ก่อนกดค้นหาซ้ำครับ');
  }
  lastActionTimestamp = now;
}

function makeCacheKey(productName, barcode, storeCodes) {
  const normQuery = (barcode || productName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const sortedStores = [...(storeCodes || [])].sort().join(',');
  return `${normQuery}::${sortedStores}`;
}

function readCachedSearch(cacheKey) {
  try {
    const map = JSON.parse(localStorage.getItem(PRICE_CACHE_STORAGE_KEY) || '{}');
    const hit = map[cacheKey];
    if (!hit || !hit.savedAt || Date.now() - hit.savedAt > CACHE_TTL_MS) {
      return null;
    }
    return hit.result;
  } catch {
    return null;
  }
}

function writeCachedSearch(cacheKey, resultObj) {
  try {
    const map = JSON.parse(localStorage.getItem(PRICE_CACHE_STORAGE_KEY) || '{}');
    const now = Date.now();
    const entries = Object.entries(map)
      .filter(([, v]) => v && now - v.savedAt <= CACHE_TTL_MS)
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, 50);

    const nextMap = Object.fromEntries(entries);
    nextMap[cacheKey] = { savedAt: now, result: resultObj };
    localStorage.setItem(PRICE_CACHE_STORAGE_KEY, JSON.stringify(nextMap));
  } catch {
    // ignore cache write errors
  }
}

export function loadSelectedStoreCodes() {
  const allCodes = SUPERMARKETS.map((s) => s.code);
  try {
    const raw = localStorage.getItem(SELECTED_STORES_STORAGE_KEY);
    if (!raw) return allCodes;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return allCodes;
    const valid = parsed.filter((c) => allCodes.includes(c));
    return valid.length > 0 ? valid : allCodes;
  } catch {
    return allCodes;
  }
}

export function saveSelectedStoreCodes(codes) {
  const allCodes = SUPERMARKETS.map((s) => s.code);
  const valid = (codes || []).filter((c) => allCodes.includes(c));
  const finalCodes = valid.length > 0 ? valid : allCodes;
  try {
    localStorage.setItem(SELECTED_STORES_STORAGE_KEY, JSON.stringify(finalCodes));
  } catch {
    // ignore
  }
  return finalCodes;
}

export function buildStoreSearchUrl(store, queryText) {
  return store.searchUrlTemplate.replace('{query}', encodeURIComponent((queryText || '').trim()));
}

export async function checkServerKeyStatus() {
  try {
    const res = await fetch('./api/gemini', { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data?.configured);
  } catch {
    return false;
  }
}

async function callGeminiBackend(bodyPayload) {
  const response = await fetch('./api/gemini', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shop-Guard': 'free-tier-only'
    },
    body: JSON.stringify({ bodyPayload })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `เรียกใช้ AI หลังบ้านไม่สำเร็จ (${response.status})`);
  }
  return data;
}

export async function processProductImage(file, maxDimension = 900, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('อ่านไฟล์รูปไม่สำเร็จ'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('เบราว์เซอร์เปิดไฟล์รูปนี้ไม่ได้ กรุณาลองไฟล์ JPG/PNG/WEBP อื่น'));
      img.onload = async () => {
        let detectedBarcode = '';
        if ('BarcodeDetector' in window) {
          try {
            const detector = new window.BarcodeDetector({
              formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
            });
            const codes = await detector.detect(img);
            if (codes?.length && codes[0].rawValue) {
              detectedBarcode = codes[0].rawValue.trim();
            }
          } catch {
            // ข้ามหากภาพไม่มีบาร์โค้ด
          }
        }

        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({
          mimeType: 'image/jpeg',
          base64Data: dataUrl.split(',')[1],
          previewUrl: dataUrl,
          detectedBarcode
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function tryParseJsonBlock(rawText) {
  if (!rawText) return null;
  try {
    const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : rawText.trim();
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(candidate.slice(first, last + 1));
    }
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

export async function lookupOpenFoodFacts(barcode) {
  try {
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.status !== 1 || !data.product) return null;

    const p = data.product;
    const rawName = (p.product_name_th || p.product_name || '').trim();
    const brand = (p.brands || '').split(',')[0].trim();
    const qty = (p.quantity || '').trim();
    if (!rawName && !brand) return null;

    const fullName = [brand, rawName, qty]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      productName: fullName || barcode,
      unit: 'ชิ้น',
      imageUrl: p.image_front_small_url || '',
      identifiedBy: 'ฐานข้อมูลบาร์โค้ดสากล OpenFoodFacts'
    };
  } catch {
    return null;
  }
}

export async function identifyProductFromImage(processedImg) {
  assertDailyQuotaAvailable();

  const prompt = `ดูรูปสินค้านี้แล้วอ่านฉลากภาษาไทย/อังกฤษอย่างละเอียด ตอบกลับเป็น JSON เท่านั้น:
{
  "product_name": "ชื่อสินค้า ยี่ห้อ สูตร และขนาดบรรจุ",
  "unit": "หน่วยนับย่อย เช่น ก้อน, ขวด, ซอง, กระป๋อง, ถุง, กล่อง, ชิ้น",
  "barcode": "เลขบาร์โค้ดถ้าเห็นชัดในภาพ หรือค่าว่าง",
  "label_price": "ตัวเลขราคาบนฉลากถ้ามี หรือค่าว่าง"
}`;

  const data = await callGeminiBackend({
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: processedImg.mimeType,
              data: processedImg.base64Data
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 250,
      responseMimeType: 'application/json'
    }
  });

  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  const parsed = tryParseJsonBlock(text) || {};

  const labelPriceNum =
    parsed.label_price !== undefined && parsed.label_price !== '' && Number(parsed.label_price) > 0
      ? Number(parsed.label_price)
      : null;

  return {
    productName: (parsed.product_name || '').trim(),
    unit: (parsed.unit || 'ชิ้น').trim(),
    barcode: (parsed.barcode || processedImg.detectedBarcode || '').trim(),
    labelPrice: labelPriceNum,
    identifiedBy: labelPriceNum
      ? `AI อ่านฉลากจากรูปถ่าย (พบราคาบนฉลาก ${labelPriceNum}฿)`
      : 'AI วิเคราะห์จากรูปถ่ายสินค้า (Gemini Vision)'
  };
}

export async function searchPricesAcrossAllStores({
  productName,
  barcode,
  unit = 'ชิ้น',
  labelPrice = null,
  selectedStoreCodes = null,
  forceRefresh = false
}) {
  const chosenCodes =
    selectedStoreCodes && selectedStoreCodes.length > 0
      ? selectedStoreCodes
      : loadSelectedStoreCodes();
  const chosenSet = new Set(chosenCodes);
  const targetStores = SUPERMARKETS.filter((s) => chosenSet.has(s.code));
  const activeStores = targetStores.length > 0 ? targetStores : SUPERMARKETS;

  // เช็กจากแคช 24 ชั่วโมงก่อนเสมอ ถ้าเคยค้นแล้ววันนี้ ดึงขึ้นมาฟรีทันที 0 โควตา!
  const cacheKey = makeCacheKey(productName, barcode, activeStores.map((s) => s.code));
  if (!forceRefresh) {
    const cached = readCachedSearch(cacheKey);
    if (cached) {
      return {
        ...cached,
        labelPrice: labelPrice ?? cached.labelPrice ?? null,
        fromCache: true
      };
    }
  }

  // ตรวจเพดานรายวันก่อนยิงค้นหาจริง (นับโควตาเฉพาะเมื่อค้นสำเร็จเท่านั้น)
  assertDailyQuotaAvailable();

  const checkedAt = new Date().toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const searchQueryText = (productName || barcode || '').trim();

  // ขั้นที่ 1: ดึงข้อมูลราคาและลิงก์สินค้าจริงจากหน้าเว็บสาธารณะผ่าน /api/live-search (ไม่ติด 429 Google Grounding!)
  let liveEvidence = { directPrices: [], webSnippets: [], directProductUrls: {} };
  try {
    const liveRes = await fetch('./api/live-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shop-Guard': 'free-tier-only'
      },
      body: JSON.stringify({
        query: searchQueryText,
        storeCodes: activeStores.map((s) => s.code)
      })
    });
    if (liveRes.ok) {
      liveEvidence = await liveRes.json();
    }
  } catch {
    // ทำงานต่อด้วยโหมดปกติหาก /api/live-search ไม่ตอบสนอง
  }

  const storeBulletLines = activeStores
    .map((st, idx) => `${idx + 1}. ${st.code} = ${st.name} (${st.domainHint})`)
    .join('\n');

  const hasLiveEvidence =
    (liveEvidence.directPrices && liveEvidence.directPrices.length > 0) ||
    (liveEvidence.webSnippets && liveEvidence.webSnippets.length > 0);

  const evidenceBlock = hasLiveEvidence
    ? `\nข้อมูลจริงที่ดึงได้จากหน้าเว็บห้างล่าสุด:\n- ราคาจากหน้าสินค้าโดยตรง: ${JSON.stringify(liveEvidence.directPrices || [])}\n- ผลการค้นหาเว็บ: ${JSON.stringify((liveEvidence.webSnippets || []).slice(0, 10))}\n`
    : '';

  const prompt = `วิเคราะห์ราคาขายปัจจุบันในไทยของ "${searchQueryText}" เฉพาะร้านต่อไปนี้:
${storeBulletLines}
${evidenceBlock}
กฎสำคัญ:
1. ใช้ตัวเลขราคาจริงจาก "ข้อมูลจริงที่ดึงได้จากหน้าเว็บห้างล่าสุด" เป็นหลัก หากห้างใดมีทั้งราคาแพ็ค/ยกลัง (เช่น x 12 ราคา 357) และราคาเดี่ยว ให้เลือกราคาต่อชิ้นที่ถูกที่สุด หารเฉลี่ยต่อ 1 ${unit} ใส่ใน price_per_unit และอธิบายแพ็คใน pack_detail (เช่น "ยกลัง 12 ขวด 357฿")
2. ถ้าร้านใดไม่มีตัวเลขราคาปรากฏในข้อมูลจริง ให้ใส่ "found": false และ "price_per_unit": null ห้ามเดาตัวเลขราคาเองเด็ดขาด!
3. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{"resolved_product_name":"${searchQueryText}","unit":"${unit}","stores":[{"store_code":"${activeStores[0].code}","found":true,"price_per_unit":0,"pack_detail":"","source_note":"","source_url":""}]}`;

  // ขั้นที่ 2: ส่งข้อมูลจริงที่ดึงได้ให้ Gemini Flash-Lite สกัดและหารราคาต่อชิ้นเป็น JSON (ใช้โหมดมาตรฐาน ไม่ติด 429!)
  const data = await callGeminiBackend({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 650,
      responseMimeType: 'application/json'
    }
  });

  recordOneDailyScan();

  const candidate = data?.candidates?.[0];
  const rawText = candidate?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  const parsed = tryParseJsonBlock(rawText) || { stores: [] };

  const groundingSources = [];
  const seenUris = new Set();
  for (const dp of liveEvidence.directPrices || []) {
    if (dp.url && !seenUris.has(dp.url)) {
      seenUris.add(dp.url);
      groundingSources.push({ title: `${dp.title} (${dp.price}฿)`, uri: dp.url });
    }
  }
  for (const ws of liveEvidence.webSnippets || []) {
    if (ws.url && !seenUris.has(ws.url)) {
      seenUris.add(ws.url);
      groundingSources.push({ title: ws.title, uri: ws.url });
    }
  }

  const finalProductName = (parsed.resolved_product_name || productName || barcode).trim();
  const finalUnit = (parsed.unit || unit || 'ชิ้น').trim();
  const aiStoreMap = new Map((parsed.stores || []).map((s) => [s.store_code, s]));

  const rows = activeStores.map((st) => {
    const aiRow = aiStoreMap.get(st.code);
    const directSearchUrl = buildStoreSearchUrl(st, finalProductName);
    const discoveredProductUrl = liveEvidence.directProductUrls?.[st.code] || '';

    const hasValidPrice =
      aiRow && aiRow.found && aiRow.price_per_unit !== null && Number(aiRow.price_per_unit) > 0;

    const chosenUrl = hasValidPrice
      ? (aiRow?.source_url && aiRow.source_url.startsWith('http') && aiRow.source_url.length > 25
          ? aiRow.source_url
          : discoveredProductUrl || directSearchUrl)
      : discoveredProductUrl || directSearchUrl;

    const hasDirectStorePrice = (liveEvidence.directPrices || []).some((d) => d.store_code === st.code);
    const sourceBadgeText = !hasValidPrice
      ? '[กดดูราคาหน้าเว็บ]'
      : hasDirectStorePrice
        ? '[ดึงราคาจากเว็บจริง]'
        : '[AI อ้างอิง · กดเช็กเว็บ]';

    return {
      storeCode: st.code,
      storeName: st.name,
      shortName: st.shortName,
      found: Boolean(hasValidPrice),
      pricePerUnit: hasValidPrice
        ? Math.round((Number(aiRow.price_per_unit) + Number.EPSILON) * 100) / 100
        : null,
      packDetail: hasValidPrice
        ? aiRow.pack_detail || `1 ${finalUnit}`
        : discoveredProductUrl
          ? 'พบหน้าสินค้าแล้ว กดลิงก์ด้านขวาดูราคาสดได้ทันที'
          : 'กดลิงก์ด้านขวาเพื่อเปิดเช็กราคาสดหน้าเว็บห้าง',
      sourceBadge: sourceBadgeText,
      sourceDetail: hasValidPrice ? aiRow.source_note || st.sourceTitle : st.sourceTitle,
      sourceUrl: chosenUrl,
      directSearchUrl
    };
  });

  rows.sort((a, b) => {
    if (a.found && !b.found) return -1;
    if (!a.found && b.found) return 1;
    if (a.found && b.found) return a.pricePerUnit - b.pricePerUnit;
    return 0;
  });

  const finalResult = {
    productName: finalProductName,
    barcode: barcode || '',
    unit: finalUnit,
    labelPrice,
    checkedAt,
    usedLiveAi: true,
    fromCache: false,
    groundingSources,
    rows
  };

  // บันทึกลงแคช 24 ชม. เฉพาะเมื่อพบข้อมูลราคาจริง เพื่อไม่ให้จำค่าว่างกรณีติดโควตาชั่วคราว
  if (rows.some((r) => r.found)) {
    writeCachedSearch(cacheKey, finalResult);
  }
  return finalResult;
}
