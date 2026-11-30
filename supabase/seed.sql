-- ============================================================================
-- ข้อมูลตั้งต้น (Seed Data): ห้างหลัก 4 แห่ง + ร้านส่งท้องถิ่น + สินค้าตัวอย่าง
-- รันต่อจากไฟล์ schema.sql ใน Supabase SQL Editor ได้เลย
-- ============================================================================

INSERT INTO public.stores (code, name, store_type, search_url_template, sort_order)
VALUES
    ('makro',  'แม็คโคร (Makro)',  'chain', 'https://www.makro.pro/th/c/search?q={query}', 1),
    ('lotuss', 'โลตัส (Lotus''s)', 'chain', 'https://www.lotuss.com/th/search/{query}', 2),
    ('bigc',   'บิ๊กซี (Big C)',   'chain', 'https://www.bigc.co.th/search?q={query}', 3),
    ('seven',  'เซเว่น (7-Eleven)', 'chain', 'https://www.allonline.7eleven.co.th/search/?q={query}', 4),
    ('local1', 'ร้านเจ๊หมวยค้าส่ง (ตลาดสด)', 'local', NULL, 10),
    ('local2', 'เฮียชัยยี่ปั๊วเครื่องดื่ม', 'local', NULL, 11)
ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    search_url_template = EXCLUDED.search_url_template,
    sort_order = EXCLUDED.sort_order;

-- เพิ่มสินค้าขายดีตัวอย่างสำหรับทดสอบระบบ
INSERT INTO public.products (barcode, name, category, unit, our_retail_price)
VALUES
    ('8850545000017', 'น้ำปลาทิพรส 700 มล.', 'เครื่องปรุง', 'ขวด', 35.00),
    ('8850987101083', 'มาม่าต้มยำกุ้ง 55 กรัม', 'อาหารแห้ง', 'ซอง', 7.00),
    ('8850250000310', 'กาแฟเบอร์ดี้ โรบัสต้า 180 มล.', 'เครื่องดื่ม', 'กระป๋อง', 17.00),
    ('8850210000114', 'น้ำมันถั่วเหลือง องุ่น 1 ลิตร', 'เครื่องปรุง', 'ขวด', 62.00),
    ('8851959132012', 'โค้ก รสออริจินัล 325 มล.', 'เครื่องดื่ม', 'กระป๋อง', 16.00)
ON CONFLICT (barcode) DO NOTHING;

-- เพิ่มประวัติราคาตัวอย่าง (ทั้ง [ซื้อจริง] และ [AI ค้นหา])
INSERT INTO public.price_history
    (product_id, store_id, buy_cost_per_unit, pack_price, pack_qty, retail_ref_price, source_type, input_method, promo_note, recorded_at)
SELECT
    p.id, s.id, 28.50, 342.00, 12, 33.00, 'actual_buy', 'ocr', 'ซื้อยกลัง 12 ขวด', NOW() - INTERVAL '2 days'
FROM public.products p, public.stores s
WHERE p.barcode = '8850545000017' AND s.code = 'makro';

INSERT INTO public.price_history
    (product_id, store_id, buy_cost_per_unit, pack_price, pack_qty, retail_ref_price, source_type, input_method, promo_note, recorded_at)
SELECT
    p.id, s.id, 29.00, 348.00, 12, NULL, 'actual_buy', 'manual', 'ส่งถึงหน้าร้าน', NOW() - INTERVAL '5 days'
FROM public.products p, public.stores s
WHERE p.barcode = '8850545000017' AND s.code = 'local1';

INSERT INTO public.price_history
    (product_id, store_id, buy_cost_per_unit, pack_price, pack_qty, retail_ref_price, source_type, input_method, promo_note, recorded_at)
SELECT
    p.id, s.id, 32.00, NULL, 1, 32.00, 'ai_search', 'ai', 'โปรออนไลน์หน้าเว็บ', NOW() - INTERVAL '1 day'
FROM public.products p, public.stores s
WHERE p.barcode = '8850545000017' AND s.code = 'lotuss';

-- ตัวอย่างสินค้ากำไรต่ำกว่า 10% เพื่อทดสอบการแจ้งเตือน (น้ำมันองุ่น ทุนขึ้นเป็น 57.50 ขาย 62.00 กำไร 7.26%)
INSERT INTO public.price_history
    (product_id, store_id, buy_cost_per_unit, pack_price, pack_qty, retail_ref_price, source_type, input_method, promo_note, recorded_at)
SELECT
    p.id, s.id, 57.50, 690.00, 12, 59.00, 'actual_buy', 'ocr', 'ต้นทุนล็อตใหม่ปรับขึ้น', NOW() - INTERVAL '1 day'
FROM public.products p, public.stores s
WHERE p.barcode = '8850210000114' AND s.code = 'makro';

-- ตัวอย่างสินค้าที่ข้อมูลเก่าเกิน 14 วัน เพื่อทดสอบการแจ้งเตือนเช็กราคาใหม่
INSERT INTO public.price_history
    (product_id, store_id, buy_cost_per_unit, pack_price, pack_qty, retail_ref_price, source_type, input_method, promo_note, recorded_at)
SELECT
    p.id, s.id, 13.50, 324.00, 24, 16.00, 'actual_buy', 'barcode', 'แพ็ค 24 กระป๋อง', NOW() - INTERVAL '18 days'
FROM public.products p, public.stores s
WHERE p.barcode = '8850250000310' AND s.code = 'local2';
