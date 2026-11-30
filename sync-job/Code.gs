/**
 * ============================================================================
 * ระบบซิงก์สรุปราคาสินค้าเข้า Google Sheets อัตโนมัติ ทุกวันเวลา 19.00 น.
 * (Google Apps Script สำหรับผูกติดกับไฟล์ Google Sheets ของร้าน)
 * ============================================================================
 *
 * วิธีติดตั้ง (ทำครั้งเดียว ไม่เสียค่าใช้จ่าย):
 * 1. สร้างไฟล์ Google Sheets ใหม่บน Google Drive ตั้งชื่อเช่น "สรุปราคาสินค้าร้านเรา"
 * 2. ไปที่เมนู ส่วนขยาย (Extensions) > Apps Script
 * 3. ลบโค้ดเดิมออก แล้ววางโค้ดไฟล์นี้ทั้งหมดลงไป กดบันทึก (ไอคอนแผ่นดิสก์)
 * 4. ไปที่เมนูด้านซ้าย การตั้งค่าโปรเจกต์ (Project Settings ไอคอนฟันเฟือง)
 *    เลื่อนลงล่างสุดหัวข้อ คุณสมบัติสคริปต์ (Script Properties) กดเพิ่ม 2 ค่า:
 *      - SUPABASE_URL      = https://xxxxxxxxxxxx.supabase.co
 *      - SUPABASE_ANON_KEY = eyJhbGciOiJIUzI1NiIsInR5cCI6...
 * 5. กลับมาหน้าโค้ด เลือกฟังก์ชัน `setupDaily1900Trigger` ด้านบน แล้วกด "เรียกใช้ (Run)"
 *    (กดอนุญาตสิทธิ์ครั้งแรกครั้งเดียว ระบบจะตั้งเวลาทำงานอัตโนมัติทุกวันเวลา 19.00 น.)
 * 6. แชร์ไฟล์ Google Sheets นี้ให้คนในบ้านแบบ "ผู้มีสิทธิ์อ่าน (Viewer / View Only)"
 *    เพื่อให้เชื่อมต่อถาม-ตอบผ่าน Gemini (Gem) ได้อย่างปลอดภัย ไม่เผลอลบข้อมูล
 */

const SUMMARY_SHEET_NAME = 'สรุปรายงานประจำวัน';
const DETAIL_SHEET_NAME = 'เทียบราคารายร้าน';
const STALE_DAYS_LIMIT = 14;
const LOW_MARGIN_PERCENT = 10;
const RETAIL_DIFF_WARN_BAHT = 3; // เตือนเมื่อเราขายแพงกว่าห้างเกิน 3 บาท หรือแพงกว่า >10%

/**
 * ฟังก์ชันหลัก: ดึงข้อมูลจาก Supabase คำนวณ Pre-Summary และเขียนลง Google Sheets
 */
function syncSupabaseToSheets() {
  const props = PropertiesService.getScriptProperties();
  const supabaseUrl = (props.getProperty('SUPABASE_URL') || '').replace(/\/+$/, '');
  const supabaseKey = props.getProperty('SUPABASE_ANON_KEY') || '';

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('กรุณาตั้งค่า SUPABASE_URL และ SUPABASE_ANON_KEY ใน Script Properties ก่อนรันสคริปต์');
  }

  const products = fetchSupabaseTable_(supabaseUrl, supabaseKey, 'products?is_active=eq.true&order=name.asc');
  const stores = fetchSupabaseTable_(supabaseUrl, supabaseKey, 'stores?is_active=eq.true&order=sort_order.asc');
  const history = fetchSupabaseTable_(supabaseUrl, supabaseKey, 'price_history?order=recorded_at.desc&limit=5000');

  const storeMap = {};
  stores.forEach(function (s) {
    storeMap[s.id] = s;
  });

  // เก็บเฉพาะราคาล่าสุดของแต่ละ (สินค้า + ร้านค้า + ประเภทแหล่งข้อมูล)
  const latestMap = {};
  history.forEach(function (row) {
    if (!storeMap[row.store_id]) return;
    const key = row.product_id + '::' + row.store_id + '::' + row.source_type;
    if (!latestMap[key]) {
      latestMap[key] = row;
    }
  });

  const now = new Date();
  const tz = 'Asia/Bangkok';
  const syncTimestamp = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm');

  const summaryRows = [];
  const detailRows = [];

  products.forEach(function (product) {
    const productEntries = Object.keys(latestMap)
      .filter(function (k) { return k.indexOf(product.id + '::') === 0; })
      .map(function (k) { return latestMap[k]; })
      .sort(function (a, b) { return Number(a.buy_cost_per_unit) - Number(b.buy_cost_per_unit); });

    const actualEntries = productEntries.filter(function (e) { return e.source_type === 'actual_buy'; });
    const aiEntries = productEntries.filter(function (e) { return e.source_type === 'ai_search'; });

    const bestActual = actualEntries.length > 0 ? actualEntries[0] : null;
    const bestAi = aiEntries.length > 0 ? aiEntries[0] : null;

    const ourRetail = Number(product.our_retail_price || 0);
    const bestActualCost = bestActual ? Number(bestActual.buy_cost_per_unit) : null;
    const profitBaht = bestActualCost !== null ? round2_(ourRetail - bestActualCost) : null;
    const profitPct = (profitBaht !== null && ourRetail > 0) ? round2_((profitBaht / ourRetail) * 100) : null;

    // เทียบราคาขายปลีกหน้าร้านเรากับราคาปลีกห้างหลัก
    const chainDiffTexts = [];
    let isHigherThanChain = false;
    productEntries.forEach(function (entry) {
      const store = storeMap[entry.store_id];
      if (!store || store.store_type !== 'chain') return;
      const refPrice = entry.retail_ref_price !== null && entry.retail_ref_price !== undefined
        ? Number(entry.retail_ref_price)
        : (entry.source_type === 'ai_search' ? Number(entry.buy_cost_per_unit) : null);
      if (refPrice === null || isNaN(refPrice) || refPrice <= 0) return;

      const diff = round2_(ourRetail - refPrice);
      if (diff > 0) {
        chainDiffTexts.push(store.name + ': เราแพงกว่า ' + diff + ' บ. (ห้าง ' + refPrice + ' บ.)');
        if (diff > RETAIL_DIFF_WARN_BAHT || (diff / refPrice) > 0.10) {
          isHigherThanChain = true;
        }
      } else if (diff < 0) {
        chainDiffTexts.push(store.name + ': เราถูกกว่า ' + Math.abs(diff) + ' บ. (ห้าง ' + refPrice + ' บ.)');
      } else {
        chainDiffTexts.push(store.name + ': ราคาเท่ากัน (' + refPrice + ' บ.)');
      }
    });

    // ตรวจสอบวันอัปเดตล่าสุดและจุดต้องระวัง
    const latestDateObj = bestActual ? new Date(bestActual.recorded_at) : (bestAi ? new Date(bestAi.recorded_at) : null);
    const ageDays = latestDateObj ? Math.floor((now.getTime() - latestDateObj.getTime()) / (1000 * 60 * 60 * 24)) : null;
    const latestDateStr = latestDateObj ? Utilities.formatDate(latestDateObj, tz, 'yyyy-MM-dd') : 'ยังไม่มีข้อมูล';

    const warnings = [];
    if (!bestActual) {
      warnings.push('ยังไม่มีราคา [ซื้อจริง] สำหรับคิดกำไร');
    } else {
      if (profitPct !== null && profitPct < LOW_MARGIN_PERCENT) {
        warnings.push('กำไรต่ำกว่า 10% (' + profitPct + '%) ควรเช็กต้นทุน/ปรับราคา');
      }
      if (ageDays !== null && ageDays > STALE_DAYS_LIMIT) {
        warnings.push('ข้อมูลเก่าเกิน 14 วัน (' + ageDays + ' วัน) ควรเช็กราคาใหม่');
      }
    }
    if (isHigherThanChain) {
      warnings.push('ราคาขายหน้าร้านสูงกว่าห้างมาก ควรตรวจสอบ');
    }

    summaryRows.push([
      product.barcode || '-',
      product.name,
      product.category || 'ทั่วไป',
      product.unit || 'ชิ้น',
      ourRetail,
      bestActual ? storeMap[bestActual.store_id].name + ' [ซื้อจริง]' : 'ยังไม่มีข้อมูล [ซื้อจริง]',
      bestActualCost !== null ? bestActualCost : '-',
      profitBaht !== null ? profitBaht : '-',
      profitPct !== null ? profitPct + '%' : '-',
      bestAi ? storeMap[bestAi.store_id].name + ' (' + Number(bestAi.buy_cost_per_unit) + ' บ.) [AI ค้นหา]' : '-',
      chainDiffTexts.length > 0 ? chainDiffTexts.join(' | ') : 'ยังไม่มีราคาปลีกห้างเปรียบเทียบ',
      latestDateStr,
      ageDays !== null ? ageDays : '-',
      warnings.length > 0 ? warnings.join(' / ') : 'ปกติ',
      syncTimestamp
    ]);

    // บันทึกรายละเอียดทุกร้านเรียงจากถูกสุดไปแพงสุดลงแท็บที่ 2
    productEntries.forEach(function (entry, idx) {
      const store = storeMap[entry.store_id];
      const recDate = new Date(entry.recorded_at);
      const entryAge = Math.floor((now.getTime() - recDate.getTime()) / (1000 * 60 * 60 * 24));
      const sourceLabel = entry.source_type === 'actual_buy' ? '[ซื้อจริง]' : '[AI ค้นหา]';
      const refPrice = entry.retail_ref_price !== null && entry.retail_ref_price !== undefined ? Number(entry.retail_ref_price) : '-';
      const diffVsOur = (typeof refPrice === 'number' && refPrice > 0) ? round2_(ourRetail - refPrice) : '-';

      detailRows.push([
        product.name,
        idx + 1,
        store.name,
        store.store_type === 'chain' ? 'ห้างหลัก' : 'ร้านส่งท้องถิ่น',
        sourceLabel,
        Number(entry.buy_cost_per_unit),
        ourRetail,
        refPrice,
        diffVsOur,
        Utilities.formatDate(recDate, tz, 'yyyy-MM-dd'),
        entryAge,
        entryAge > STALE_DAYS_LIMIT ? 'เก่าเกิน 14 วัน ควรเช็กใหม่' : 'ข้อมูลเป็นปัจจุบัน',
        entry.promo_note || '-'
      ]);
    });
  });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  writeSheetData_(
    ss,
    SUMMARY_SHEET_NAME,
    [
      'บาร์โค้ด',
      'ชื่อสินค้า',
      'หมวดหมู่',
      'หน่วยนับ',
      'ราคาขายหน้าร้านเรา (บาท)',
      'ร้านต้นทุนถูกสุด [ซื้อจริง]',
      'ต้นทุนซื้อจริงถูกสุด (บาท)',
      'กำไรต่อชิ้น (บาท)',
      'อัตรากำไร (%)',
      'ราคาอ้างอิงต่ำสุด [AI ค้นหา]',
      'เทียบราคาขายปลีกหน้าร้านกับห้าง',
      'วันที่อัปเดตล่าสุด',
      'อายุข้อมูล (วัน)',
      'จุดที่ต้องระวัง / คำเตือน',
      'เวลาซิงก์ระบบล่าสุด'
    ],
    summaryRows
  );

  writeSheetData_(
    ss,
    DETAIL_SHEET_NAME,
    [
      'ชื่อสินค้า',
      'ลำดับความถูก',
      'ชื่อร้านค้า',
      'ประเภทร้าน',
      'ประเภทแหล่งข้อมูล',
      'ราคาต้นทุนต่อชิ้น (บาท)',
      'ราคาขายหน้าร้านเรา (บาท)',
      'ราคาขายปลีกหน้าห้าง (บาท)',
      'ส่วนต่างร้านเราเทียบห้าง (บาท)',
      'วันที่อัปเดตล่าสุด',
      'อายุข้อมูล (วัน)',
      'สถานะความสดของข้อมูล',
      'หมายเหตุโปรโมชัน / ขนาดแพ็ค'
    ],
    detailRows
  );
}

/**
 * รันฟังก์ชันนี้เพียงครั้งเดียวเพื่อตั้งเวลาซิงก์อัตโนมัติทุกวันช่วง 19.00 น. (เวลาไทย)
 */
function setupDaily1900Trigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'syncSupabaseToSheets') {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('syncSupabaseToSheets')
    .timeBased()
    .inTimezone('Asia/Bangkok')
    .everyDays(1)
    .atHour(19)
    .nearMinute(0)
    .create();

  Logger.log('ตั้งเวลาซิงก์อัตโนมัติทุกวันเวลา 19.00 น. เรียบร้อยแล้ว');
}

function fetchSupabaseTable_(baseUrl, apiKey, queryPath) {
  const url = baseUrl + '/rest/v1/' + queryPath;
  const response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: {
      apikey: apiKey,
      Authorization: 'Bearer ' + apiKey,
      Accept: 'application/json'
    },
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const body = response.getContentText();
  if (status < 200 || status >= 300) {
    throw new Error('ดึงข้อมูลจาก Supabase ไม่สำเร็จ (' + status + '): ' + body);
  }
  return JSON.parse(body);
}

function writeSheetData_(ss, sheetName, headers, rows) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(1, 1, 1, headers.length)
    .setFontWeight('bold')
    .setBackground('#1e3a8a')
    .setFontColor('#ffffff');

  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, headers.length);
}

function round2_(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}
