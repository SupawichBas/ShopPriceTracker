/**
 * สคริปต์ทางเลือกสำหรับ GitHub Actions (รันทุกวัน 19.00 น. เวลาไทย)
 * ดึงข้อมูลจาก Supabase คำนวณ Pre-Summary ตามกฎของร้าน แล้วบันทึกเป็น CSV
 * และส่งต่อไปยัง Google Apps Script Web App URL (ถ้าตั้งค่าไว้)
 */

import fs from 'node:fs';
import path from 'node:path';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const WEBHOOK_URL = process.env.APPS_SCRIPT_WEBHOOK_URL || '';

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.log('ยังไม่ได้ตั้งค่า SUPABASE_URL / SUPABASE_ANON_KEY ข้ามการซิงก์ออนไลน์');
  process.exit(0);
}

async function fetchTable(queryPath) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${queryPath}`, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      Accept: 'application/json'
    }
  });
  if (!res.ok) {
    throw new Error(`Supabase fetch failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function main() {
  const [products, stores, history] = await Promise.all([
    fetchTable('products?is_active=eq.true&order=name.asc'),
    fetchTable('stores?is_active=eq.true&order=sort_order.asc'),
    fetchTable('price_history?order=recorded_at.desc&limit=5000')
  ]);

  const storeMap = new Map(stores.map((s) => [s.id, s]));
  const latestMap = new Map();

  for (const row of history) {
    if (!storeMap.has(row.store_id)) continue;
    const key = `${row.product_id}::${row.store_id}::${row.source_type}`;
    if (!latestMap.has(key)) latestMap.set(key, row);
  }

  const now = new Date();
  const headers = [
    'บาร์โค้ด',
    'ชื่อสินค้า',
    'ราคาขายหน้าร้านเรา (บาท)',
    'ร้านต้นทุนถูกสุด [ซื้อจริง]',
    'ต้นทุนซื้อจริงถูกสุด (บาท)',
    'กำไรต่อชิ้น (บาท)',
    'อัตรากำไร (%)',
    'ราคาอ้างอิงต่ำสุด [AI ค้นหา]',
    'วันที่อัปเดตล่าสุด',
    'จุดที่ต้องระวัง'
  ];

  const rows = [headers];

  for (const p of products) {
    const entries = [...latestMap.entries()]
      .filter(([k]) => k.startsWith(`${p.id}::`))
      .map(([, v]) => v)
      .sort((a, b) => Number(a.buy_cost_per_unit) - Number(b.buy_cost_per_unit));

    const actuals = entries.filter((e) => e.source_type === 'actual_buy');
    const ais = entries.filter((e) => e.source_type === 'ai_search');
    const bestActual = actuals[0] || null;
    const bestAi = ais[0] || null;

    const ourRetail = Number(p.our_retail_price || 0);
    const bestCost = bestActual ? Number(bestActual.buy_cost_per_unit) : null;
    const profit = bestCost !== null ? round2(ourRetail - bestCost) : null;
    const margin = profit !== null && ourRetail > 0 ? round2((profit / ourRetail) * 100) : null;

    const latestRec = bestActual || bestAi;
    const ageDays = latestRec
      ? Math.floor((now.getTime() - new Date(latestRec.recorded_at).getTime()) / 86400000)
      : null;

    const warnings = [];
    if (!bestActual) warnings.push('ยังไม่มีราคา [ซื้อจริง]');
    if (margin !== null && margin < 10) warnings.push(`กำไรต่ำกว่า 10% (${margin}%)`);
    if (ageDays !== null && ageDays > 14) warnings.push(`ข้อมูลเก่าเกิน 14 วัน (${ageDays} วัน)`);

    rows.push([
      p.barcode || '-',
      p.name,
      ourRetail,
      bestActual ? `${storeMap.get(bestActual.store_id).name} [ซื้อจริง]` : '-',
      bestCost ?? '-',
      profit ?? '-',
      margin !== null ? `${margin}%` : '-',
      bestAi ? `${storeMap.get(bestAi.store_id).name} (${bestAi.buy_cost_per_unit} บ.) [AI ค้นหา]` : '-',
      latestRec ? latestRec.recorded_at.slice(0, 10) : '-',
      warnings.join(' / ') || 'ปกติ'
    ]);
  }

  const csvContent = '\uFEFF' + rows
    .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  const outPath = path.resolve('gemini-gem/latest_sync_output.csv');
  fs.writeFileSync(outPath, csvContent, 'utf8');
  console.log(`บันทึกไฟล์สรุปเรียบร้อย: ${outPath} (${products.length} รายการ)`);

  if (WEBHOOK_URL) {
    const resp = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows })
    });
    console.log(`ส่งข้อมูลไปยัง Apps Script Webhook สถานะ: ${resp.status}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
