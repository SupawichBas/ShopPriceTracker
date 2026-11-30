/**
 * หน้าควบคุมหลักแบบไม่ต้องใช้ Database:
 * ถ่ายรูปสินค้า หรือ สแกนบาร์โค้ด -> ค้นหาราคาทุกห้างหลัก -> แสดงตารางเปรียบเทียบพร้อมแหล่งที่มาทันที
 */

import {
  SUPERMARKETS,
  buildStoreSearchUrl,
  getSavedGeminiKey,
  saveGeminiKey,
  processProductImage,
  lookupOpenFoodFacts,
  identifyProductFromImage,
  searchPricesAcrossAllStores
} from './storeSearchService.js';

import { BarcodeScannerController } from './scanner.js';

const state = {
  currentResult: null,
  lastError: '',
  ourSellPrice: '',
  recentHistory: []
};

let scanner = null;

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMoney(num) {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return '-';
  const rounded = Math.round((Number(num) + Number.EPSILON) * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(2);
}

function showToast(msg) {
  const el = document.getElementById('toastBanner');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function setLoading(isLoading, title = '', sub = '') {
  const box = document.getElementById('loadingBox');
  box.style.display = isLoading ? 'block' : 'none';
  if (title) document.getElementById('loadingTitle').textContent = title;
  if (sub) document.getElementById('loadingSub').textContent = sub;
}

function refreshKeyBanner() {
  const hasKey = Boolean(getSavedGeminiKey());
  document.getElementById('apiKeyBanner').style.display = hasKey ? 'none' : 'flex';
}

function pushRecentResult(result) {
  state.recentHistory = [
    result,
    ...state.recentHistory.filter((r) => r.productName !== result.productName)
  ].slice(0, 5);

  const sec = document.getElementById('recentSection');
  const chips = document.getElementById('recentChips');
  if (state.recentHistory.length <= 1) {
    sec.style.display = 'none';
    return;
  }
  sec.style.display = 'block';
  chips.innerHTML = state.recentHistory
    .map(
      (item, idx) =>
        `<button type="button" class="sample-chip js-recent-chip" data-idx="${idx}">${escapeHtml(item.productName)}</button>`
    )
    .join('');
}

function renderResult() {
  const container = document.getElementById('resultSection');
  const res = state.currentResult;

  if (!res) {
    const errHtml = state.lastError
      ? `<div class="key-notice" style="background:#fee2e2;border-color:#fca5a5;color:#991b1b;margin-bottom:10px;">
           <span>⚠️ ${escapeHtml(state.lastError)}</span>
         </div>`
      : '';

    container.innerHTML = `
      ${errHtml}
      <div class="result-card" style="text-align:center;padding:28px 16px;color:var(--text-muted);">
        <div style="font-size:2rem;margin-bottom:6px;">📷</div>
        <strong style="color:var(--text);">ยังไม่ได้สแกนสินค้า</strong>
        <div style="font-size:0.82rem;margin-top:4px;">
          กดปุ่ม <strong>ถ่ายรูปสินค้า</strong> หรือ <strong>สแกนบาร์โค้ด</strong> ด้านบน (หรือพิมพ์ชื่อสินค้าแล้วกดค้นทุกห้าง) เพื่อดึงราคาจริงมาเทียบกันครับ
        </div>
      </div>
    `;
    return;
  }

  const foundRows = res.rows.filter((r) => r.found && r.pricePerUnit !== null);
  const cheapest = foundRows[0] || null;
  const mostExpensive = foundRows.length > 1 ? foundRows[foundRows.length - 1] : null;
  const sellNum = state.ourSellPrice !== '' ? Number(state.ourSellPrice) : null;

  let winnerHtml = '';
  if (cheapest) {
    const saveDiff =
      mostExpensive && mostExpensive.pricePerUnit > cheapest.pricePerUnit
        ? `ประหยัดกว่า${mostExpensive.shortName} ${formatMoney(mostExpensive.pricePerUnit - cheapest.pricePerUnit)}฿/${res.unit} · `
        : '';
    winnerHtml = `
      <div class="winner-banner">
        <div class="winner-main">
          🏆 ถูกที่สุด: ${escapeHtml(cheapest.storeName)} — ${formatMoney(cheapest.pricePerUnit)}฿/${escapeHtml(res.unit)}
        </div>
        <div class="winner-sub">
          ${escapeHtml(saveDiff)}แหล่งที่มา: ${escapeHtml(cheapest.sourceDetail)}
        </div>
      </div>
    `;
  } else {
    const labelNote = res.labelPrice
      ? ` (แต่บนฉลากรูปภาพระบุราคาขายไว้ที่ <strong>${formatMoney(res.labelPrice)}฿/${escapeHtml(res.unit)}</strong>)`
      : '';
    winnerHtml = `
      <div class="key-notice" style="margin:10px 0;">
        <span>${
          res.usedLiveAi
            ? `ไม่พบสินค้าชิ้นนี้วางขายบนหน้าเว็บห้างหลัก${labelNote} สามารถกดปุ่มด้านขวาเพื่อเปิดค้นในแต่ละห้าง/แอปโดยตรงได้ครับ`
            : 'ยังไม่ได้ใส่ Gemini API Key ระบบจึงเตรียมปุ่มเปิดหน้าค้นหาของทุกห้างไว้ให้กดเทียบทันทีครับ'
        }</span>
      </div>
    `;
  }

  const thumbHtml = res.previewUrl
    ? `<img src="${escapeHtml(res.previewUrl)}" alt="รูปสินค้า" class="detected-thumb" />`
    : `<div class="detected-thumb" style="display:flex;align-items:center;justify-content:center;font-size:1.5rem;">📦</div>`;

  const tableRowsHtml = res.rows
    .map((row, index) => {
      const isBest = cheapest && row.storeCode === cheapest.storeCode && row.found;
      let profitHtml = '';
      if (row.found && sellNum !== null && sellNum > 0) {
        const profit = Math.round((sellNum - row.pricePerUnit + Number.EPSILON) * 100) / 100;
        const pct = Math.round(((profit / sellNum) * 100 + Number.EPSILON) * 10) / 10;
        const cls = pct < 10 ? 'low' : 'good';
        profitHtml = `<div class="profit-inline ${cls}">กำไร ${profit >= 0 ? '+' : ''}${formatMoney(profit)}฿ (${pct}%)</div>`;
      }

      const badgeStyle = row.found
        ? ''
        : 'background:#f1f5f9;color:#64748b;border-color:#cbd5e1;';

      return `
        <tr class="${isBest ? 'best-row' : ''}">
          <td style="width:38%;">
            <div class="store-name">
              ${row.found ? `#${index + 1} ` : ''}${isBest ? '🏆 ' : ''}${escapeHtml(row.shortName)}
            </div>
            <div class="pack-note">${escapeHtml(row.packDetail)}</div>
          </td>
          <td style="width:24%;">
            <div class="unit-price">
              ${row.found ? `${formatMoney(row.pricePerUnit)}฿/${escapeHtml(res.unit)}` : 'ไม่มีข้อมูล'}
            </div>
            ${profitHtml}
          </td>
          <td style="width:38%;">
            <span class="source-badge" style="${badgeStyle}">${escapeHtml(row.sourceBadge)}</span>
            <div class="source-detail">${escapeHtml(row.sourceDetail)}</div>
            <a class="source-link" href="${escapeHtml(row.sourceUrl)}" target="_blank" rel="noopener">
              🔗 เปิดดูหน้าเว็บ ↗
            </a>
          </td>
        </tr>
      `;
    })
    .join('');

  const groundingHtml =
    res.groundingSources && res.groundingSources.length > 0
      ? `
        <div class="grounding-box">
          <strong>แหล่งข้อมูลเว็บไซต์อ้างอิงที่ตรวจพบ (${escapeHtml(res.checkedAt)}):</strong>
          ${res.groundingSources
            .slice(0, 6)
            .map(
              (g) =>
                `<a href="${escapeHtml(g.uri)}" target="_blank" rel="noopener">• ${escapeHtml(g.title)}</a>`
            )
            .join('')}
        </div>
      `
      : '';

  container.innerHTML = `
    <div class="result-card">
      <div class="detected-item-header">
        ${thumbHtml}
        <div style="flex:1;min-width:0;">
          <h2 class="detected-title">${escapeHtml(res.productName)}</h2>
          <div class="detected-meta">
            ${res.barcode ? `บาร์โค้ด: ${escapeHtml(res.barcode)} · ` : ''}${escapeHtml(res.identifiedBy || 'ค้นหาทุกห้าง')}
          </div>
        </div>
      </div>

      ${winnerHtml}

      <div class="profit-calc-bar">
        <span>ลองเทียบราคาขายหน้าร้านเรา (ไม่บังคับ):</span>
        <div>
          <input id="sellPriceTryInput" type="number" step="0.5" min="0" placeholder="${res.labelPrice ? escapeHtml(res.labelPrice) : 'เช่น 35'}" value="${escapeHtml(state.ourSellPrice)}" />
          <span>฿/${escapeHtml(res.unit)}</span>
        </div>
      </div>

      <table class="store-table">
        <thead>
          <tr>
            <th>ห้าง / ช่องทาง</th>
            <th>ราคาต่อ${escapeHtml(res.unit)}</th>
            <th>แหล่งที่มา & ลิงก์จริง</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>

      ${groundingHtml}
    </div>
  `;

  const sellInput = document.getElementById('sellPriceTryInput');
  if (sellInput) {
    sellInput.addEventListener('input', (e) => {
      state.ourSellPrice = e.target.value;
      renderResult();
      const nextInput = document.getElementById('sellPriceTryInput');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
      }
    });
  }
}

function speakCurrentComparison() {
  const res = state.currentResult;
  if (!res) {
    showToast('กรุณาสแกนหรือถ่ายรูปสินค้าก่อนฟังสรุปครับ');
    return;
  }
  if (!('speechSynthesis' in window)) {
    showToast('อุปกรณ์นี้ไม่รองรับการอ่านออกเสียง');
    return;
  }

  const found = res.rows.filter((r) => r.found && r.pricePerUnit !== null);
  let speechText = '';
  if (!found.length) {
    speechText = `สินค้า ${res.productName} ไม่พบราคาขายบนหน้าเว็บห้างหลักครับ${res.labelPrice ? ` แต่บนฉลากระบุราคา ${formatMoney(res.labelPrice)} บาทครับ` : ''}`;
  } else {
    const best = found[0];
    const others = found
      .slice(1, 4)
      .map((r) => `${r.shortName} ${formatMoney(r.pricePerUnit)} บาท`)
      .join(', ');
    speechText = `ผลเทียบราคา ${res.productName} ถูกที่สุดคือ ${best.shortName} ราคา ${formatMoney(best.pricePerUnit)} บาทต่อ${res.unit} อ้างอิงจาก${best.sourceDetail}ครับ${others ? ` รองลงมาคือ ${others} ครับ` : ''}`;
  }

  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(speechText);
  utter.lang = 'th-TH';
  utter.rate = 1.03;
  const thVoice = window.speechSynthesis
    .getVoices()
    .find((v) => v.lang && v.lang.toLowerCase().startsWith('th'));
  if (thVoice) utter.voice = thVoice;
  window.speechSynthesis.speak(utter);
  showToast('กำลังอ่านสรุปราคาเปรียบเทียบ...');
}

async function runBarcodeOrTextLookup(rawInput, sourceLabel = 'ค้นหาด้วยข้อความ/บาร์โค้ด') {
  const cleaned = (rawInput || '').trim();
  if (!cleaned) return;

  state.lastError = '';
  document.getElementById('queryInput').value = cleaned;
  const isBarcode = /^\d{8,14}$/.test(cleaned);
  const apiKey = getSavedGeminiKey();

  setLoading(
    true,
    isBarcode ? `กำลังเช็กบาร์โค้ด ${cleaned}...` : `กำลังค้นราคา "${cleaned}"...`,
    'กำลังเทียบราคาจาก แม็คโคร, โลตัส, บิ๊กซี, ท็อปส์, เซเว่น, Shopee และ Lazada'
  );

  try {
    let productName = isBarcode ? '' : cleaned;
    let unit = 'ชิ้น';
    let previewUrl = '';
    let identifiedBy = sourceLabel;

    if (isBarcode) {
      const offInfo = await lookupOpenFoodFacts(cleaned);
      if (offInfo) {
        productName = offInfo.productName;
        unit = offInfo.unit;
        previewUrl = offInfo.imageUrl;
        identifiedBy = `${sourceLabel} · ${offInfo.identifiedBy}`;
      }
    }

    const searchResult = await searchPricesAcrossAllStores(
      {
        productName: productName || cleaned,
        barcode: isBarcode ? cleaned : '',
        unit
      },
      apiKey
    );

    const finalObj = {
      ...searchResult,
      previewUrl,
      identifiedBy
    };

    state.currentResult = finalObj;
    pushRecentResult(finalObj);
    renderResult();
  } catch (err) {
    state.lastError = err.message || 'เกิดข้อผิดพลาดในการค้นหาราคา';
    renderResult();
    showToast(state.lastError);
  } finally {
    setLoading(false);
  }
}

async function runPhotoLookup(file) {
  const apiKey = getSavedGeminiKey();
  state.lastError = '';
  setLoading(true, 'กำลังอ่านฉลากสินค้าจากรูปที่เลือก...', 'กำลังย่อขนาดรูปและวิเคราะห์ชื่อสินค้า');

  let processed = null;
  try {
    processed = await processProductImage(file);

    if (!apiKey) {
      if (processed.detectedBarcode) {
        await runBarcodeOrTextLookup(processed.detectedBarcode, 'ตรวจพบบาร์โค้ดจากรูปถ่าย');
        if (state.currentResult) {
          state.currentResult.previewUrl = processed.previewUrl;
          renderResult();
        }
        return;
      }
      setLoading(false);
      document.getElementById('keyModal').classList.add('open');
      showToast('กรุณาใส่ Gemini API Key ฟรี เพื่อให้ AI อ่านรูปถ่ายสินค้าครับ');
      return;
    }

    const identified = await identifyProductFromImage(processed, apiKey);
    if (!identified.productName && !identified.barcode) {
      throw new Error('มองไม่เห็นชื่อสินค้าในรูป กรุณาเลือกรูปที่เห็นฉลากสินค้าชัดเจนครับ');
    }

    if (identified.labelPrice && !state.ourSellPrice) {
      state.ourSellPrice = String(identified.labelPrice);
    }

    document.getElementById('queryInput').value = identified.productName || identified.barcode;
    setLoading(
      true,
      `พบ "${identified.productName}"`,
      'กำลังค้นหาราคาเปรียบเทียบจากทุกห้างและร้านค้าออนไลน์...'
    );

    let searchResult;
    try {
      searchResult = await searchPricesAcrossAllStores(
        {
          productName: identified.productName,
          barcode: identified.barcode,
          unit: identified.unit,
          labelPrice: identified.labelPrice
        },
        apiKey
      );
    } catch (searchErr) {
      // แม้ค้นราคาออนไลน์มีปัญหา ก็ยังแสดงชื่อสินค้าที่อ่านได้จากรูป + ลิงก์ค้นตรงทุกห้างเสมอ!
      const qName = identified.productName || identified.barcode;
      searchResult = {
        productName: qName,
        barcode: identified.barcode,
        unit: identified.unit,
        labelPrice: identified.labelPrice,
        checkedAt: 'เมื่อสักครู่',
        usedLiveAi: false,
        groundingSources: [],
        rows: SUPERMARKETS.map((st) => ({
          storeCode: st.code,
          storeName: st.name,
          shortName: st.shortName,
          found: false,
          pricePerUnit: null,
          packDetail: `ค้นหาอัตโนมัติขัดข้อง (${searchErr.message}) กดเปิดเว็บโดยตรงได้`,
          sourceBadge: '[ลิงก์ค้นตรง]',
          sourceDetail: st.sourceTitle,
          sourceUrl: buildStoreSearchUrl(st, qName),
          directSearchUrl: buildStoreSearchUrl(st, qName)
        }))
      };
    }

    const finalObj = {
      ...searchResult,
      previewUrl: processed.previewUrl,
      identifiedBy: identified.identifiedBy
    };

    state.currentResult = finalObj;
    pushRecentResult(finalObj);
    renderResult();
  } catch (err) {
    state.lastError = err.message || 'อ่านรูปสินค้าไม่สำเร็จ';
    renderResult();
    showToast(state.lastError);
  } finally {
    setLoading(false);
  }
}

function bindEvents() {
  document.getElementById('photoInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await runPhotoLookup(file);
    e.target.value = '';
  });

  scanner = new BarcodeScannerController({
    videoElement: document.getElementById('barcodeVideo'),
    statusElement: document.getElementById('scannerStatus'),
    onDetected: (code) => {
      document.getElementById('scannerDrawer').classList.remove('open');
      runBarcodeOrTextLookup(code, `สแกนบาร์โค้ด ${code}`);
    }
  });

  document.getElementById('btnToggleBarcode').addEventListener('click', () => {
    const drawer = document.getElementById('scannerDrawer');
    const willOpen = !drawer.classList.contains('open');
    drawer.classList.toggle('open', willOpen);
    if (willOpen) {
      scanner.start();
    } else {
      scanner.stop();
    }
  });

  document.getElementById('btnCloseScanner').addEventListener('click', () => {
    scanner.stop();
    document.getElementById('scannerDrawer').classList.remove('open');
  });

  document.getElementById('manualLookupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = document.getElementById('queryInput').value;
    runBarcodeOrTextLookup(q, 'ค้นหาตรง');
  });

  document.getElementById('recentChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.js-recent-chip');
    if (!chip) return;
    const item = state.recentHistory[Number(chip.dataset.idx)];
    if (item) {
      state.currentResult = item;
      renderResult();
    }
  });

  document.getElementById('btnSpeakResult').addEventListener('click', speakCurrentComparison);

  const openModal = () => {
    document.getElementById('geminiKeyInput').value = getSavedGeminiKey();
    document.getElementById('keyModal').classList.add('open');
  };
  const closeModal = () => document.getElementById('keyModal').classList.remove('open');

  document.getElementById('btnOpenKeyModal').addEventListener('click', openModal);
  document.getElementById('btnBannerKey').addEventListener('click', openModal);
  document.getElementById('btnCloseKeyModal').addEventListener('click', closeModal);
  document.getElementById('keyModal').addEventListener('click', (e) => {
    if (e.target.id === 'keyModal') closeModal();
  });

  document.getElementById('btnSaveKey').addEventListener('click', () => {
    saveGeminiKey(document.getElementById('geminiKeyInput').value);
    refreshKeyBanner();
    closeModal();
    showToast('บันทึก Gemini API Key เรียบร้อยครับ');
  });
}

document.addEventListener('DOMContentLoaded', () => {
  refreshKeyBanner();
  bindEvents();
  renderResult();
});
