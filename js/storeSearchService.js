/**
 * บริการหลักสำหรับ:
 * 1. อ่านรูปถ่ายสินค้า (Gemini Vision + ตรวจบาร์โค้ดและราคาหน้าฉลากอัตโนมัติ)
 * 2. แปลงเลขบาร์โค้ดเป็นชื่อสินค้า (OpenFoodFacts API ฟรี + Gemini Search)
 * 3. นำสินค้าชิ้นที่สแกนได้ไปค้นหาราคาทุกห้างหลัก (แม็คโคร, โลตัส, บิ๊กซี, ท็อปส์, เซเว่น + Shopee/Lazada)
 *    ผ่าน Gemini Google Search Grounding พร้อมระบบสำรองป้องกัน JSON พัง 100%
 */

const PRIMARY_MODEL = 'gemini-3.8-flash';
let cachedModernModels = null;
const API_KEY_STORAGE = 'fsp_gemini_api_key_v2';

export const SUPERMARKETS = [
  {
    code: 'makro',
    name: 'แม็คโคร (Makro)',
    shortName: 'แม็คโคร',
    domainHint: 'makro.pro',
    sourceTitle: 'เว็บ Makro PRO',
    searchUrlTemplate: 'https://www.makro.pro/th/c/search?q={query}'
  },
  {
    code: 'lotuss',
    name: "โลตัส (Lotus's)",
    shortName: 'โลตัส',
    domainHint: 'lotuss.com',
    sourceTitle: "เว็บ Lotus's Online",
    searchUrlTemplate: 'https://www.lotuss.com/th/search/{query}'
  },
  {
    code: 'bigc',
    name: 'บิ๊กซี (Big C)',
    shortName: 'บิ๊กซี',
    domainHint: 'bigc.co.th',
    sourceTitle: 'เว็บ Big C Online',
    searchUrlTemplate: 'https://www.bigc.co.th/search?q={query}'
  },
  {
    code: 'tops',
    name: 'ท็อปส์ (Tops)',
    shortName: 'ท็อปส์',
    domainHint: 'tops.co.th',
    sourceTitle: 'เว็บ Tops Online',
    searchUrlTemplate: 'https://www.tops.co.th/th/search/{query}'
  },
  {
    code: 'seven',
    name: 'เซเว่น (7-Eleven)',
    shortName: 'เซเว่น',
    domainHint: '7eleven.co.th',
    sourceTitle: 'เว็บ ALL ONLINE / 7-Eleven',
    searchUrlTemplate: 'https://www.allonline.7eleven.co.th/search/?q={query}'
  },
  {
    code: 'shopee',
    name: 'Shopee Thailand',
    shortName: 'Shopee',
    domainHint: 'shopee.co.th',
    sourceTitle: 'เว็บ Shopee',
    searchUrlTemplate: 'https://shopee.co.th/search?keyword={query}'
  },
  {
    code: 'lazada',
    name: 'Lazada Thailand',
    shortName: 'Lazada',
    domainHint: 'lazada.co.th',
    sourceTitle: 'เว็บ Lazada',
    searchUrlTemplate: 'https://www.lazada.co.th/catalog/?q={query}'
  }
];

export function getSavedGeminiKey() {
  try {
    return (
      localStorage.getItem(API_KEY_STORAGE) ||
      JSON.parse(localStorage.getItem('fsp_settings_v1') || '{}').geminiApiKey ||
      ''
    ).trim();
  } catch {
    return '';
  }
}

export function saveGeminiKey(key) {
  const cleaned = (key || '').trim();
  localStorage.setItem(API_KEY_STORAGE, cleaned);
  return cleaned;
}

export function buildStoreSearchUrl(store, queryText) {
  return store.searchUrlTemplate.replace('{query}', encodeURIComponent((queryText || '').trim()));
}

/**
 * ค้นหารายชื่อโมเดล Gemini รุ่นปัจจุบันทั้งหมดที่บัญชีนี้ใช้งานได้ (เผื่อสลับอัตโนมัติเมื่อรุ่นหลักคนใช้เยอะ 503)
 */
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

    // จัดลำดับให้ gemini-3.8-flash มาก่อน ตามด้วย flash-lite และรุ่นอื่น ๆ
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

async function callGeminiApi(apiKey, bodyPayload) {
  const sendWithModel = async (modelName) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload)
    });
  };

  const candidates = await getModernCandidateModels(apiKey);
  let lastStatus = 0;
  let lastErrText = '';

  // ลองวนตามลำดับโมเดล หากเจอ 503 (คนใช้งานหนาแน่น) หรือ 429 หรือ 404 ให้สลับไปรุ่นสำรองทันที
  for (let round = 0; round < 2; round++) {
    for (const modelName of candidates) {
      const response = await sendWithModel(modelName);
      if (response.ok) {
        return response.json();
      }

      lastStatus = response.status;
      lastErrText = await response.text();

      if (lastStatus === 400 && lastErrText.includes('API_KEY_INVALID')) {
        throw new Error('Gemini API Key ไม่ถูกต้อง กรุณากดปุ่ม 🔑 AI Key เพื่อตรวจสอบคีย์อีกครั้งครับ');
      }

      // ถ้าเป็น 400 (เช่น โมเดลบางตัวไม่รองรับ google_search tool) ให้โยนออกเพื่อให้ caller ลองแบบไม่ใช้ tool
      if (lastStatus === 400) {
        throw new Error(`Gemini (${modelName}) 400: ${lastErrText.slice(0, 180)}`);
      }

      // ถ้าเป็น 503 หรือ 429 หรือ 404 ให้พักสั้น ๆ แล้วลองโมเดลสำรองตัวถัดไปอัตโนมัติ
      await new Promise((r) => setTimeout(r, 900));
    }
  }

  throw new Error(
    lastStatus === 503
      ? 'ขณะนี้เซิร์ฟเวอร์ AI ของ Google มีผู้ใช้งานหนาแน่นชั่วคราว (503) กรุณากดลองใหม่อีกครั้งในอีกสักครู่ครับ'
      : `Gemini ตอบกลับ ${lastStatus}: ${lastErrText.slice(0, 180)}`
  );
}

/**
 * ย่อขนาดรูปสินค้า (รองรับ .webp, .jpg, .png ฯลฯ) และตรวจบาร์โค้ดในภาพถ้ามี
 */
export async function processProductImage(file, maxDimension = 1280, quality = 0.84) {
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

/**
 * ขั้นที่ 1 (กรณีถ่ายรูป): ให้ Gemini Vision อ่านชื่อสินค้า ยี่ห้อ ขนาด และราคาบนฉลาก (ถ้ามี)
 */
export async function identifyProductFromImage(processedImg, apiKey) {
  const prompt = `ดูรูปสินค้านี้แล้วอ่านฉลากภาษาไทย/อังกฤษอย่างละเอียด ตอบกลับเป็น JSON เท่านั้น:
{
  "product_name": "ชื่อสินค้า ยี่ห้อ สูตร และขนาดบรรจุ (เช่น สบู่เร่งผิวขาว Brand Jane หรือ น้ำปลาแท้ ทิพรส 700 มล.)",
  "unit": "หน่วยนับย่อย เช่น ก้อน, ขวด, ซอง, กระป๋อง, ถุง, กล่อง, ชิ้น",
  "barcode": "เลขบาร์โค้ดถ้าเห็นชัดในภาพ หรือค่าว่าง",
  "label_price": "ตัวเลขราคาที่พิมพ์อยู่บนฉลากสินค้าถ้าเห็นชัดเจน เช่น 20 หรือค่าว่างถ้าไม่มี"
}`;

  const data = await callGeminiApi(apiKey, {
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

/**
 * ขั้นที่ 2: นำชื่อสินค้าหรือบาร์โค้ดไปค้นหาราคาทุกห้างหลักพร้อมกัน
 */
export async function searchPricesAcrossAllStores(
  { productName, barcode, unit = 'ชิ้น', labelPrice = null },
  apiKey
) {
  const checkedAt = new Date().toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const fallbackRows = (queryLabel, reasonText) =>
    SUPERMARKETS.map((st) => ({
      storeCode: st.code,
      storeName: st.name,
      shortName: st.shortName,
      found: false,
      pricePerUnit: null,
      packDetail: reasonText,
      sourceBadge: '[ลิงก์ค้นตรงหน้าเว็บ]',
      sourceDetail: st.sourceTitle,
      sourceUrl: buildStoreSearchUrl(st, queryLabel),
      directSearchUrl: buildStoreSearchUrl(st, queryLabel)
    }));

  if (!apiKey) {
    const queryLabel = productName || barcode;
    return {
      productName: queryLabel,
      barcode: barcode || '',
      unit,
      labelPrice,
      checkedAt,
      usedLiveAi: false,
      groundingSources: [],
      rows: fallbackRows(queryLabel, 'ใส่ Gemini API Key เพื่อดึงราคาอัตโนมัติ หรือกดเปิดดูเว็บห้าง')
    };
  }

  const searchTarget =
    productName && barcode
      ? `"${productName}" (บาร์โค้ด ${barcode})`
      : barcode
        ? `สินค้ารหัสบาร์โค้ด "${barcode}"`
        : `"${productName}"`;

  const prompt = `ช่วยค้นหาข้อมูลราคาขายปัจจุบันในประเทศไทยของ ${searchTarget}
จากทั้ง 7 แหล่งหลักต่อไปนี้:
1. makro = แม็คโคร (makro.pro)
2. lotuss = โลตัส (lotuss.com)
3. bigc = บิ๊กซี (bigc.co.th)
4. tops = ท็อปส์ (tops.co.th)
5. seven = เซเว่นอีเลฟเว่น / ALL ONLINE (allonline.7eleven.co.th)
6. shopee = Shopee Thailand (shopee.co.th)
7. lazada = Lazada Thailand (lazada.co.th)

ข้อกำหนดสำคัญ:
- หากห้างใดมีขายแบบแพ็ค/ลัง ให้คำนวณหารเป็นราคาเฉลี่ยต่อ 1 ${unit} ใส่ใน price_per_unit และอธิบายแพ็คใน pack_detail
- หากห้างใดไม่มีวางจำหน่ายหรือไม่พบข้อมูลราคาจริงบนเว็บ ให้ใส่ "found": false และ "price_per_unit": null (เช่น สินค้าแบรนด์ออนไลน์ที่ไม่มีในห้าง ให้ใส่ found: false ในห้างนั้น ห้ามเดาราคาเองเด็ดขาด!)
- ตอบกลับเป็น JSON เท่านั้น ตามรูปแบบนี้:
\`\`\`json
{
  "resolved_product_name": "${productName || barcode}",
  "unit": "${unit}",
  "stores": [
    {
      "store_code": "makro",
      "found": true,
      "price_per_unit": 28.5,
      "pack_detail": "แพ็ค 12 ขวด 342 บ.",
      "source_note": "เว็บ Makro PRO",
      "source_url": "https://..."
    }
  ]
}
\`\`\``;

  let data;
  try {
    data = await callGeminiApi(apiKey, {
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.1 }
    });
  } catch {
    data = await callGeminiApi(apiKey, {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    });
  }

  const candidate = data?.candidates?.[0];
  const rawText = candidate?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  let parsed = tryParseJsonBlock(rawText);

  // หาก Google Search Grounding ตอบเป็นข้อความบรรยายแทน JSON ให้สกัดเป็น JSON อีกรอบอัตโนมัติ (ป้องกัน JSON error 100%)
  if (!parsed && rawText) {
    const cleanData = await callGeminiApi(apiKey, {
      contents: [
        {
          parts: [
            {
              text: `แปลงข้อมูลผลการค้นหาราคาต่อไปนี้ให้อยู่ในรูป JSON ตามโครงสร้าง {"resolved_product_name":"...","unit":"${unit}","stores":[{"store_code":"makro|lotuss|bigc|tops|seven|shopee|lazada","found":true,"price_per_unit":0,"pack_detail":"...","source_note":"...","source_url":""}]} โดยร้านที่ไม่พบราคาให้ใส่ found: false และ price_per_unit: null เท่านั้น:\n\n${rawText}`
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json'
      }
    });
    const cleanText = cleanData?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
    parsed = tryParseJsonBlock(cleanText) || { stores: [] };
  }

  parsed = parsed || { stores: [] };

  const rawChunks = candidate?.groundingMetadata?.groundingChunks || [];
  const groundingSources = [];
  const seenUris = new Set();
  for (const ch of rawChunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title || uri;
    if (uri && !seenUris.has(uri)) {
      seenUris.add(uri);
      groundingSources.push({ title, uri });
    }
  }

  const finalProductName = (parsed.resolved_product_name || productName || barcode).trim();
  const finalUnit = (parsed.unit || unit || 'ชิ้น').trim();
  const aiStoreMap = new Map((parsed.stores || []).map((s) => [s.store_code, s]));

  const rows = SUPERMARKETS.map((st) => {
    const aiRow = aiStoreMap.get(st.code);
    const directUrl = buildStoreSearchUrl(st, finalProductName);

    const matchedGround = groundingSources.find(
      (g) =>
        (g.uri || '').toLowerCase().includes(st.domainHint) ||
        (g.title || '').toLowerCase().includes(st.domainHint)
    );

    const hasValidPrice =
      aiRow && aiRow.found && aiRow.price_per_unit !== null && Number(aiRow.price_per_unit) > 0;

    const chosenUrl = hasValidPrice
      ? matchedGround?.uri ||
        (aiRow?.source_url && aiRow.source_url.startsWith('http') && aiRow.source_url.length > 25
          ? aiRow.source_url
          : directUrl)
      : directUrl;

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
        : 'ไม่พบสินค้าวางขายบนเว็บนี้ (กดลิงก์เพื่อเช็กซ้ำได้)',
      sourceBadge: hasValidPrice ? '[AI ค้นจากเว็บจริง]' : '[ไม่พบในเว็บนี้]',
      sourceDetail: hasValidPrice ? aiRow.source_note || st.sourceTitle : st.sourceTitle,
      sourceUrl: chosenUrl,
      directSearchUrl: directUrl
    };
  });

  rows.sort((a, b) => {
    if (a.found && !b.found) return -1;
    if (!a.found && b.found) return 1;
    if (a.found && b.found) return a.pricePerUnit - b.pricePerUnit;
    return 0;
  });

  return {
    productName: finalProductName,
    barcode: barcode || '',
    unit: finalUnit,
    labelPrice,
    checkedAt,
    usedLiveAi: true,
    groundingSources,
    rows
  };
}
