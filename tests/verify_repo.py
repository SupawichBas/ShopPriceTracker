"""
สคริปต์ตรวจสอบความเรียบร้อยและความปลอดภัยของโปรเจกต์ก่อนนำขึ้น Git
"""

import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SECRET_PATTERNS = [
    (r'AIzaSy[0-9A-Za-z_-]{20,}', 'Google Gemini API Key'),
    (r'sb_secret_[0-9A-Za-z_-]{15,}', 'Supabase Secret Key'),
    (r'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[0-9A-Za-z_-]{20,}', 'Hardcoded JWT Key'),
]


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

    errors = []

    # 1. ตรวจหา API Keys / Secrets ในไฟล์ทั้งหมด (ยกเว้น .env ในเครื่องซึ่งอยู่ใน .gitignore)
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in ('.git', '__pycache__', 'node_modules')]
        for fn in filenames:
            if fn == '.env':
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, ROOT)
            try:
                with open(full, 'r', encoding='utf-8') as f:
                    content = f.read()
            except Exception:
                continue

            for pat, label in SECRET_PATTERNS:
                if re.search(pat, content):
                    errors.append(f'พบ {label} ตกค้างในไฟล์ {rel}')

    # 2. ตรวจสอบ JSON (manifest.json, package.json, vercel.json)
    for jf in ('manifest.json', 'package.json', 'vercel.json'):
        p = os.path.join(ROOT, jf)
        try:
            with open(p, 'r', encoding='utf-8') as f:
                json.load(f)
        except Exception as e:
            errors.append(f'ไฟล์ {jf} รูปแบบ JSON ไม่ถูกต้อง: {e}')

    # 3. ตรวจสอบไฟล์หลังบ้าน Vercel (api/gemini.js)
    if not os.path.isfile(os.path.join(ROOT, 'api', 'gemini.js')):
        errors.append('ไม่พบไฟล์หลังบ้าน api/gemini.js')

    # 4. ตรวจสอบความตรงกันของ DOM IDs ระหว่าง index.html กับ js/app.js
    with open(os.path.join(ROOT, 'index.html'), 'r', encoding='utf-8') as f:
        html = f.read()
    with open(os.path.join(ROOT, 'js', 'app.js'), 'r', encoding='utf-8') as f:
        app_js = f.read()

    dynamic_ids = {'sellPriceTryInput'}
    used_ids = set(re.findall(r"getElementById\('([^']+)'\)", app_js))
    for dom_id in sorted(used_ids - dynamic_ids):
        if f'id="{dom_id}"' not in html:
            errors.append(f'ไม่พบ id="{dom_id}" ใน index.html')

    # 5. ตรวจสอบไฟล์ที่ระบุใน sw.js ว่ามีอยู่จริงครบทุกไฟล์
    with open(os.path.join(ROOT, 'sw.js'), 'r', encoding='utf-8') as f:
        sw_js = f.read()
    sw_assets = re.findall(r"'\./([^']*)'", sw_js)
    for asset in sw_assets:
        if not asset:
            continue
        asset_path = os.path.join(ROOT, asset.replace('/', os.sep))
        if not os.path.isfile(asset_path):
            errors.append(f'ไฟล์ใน sw.js ไม่มีอยู่จริง: {asset}')

    if errors:
        print('❌ พบข้อผิดพลาด:')
        for err in errors:
            print(' -', err)
        sys.exit(1)

    print('✅ ผ่านการตรวจสอบทั้งหมด: ซ่อนคีย์หลังบ้านปลอดภัย ไฟล์ครบ และ JSON ถูกต้อง 100%')


if __name__ == '__main__':
    main()
