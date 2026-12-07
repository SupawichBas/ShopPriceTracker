/**
 * หน้าควบคุมหลัก (เลือกร้านที่จะเทียบราคาก่อนสแกน/ถ่ายรูป/ค้นหาได้อิสระ)
 */

import {
  SUPERMARKETS,
  getDailyQuotaUsage,
  checkCooldownGuard,
  loadSelectedStoreCodes,
  saveSelectedStoreCodes,
  buildStoreSearchUrl,
  checkServerKeyStatus,
  processProductImage,
  lookupOpenFoodFacts,
  identifyProductFromImage,
  searchPricesAcrossAllStores
} from './storeSearchService.js';

import { BarcodeScannerController } from './scanner.js';

const state = {
  selectedStoreCodes: loadSelectedStoreCodes(),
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
  showToast._t = setTimeout(() => el.classList.remove('show'), 3000);
}

function getSelectedStoreNamesText() {
  const set = new Set(state.selectedStoreCodes);
  return SUPERMARKETS.filter((s) => set.has(s.code))
    .map((s) => s.shortName)
    .join(', ');
}

function renderQuotaBadge() {
  const q = getDailyQuotaUsage();
  const el = document.getElementById('dailyQuotaBadge');
  if (el) {
    el.textContent = `${q.used} / ${q.limit} ครั้ง`;
  }
}

function renderStoreSelectorChips() {
  const container = document.getElementById('storeSelectorChips');
  const selectedSet = new Set(state.selectedStoreCodes);
  container.innerHTML = SUPERMARKETS.map((st) => {
    const isSelected = selectedSet.has(st.code);
    return `
      <button
        type="button"
        class="store-toggle-chip ${isSelected ? 'selected' : ''}"
        data-store-code="${escapeHtml(st.code)}"
        aria-pressed="${isSelected}"
      >
        <span>${isSelected ? '✓' : '+'}</span>
        <span>${escapeHtml(st.shortName)}</span>
      </button>
    `;
  }).join('');
}

function setLoading(isLoading, title = '', sub = '') {
  const box = document.getElementById('loadingBox');
  box.style.display = isLoading ? 'block' : 'none';
  if (title) document.getElementById('loadingTitle').textContent = title;
  if (sub) document.getElementById('loadingSub').textContent = sub;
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
        <strong style="color:var(--text);">พร้อมสแกนสินค้า</strong>
        <div style="font-size:0.82rem;margin-top:4px;">
          ติ๊กเลือกร้านด้านบน แล้วกด <strong>ถ่ายรูป</strong> / <strong>เลือกรูป</strong> หรือ <strong>สแกนบาร์โค้ด</strong> เพื่อเทียบราคาได้ทันทีครับ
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
        <span>ไม่พบสินค้าชิ้นนี้วางขายบนหน้าเว็บของร้านที่เลือกไว้${labelNote} สามารถกดปุ่มด้านขวาเพื่อเปิดค้นในแต่ละเว็บโดยตรงได้ครับ</span>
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
            ${res.barcode ? `บาร์โค้ด: ${escapeHtml(res.barcode)} · ` : ''}${escapeHtml(res.identifiedBy || 'ค้นหาตามร้านที่เลือก')}${res.fromCache ? ' · ⚡ ดึงจากความจำวันนี้ (ไม่ใช้โควตา)' : ''}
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
            <th>ร้านที่เลือก (${res.rows.length})</th>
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
    speechText = `สินค้า ${res.productName} ไม่พบราคาขายบนหน้าเว็บของร้านที่เลือกไว้ครับ${res.labelPrice ? ` แต่บนฉลากระบุราคา ${formatMoney(res.labelPrice)} บาทครับ` : ''}`;
  } else {
    const best = found[0];
    const others = found
      .slice(1, 4)
      .map((r) => `${r.shortName} ${formatMoney(r.pricePerUnit)} บาท`)
      .join(', ');
    speechText = `ผลเทียบราคา ${res.productName} จากร้านที่เลือก ถูกที่สุดคือ ${best.shortName} ราคา ${formatMoney(best.pricePerUnit)} บาทต่อ${res.unit} อ้างอิงจาก${best.sourceDetail}ครับ${others ? ` รองลงมาคือ ${others} ครับ` : ''}`;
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

async function runBarcodeOrTextLookup(rawInput, sourceLabel = 'ค้นหาตามร้านที่เลือก') {
  const cleaned = (rawInput || '').trim();
  if (!cleaned) return;

  try {
    checkCooldownGuard();
  } catch (cdErr) {
    showToast(cdErr.message);
    return;
  }

  state.lastError = '';
  document.getElementById('queryInput').value = cleaned;
  const isBarcode = /^\d{8,14}$/.test(cleaned);

  setLoading(
    true,
    isBarcode ? `กำลังเช็กบาร์โค้ด ${cleaned}...` : `กำลังค้นราคา "${cleaned}"...`,
    `กำลังเทียบราคาจาก: ${getSelectedStoreNamesText()}`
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

    const searchResult = await searchPricesAcrossAllStores({
      productName: productName || cleaned,
      barcode: isBarcode ? cleaned : '',
      unit,
      selectedStoreCodes: state.selectedStoreCodes
    });

    const finalObj = {
      ...searchResult,
      previewUrl,
      identifiedBy
    };

    state.currentResult = finalObj;
    pushRecentResult(finalObj);
    renderQuotaBadge();
    renderResult();
  } catch (err) {
    renderQuotaBadge();
    state.lastError = err.message || 'เกิดข้อผิดพลาดในการค้นหาราคา';
    renderResult();
    showToast(state.lastError);
  } finally {
    setLoading(false);
  }
}

async function runPhotoLookup(file) {
  try {
    checkCooldownGuard();
  } catch (cdErr) {
    showToast(cdErr.message);
    return;
  }

  state.lastError = '';
  setLoading(true, 'กำลังอ่านฉลากสินค้าจากรูปที่เลือก...', 'กำลังย่อขนาดรูปและวิเคราะห์ชื่อสินค้า');

  let processed = null;
  try {
    processed = await processProductImage(file);
    const identified = await identifyProductFromImage(processed);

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
      `กำลังค้นหาราคาจาก: ${getSelectedStoreNamesText()}...`
    );

    let searchResult;
    try {
      searchResult = await searchPricesAcrossAllStores({
        productName: identified.productName,
        barcode: identified.barcode,
        unit: identified.unit,
        labelPrice: identified.labelPrice,
        selectedStoreCodes: state.selectedStoreCodes
      });
    } catch (searchErr) {
      const qName = identified.productName || identified.barcode;
      const chosenSet = new Set(state.selectedStoreCodes);
      const activeStores = SUPERMARKETS.filter((s) => chosenSet.has(s.code));
      searchResult = {
        productName: qName,
        barcode: identified.barcode,
        unit: identified.unit,
        labelPrice: identified.labelPrice,
        checkedAt: 'เมื่อสักครู่',
        usedLiveAi: false,
        groundingSources: [],
        rows: activeStores.map((st) => ({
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
    renderQuotaBadge();
    renderResult();
  } catch (err) {
    renderQuotaBadge();
    state.lastError = err.message || 'อ่านรูปสินค้าไม่สำเร็จ';
    renderResult();
    showToast(state.lastError);
  } finally {
    setLoading(false);
  }
}

function bindEvents() {
  // เลือก/ยกเลิกร้านค้าที่จะเทียบราคา
  document.getElementById('storeSelectorChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.store-toggle-chip');
    if (!chip) return;
    const code = chip.dataset.storeCode;
    const currentSet = new Set(state.selectedStoreCodes);

    if (currentSet.has(code)) {
      if (currentSet.size <= 1) {
        showToast('กรุณาเลือกร้านที่จะเทียบอย่างน้อย 1 ร้านครับ');
        return;
      }
      currentSet.delete(code);
    } else {
      currentSet.add(code);
    }

    state.selectedStoreCodes = saveSelectedStoreCodes([...currentSet]);
    renderStoreSelectorChips();
  });

  document.getElementById('btnSelectChainsOnly').addEventListener('click', () => {
    const chainCodes = SUPERMARKETS.filter((s) => s.isPhysicalChain).map((s) => s.code);
    state.selectedStoreCodes = saveSelectedStoreCodes(chainCodes);
    renderStoreSelectorChips();
    showToast('เลือกเฉพาะ 5 ห้างหลักเรียบร้อยครับ');
  });

  document.getElementById('btnSelectAllStores').addEventListener('click', () => {
    const allCodes = SUPERMARKETS.map((s) => s.code);
    state.selectedStoreCodes = saveSelectedStoreCodes(allCodes);
    renderStoreSelectorChips();
    showToast('เลือกร้านค้าครบทั้ง 7 ช่องทางแล้วครับ');
  });

  const handleImageSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await runPhotoLookup(file);
    e.target.value = '';
  };

  document.getElementById('photoInput').addEventListener('change', handleImageSelect);
  document.getElementById('galleryInput').addEventListener('change', handleImageSelect);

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

  document.getElementById('btnForceRefresh').addEventListener('click', async () => {
    showToast('กำลังรีเฟรชและล้างแคชเก่า...');
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
    } catch {
      // ignore
    }
    const url = new URL(window.location.href);
    url.searchParams.set('_r', String(Date.now()));
    window.location.replace(url.toString());
  });
}

const INSTALL_DISMISSED_KEY = 'fsp_install_dismissed_v1';
let deferredInstallPrompt = null;

/**
 * ตรวจจับการเปิดลิงก์จากในแชท LINE:
 * 1. เด้งออกไปยังเบราว์เซอร์หลัก (Chrome/Safari) อัตโนมัติด้วย ?openExternalBrowser=1
 * 2. หาก LINE ยังไม่เด้งออก แสดงแถบพร้อมปุ่มบังคับเปิดใน Chrome (Android Intent) และวิธีเปิดบน iPhone
 */
function handleLineInAppBrowser() {
  const ua = navigator.userAgent || '';
  const isLine = /\bLine\//i.test(ua);
  if (!isLine) return false;

  const url = new URL(window.location.href);
  if (url.searchParams.get('openExternalBrowser') !== '1') {
    url.searchParams.set('openExternalBrowser', '1');
    window.location.replace(url.toString());
    return true;
  }

  const isAndroid = /android/i.test(ua);
  const banner = document.getElementById('lineBrowserBanner');
  const desc = document.getElementById('lineBrowserDesc');
  const btn = document.getElementById('btnOpenInChrome');

  if (banner) {
    if (isAndroid) {
      desc.textContent =
        'คุณกำลังเปิดผ่านหน้าต่าง LINE กดปุ่มด้านล่างเพื่อย้ายไปเปิดใน Chrome และติดตั้งแอปลงเครื่องได้เลยครับ';
      btn.textContent = '🚀 เปิดใน Chrome ทันที';
      btn.addEventListener('click', () => {
        const cleanPath = `${window.location.host}${window.location.pathname}`;
        window.location.href = `intent://${cleanPath}#Intent;scheme=https;package=com.android.chrome;end`;
      });
    } else {
      desc.textContent =
        'คุณกำลังเปิดผ่านหน้าต่าง LINE กรุณาแตะปุ่มมุมขวาล่างแล้วเลือก "เปิดใน Safari" เพื่อติดตั้งแอปลงหน้าจอโฮมครับ';
      btn.textContent = '🌐 เปิดใน Safari';
      btn.addEventListener('click', () => {
        window.location.href = `${window.location.origin}${window.location.pathname}?openExternalBrowser=1`;
      });
    }
    banner.style.display = 'flex';
  }
  return true;
}

function setupPwaInstallPrompt() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    let swReloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swReloading) return;
      swReloading = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        // เช็กอัปเดตอัตโนมัติทุกครั้งที่สลับกลับมาเปิดแอปบนมือถือ
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (isStandalone) return;

  let dismissed = false;
  try {
    dismissed = localStorage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    dismissed = false;
  }
  if (dismissed) return;

  const banner = document.getElementById('installBanner');
  const titleEl = document.getElementById('installBannerTitle');
  const descEl = document.getElementById('installBannerDesc');
  const installBtn = document.getElementById('btnInstallApp');
  const dismissBtn = document.getElementById('btnDismissInstall');

  const showBanner = (platform) => {
    if (!banner) return;
    if (platform === 'ios') {
      titleEl.textContent = '📲 ติดตั้งแอปไว้บนหน้าจอโฮม iPhone';
      descEl.textContent = 'แตะปุ่ม แชร์ (⬆️) ด้านล่าง แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" เพื่อเข้าใช้งานไวเหมือนแอปจริง';
      installBtn.style.display = 'none';
      dismissBtn.textContent = 'เข้าใจแล้ว';
    } else {
      titleEl.textContent = '📲 ติดตั้งแอปไว้บนหน้าจอมือถือ';
      descEl.textContent = 'กดครั้งเดียวเพื่อติดตั้งไอคอนไว้หน้าจอ เปิดกล้องสแกนได้ทันที';
      installBtn.style.display = 'inline-block';
      dismissBtn.textContent = 'ไว้ทีหลัง';
    }
    banner.style.display = 'flex';
  };

  // Android / Chrome / Edge: ดักจับเหตุการณ์ชวนติดตั้งแอปอัตโนมัติ
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    showBanner('android');
  });

  // iPhone / iPad (iOS Safari): แสดงวิธีเพิ่มลงหน้าจอโฮมอัตโนมัติในครั้งแรก
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  if (isIos) {
    showBanner('ios');
  }

  installBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (outcome === 'accepted') {
      banner.style.display = 'none';
      showToast('กำลังติดตั้งแอปลงหน้าจอมือถือครับ...');
    }
  });

  dismissBtn.addEventListener('click', () => {
    banner.style.display = 'none';
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  });

  window.addEventListener('appinstalled', () => {
    banner.style.display = 'none';
    showToast('🎉 ติดตั้งแอปลงหน้าจอมือถือเรียบร้อยแล้วครับ!');
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const isInLine = handleLineInAppBrowser();
  if (!isInLine) {
    setupPwaInstallPrompt();
  }
  renderQuotaBadge();
  renderStoreSelectorChips();
  bindEvents();
  renderResult();
  const isReady = await checkServerKeyStatus();
  document.getElementById('serverConfigNotice').style.display = isReady ? 'none' : 'flex';
});
