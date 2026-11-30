/**
 * บริการหลักแบบเรียกใช้คีย์ที่ฝังไว้ฝั่งหลังบ้าน (/api/gemini บน Vercel หรือไฟล์ .env ในเครื่อง)
 * ผู้ใช้เปิดหน้าเว็บแล้วกดถ่ายรูป/สแกนบาร์โค้ดใช้งานได้ทันที 100% โดยไม่ต้องกรอกคีย์เอง
 */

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

export function buildStoreSearchUrl(store, queryText) {
  return store.searchUrlTemplate.replace('{query}', encodeURIComponent((queryText || '').trim()));
}

/**
 * ตรวจสอบว่าหลังบ้าน (Vercel Environment Variable หรือไฟล์ .env) ตั้งค่าคีย์ไว้พร้อมหรือยัง
 */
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

/**
 * เรียกใช้ Gemini ผ่าน Proxy หลังบ้าน (/api/gemini) พร้อมลองซ้ำอัตโนมัติ 1 ครั้งหากเน็ตสะดุดหรือ 503/504
 */
async function callGeminiBackend(bodyPayload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch('./api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bodyPayload })
    });

    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      return data;
    }

    if (attempt === 0 && (response.status === 502 || response.status === 503 || response.status === 504)) {
      await new Promise((r) => setTimeout(r, 600));
      continue;
    }

    throw new Error(data.error || `เรียกใช้ AI หลังบ้านไม่สำเร็จ (${response.status})`);
  }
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
  const prompt = `ดูรูปสินค้านี้แล้วอ่านฉลากภาษาไทย/อังกฤษอย่างละเอียด ตอบกลับเป็น JSON เท่านั้น:
{
  "product_name": "ชื่อสินค้า ยี่ห้อ สูตร และขนาดบรรจุ (เช่น สบู่เร่งผิวขาว Brand Jane หรือ น้ำปลาแท้ ทิพรส 700 มล.)",
  "unit": "หน่วยนับย่อย เช่น ก้อน, ขวด, ซอง, กระป๋อง, ถุง, กล่อง, ชิ้น",
  "barcode": "เลขบาร์โค้ดถ้าเห็นชัดในภาพ หรือค่าว่าง",
  "label_price": "ตัวเลขราคาที่พิมพ์อยู่บนฉลากสินค้าถ้าเห็นชัดเจน เช่น 20 หรือค่าว่างถ้าไม่มี"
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
  labelPrice = null
}) {
  const checkedAt = new Date().toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit'
  });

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
- หากห้างใดไม่มีวางจำหน่ายหรือไม่พบข้อมูลราคาจริงบนเว็บ ให้ใส่ "found": false และ "price_per_unit": null ห้ามเดาราคาเองเด็ดขาด!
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
    data = await callGeminiBackend({
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.1 }
    });
  } catch {
    data = await callGeminiBackend({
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

  if (!parsed && rawText) {
    const cleanData = await callGeminiBackend({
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
