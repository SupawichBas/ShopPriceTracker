"""
เซิร์ฟเวอร์ขนาดเล็กสำหรับเปิดเว็บแอปเช็กราคาและกำไรสินค้าร้านเราในเครื่อง
- ค้นหาพอร์ตที่ว่างให้อัตโนมัติ (ไม่ชนกับโปรแกรมอื่นที่เปิดพอร์ต 8080 อยู่)
- เปิดเบราว์เซอร์ให้อัตโนมัติทันทีที่เซิร์ฟเวอร์พร้อมทำงาน
"""

import http.server
import mimetypes
import os
import socket
import sys
import threading
import webbrowser

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))

mimetypes.init()
mimetypes.add_type('application/javascript; charset=utf-8', '.js')
mimetypes.add_type('application/javascript; charset=utf-8', '.mjs')
mimetypes.add_type('text/css; charset=utf-8', '.css')
mimetypes.add_type('text/html; charset=utf-8', '.html')
mimetypes.add_type('application/json; charset=utf-8', '.json')
mimetypes.add_type('image/svg+xml', '.svg')


class ShopPWAHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, fmt, *args):
        # แสดง log เฉพาะตอนมี error เพื่อให้หน้าต่างดูสะอาดตา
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

    print('=' * 60)
    print('  เปิดเว็บแอป "เช็กราคาและกำไรสินค้าร้านเรา" สำเร็จแล้ว!')
    print(f'  ลิงก์ใช้งาน: {url}')
    print('  (เปิดหน้าต่างนี้ค้างไว้ขณะใช้งาน และกด Ctrl + C เมื่อต้องการปิด)')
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
