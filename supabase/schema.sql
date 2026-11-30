-- ============================================================================
-- ระบบเปรียบเทียบราคาซื้อ-ขายสินค้า สำหรับร้านค้าปลีกครอบครัว
-- Database Schema สำหรับ Supabase (PostgreSQL Free Tier)
-- วิธีใช้: คัดลอกไฟล์นี้ไปรันในเมนู SQL Editor ของ Supabase แล้วกด Run
-- ============================================================================

-- 1. ตารางร้านค้า (stores): เก็บทั้งห้างหลักและร้านส่งท้องถิ่น
CREATE TABLE IF NOT EXISTS public.stores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE,
    name TEXT NOT NULL,
    store_type TEXT NOT NULL DEFAULT 'local' CHECK (store_type IN ('chain', 'local')),
    search_url_template TEXT, -- ใช้ {query} แทนคำค้นหาหรือบาร์โค้ด เช่น https://www.makro.pro/th/c/search?q={query}
    sort_order INT NOT NULL DEFAULT 100,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. ตารางสินค้า (products): เก็บรายการสินค้าและราคาขายปลีกหน้าร้านเรา
CREATE TABLE IF NOT EXISTS public.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    barcode TEXT UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'ของใช้ทั่วไป',
    unit TEXT NOT NULL DEFAULT 'ชิ้น',
    our_retail_price NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (our_retail_price >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. ตารางประวัติราคา (price_history): แยกชัดเจนระหว่าง [ซื้อจริง] และ [AI ค้นหา]
CREATE TABLE IF NOT EXISTS public.price_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    buy_cost_per_unit NUMERIC(10, 2) NOT NULL CHECK (buy_cost_per_unit >= 0),
    pack_price NUMERIC(10, 2),
    pack_qty INT NOT NULL DEFAULT 1 CHECK (pack_qty >= 1),
    retail_ref_price NUMERIC(10, 2) CHECK (retail_ref_price IS NULL OR retail_ref_price >= 0),
    source_type TEXT NOT NULL CHECK (source_type IN ('actual_buy', 'ai_search')),
    input_method TEXT NOT NULL DEFAULT 'manual' CHECK (input_method IN ('manual', 'barcode', 'ocr', 'ai')),
    promo_note TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- สร้าง Index เพื่อให้ค้นหาและดึงราคาล่าสุดได้รวดเร็ว
CREATE INDEX IF NOT EXISTS idx_products_barcode ON public.products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_active ON public.products(is_active);
CREATE INDEX IF NOT EXISTS idx_price_history_lookup
    ON public.price_history(product_id, store_id, source_type, recorded_at DESC);

-- Trigger อัปเดตเวลาแก้ไขสินค้าอัตโนมัติ
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at
BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- Views ช่วยสรุปราคาล่าสุดต่อร้าน และคำนวณกำไรตามกฎเหล็กของร้าน
-- กฎเหล็ก: คำนวณกำไรจาก [ซื้อจริง] (actual_buy) ที่ถูกที่สุดเท่านั้น!
-- ============================================================================

CREATE OR REPLACE VIEW public.v_latest_store_prices AS
SELECT DISTINCT ON (ph.product_id, ph.store_id, ph.source_type)
    ph.id,
    ph.product_id,
    p.barcode,
    p.name AS product_name,
    p.category,
    p.unit,
    p.our_retail_price,
    ph.store_id,
    s.name AS store_name,
    s.store_type,
    ph.buy_cost_per_unit,
    ph.pack_price,
    ph.pack_qty,
    ph.retail_ref_price,
    ph.source_type,
    CASE
        WHEN ph.source_type = 'actual_buy' THEN '[ซื้อจริง]'
        ELSE '[AI ค้นหา]'
    END AS source_label,
    ph.input_method,
    ph.promo_note,
    ph.recorded_at,
    EXTRACT(DAY FROM (NOW() - ph.recorded_at))::INT AS age_days,
    (EXTRACT(DAY FROM (NOW() - ph.recorded_at)) > 14) AS is_stale
FROM public.price_history ph
JOIN public.products p ON p.id = ph.product_id AND p.is_active = TRUE
JOIN public.stores s ON s.id = ph.store_id AND s.is_active = TRUE
ORDER BY ph.product_id, ph.store_id, ph.source_type, ph.recorded_at DESC;

-- ============================================================================
-- ตั้งค่า Row Level Security (RLS) เบื้องต้นสำหรับร้านครอบครัว
-- หมายเหตุ: ช่วงเริ่มต้นสามารถใช้ Anon Key ของโปรเจกต์ส่วนตัวได้ทันที
-- หากต้องการล็อกสิทธิ์เพิ่มในอนาคต สามารถเปลี่ยน TO authenticated ได้
-- ============================================================================
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow family app access stores" ON public.stores;
CREATE POLICY "Allow family app access stores"
    ON public.stores FOR ALL
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Allow family app access products" ON public.products;
CREATE POLICY "Allow family app access products"
    ON public.products FOR ALL
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Allow family app access price_history" ON public.price_history;
CREATE POLICY "Allow family app access price_history"
    ON public.price_history FOR ALL
    USING (true)
    WITH CHECK (true);
