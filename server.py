"""
เซิร์ฟเวอร์สำหรับรันเว็บแอปในเครื่องพร้อมระบบหลังบ้านอ่าน GEMINI_API_KEY จากไฟล์ .env
- ทำงานเหมือน Vercel Serverless Function (/api/gemini) ทุกประการ
- ค้นหาพอร์ตที่ว่างให้อัตโนมัติ ไม่ชนกับโปรแกรมอื่น
"""

import http.server
import json
import mimetypes
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
PRIMARY_MODEL = 'gemini-3.8-flash'
_CACHED_MODELS = None

mimetypes.init()
mimetypes.add_type('application/javascript; charset=utf-8', '.js')
mimetypes.add_type('application/javascript; charset=utf-8', '.mjs')
mimetypes.add_type('text/css; charset=utf-8', '.css')
mimetypes.add_type('text/html; charset=utf-8', '.html')
mimetypes.add_type('application/json; charset=utf-8', '.json')
mimetypes.add_type('image/svg+xml', '.svg')


def load_env_key():
    env_key = os.environ.get('GEMINI_API_KEY', '').strip()
    if env_key:
        return env_key
    env_path = os.path.join(ROOT_DIR, '.env')
    if os.path.isfile(env_path):
        try:
            with open(env_path, 'r', encoding='utf-8') as f:
                for line in f:
                    s = line.strip()
                    if not s or s.startswith('#') or '=' not in s:
                        continue
                    k, v = s.split('=', 1)
                    if k.strip() == 'GEMINI_API_KEY':
                        return v.strip().strip('"').strip("'")
        except Exception:
            pass
    return ''


def get_candidate_models(api_key):
    global _CACHED_MODELS
    if _CACHED_MODELS:
        return _CACHED_MODELS
    try:
        url = f'https://generativelanguage.googleapis.com/v1beta/models?key={urllib.parse.quote(api_key)}'
        with urllib.request.urlopen(url, timeout=10) as resp:
            data = json.loads(resp.read().decode('utf-8'))
        valid = []
        for m in data.get('models', []):
            if 'generateContent' not in m.get('supportedGenerationMethods', []):
                continue
            name = m.get('name', '').replace('models/', '')
            if (
                name.startswith('gemini-')
                and 'flash' in name
                and not any(x in name for x in ('pro', 'ultra', '1.0', '1.5', '2.0', '2.5', 'tts', 'image', 'robotics', 'computer-use', 'thinking'))
            ):
                valid.append(name)

        def score(n):
            if n == PRIMARY_MODEL:
                return 100
            if '3.8' in n and 'flash-lite' in n:
                return 95
            if '3.8' in n and 'flash' in n:
                return 90
            if 'flash-lite' in n:
                return 85
            if 'flash' in n:
                return 80
            return 50

        valid.sort(key=score, reverse=True)
        _CACHED_MODELS = valid[:5] if valid else [PRIMARY_MODEL]
        return _CACHED_MODELS
    except Exception:
        return [PRIMARY_MODEL]


class ShopPWAHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def _send_json(self, status_code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status_code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed_path = self.path.split('?', 1)[0]
        if parsed_path == '/api/gemini':
            api_key = load_env_key()
            self._send_json(200, {'configured': bool(api_key)})
            return
        # ป้องกันไม่ให้เปิดอ่านไฟล์ .env ผ่านเบราว์เซอร์
        if parsed_path.startswith('/.env'):
            self._send_json(403, {'error': 'Forbidden'})
            return
        super().do_GET()

    def do_POST(self):
        parsed_path = self.path.split('?', 1)[0]
        if parsed_path != '/api/gemini':
            self._send_json(404, {'error': 'Not Found'})
            return

        api_key = load_env_key()
        if not api_key:
            self._send_json(
                503,
                {'error': 'ยังไม่ได้ใส่ค่า GEMINI_API_KEY ในไฟล์ .env ของโฟลเดอร์โปรเจกต์ครับ'},
            )
            return

        try:
            length = int(self.headers.get('Content-Length', '0'))
            req_data = json.loads(self.rfile.read(length).decode('utf-8'))
            body_payload = req_data.get('bodyPayload')
            if not body_payload:
                self._send_json(400, {'error': 'Missing bodyPayload'})
                return

            payload_bytes = json.dumps(body_payload).encode('utf-8')
            candidates = get_candidate_models(api_key)
            last_status = 500
            last_err = ''

            for _ in range(2):
                for model_name in candidates:
                    endpoint = f'https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={urllib.parse.quote(api_key)}'
                    req = urllib.request.Request(
                        endpoint,
                        data=payload_bytes,
                        headers={'Content-Type': 'application/json'},
                        method='POST',
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=45) as resp:
                            resp_json = json.loads(resp.read().decode('utf-8'))
                            self._send_json(200, resp_json)
                            return
                    except urllib.error.HTTPError as he:
                        last_status = he.code
                        last_err = he.read().decode('utf-8', errors='replace')
                        if last_status == 400 and 'API_KEY_INVALID' in last_err:
                            self._send_json(401, {'error': 'GEMINI_API_KEY ในไฟล์ .env ไม่ถูกต้อง'})
                            return
                        if last_status == 400:
                            self._send_json(400, {'error': f'Gemini ({model_name}) 400: {last_err[:180]}'})
                            return
                        time.sleep(0.8)

            self._send_json(
                last_status,
                {
                    'error': 'เซิร์ฟเวอร์ AI มีผู้ใช้งานหนาแน่นชั่วคราว (503) กรุณาลองใหม่อีกครั้งครับ'
                    if last_status == 503
                    else f'Gemini ตอบกลับ {last_status}: {last_err[:180]}'
                },
            )
        except Exception as e:
            self._send_json(500, {'error': str(e)})

    def log_message(self, fmt, *args):
        if len(args) >= 2 and str(args[1]).startswith(('4', '5')):
            super().log_message(fmt, *args)


def find_free_port(preferred_ports=(8765, 8766, 8767, 5500, 3005)):
    for port in preferred_ports:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(('127.0.0.1', port)) != 0:
                return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

    port = find_free_port()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', port), ShopPWAHandler)
    url = f'http://127.0.0.1:{port}/index.html'
    has_key = bool(load_env_key())

    print('=' * 60)
    print('  เปิดเว็บแอป "สแกนเทียบราคาทุกห้าง" สำเร็จแล้ว!')
    print(f'  ลิงก์ใช้งาน: {url}')
    print(f'  สถานะคีย์ใน .env: {"พร้อมใช้งาน ✅" if has_key else "ยังไม่ได้ใส่คีย์ในไฟล์ .env ⚠️"}')
    print('=' * 60, flush=True)

    if '--no-browser' not in sys.argv:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nปิดเซิร์ฟเวอร์เรียบร้อยแล้วครับ')
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
