/**
 * โมดูลสแกนบาร์โค้ดผ่านกล้องมือถือ (รองรับ HTML5 BarcodeDetector บน Chrome มือถือ)
 * พร้อมโหมดสำรองสำหรับเครื่องสแกนบาร์โค้ดไร้สายหรือพิมพ์รหัสบาร์โค้ดด่วน
 */

export class BarcodeScannerController {
  constructor({ videoElement, statusElement, onDetected }) {
    this.videoElement = videoElement;
    this.statusElement = statusElement;
    this.onDetected = onDetected;
    this.stream = null;
    this.rafId = null;
    this.isRunning = false;
  }

  static isCameraBarcodeSupported() {
    return (
      typeof window !== 'undefined' &&
      'BarcodeDetector' in window &&
      navigator?.mediaDevices?.getUserMedia
    );
  }

  async start() {
    if (this.isRunning) return;

    if (!BarcodeScannerController.isCameraBarcodeSupported()) {
      this.setStatus(
        'เบราว์เซอร์นี้ไม่รองรับสแกนกล้องอัตโนมัติ (แนะนำเปิดด้วย Google Chrome บนมือถือ Android หรือพิมพ์เลขบาร์โค้ดด้านล่างได้เลยครับ)'
      );
      return;
    }

    try {
      this.setStatus('กำลังเปิดกล้องหลังสำหรับสแกนบาร์โค้ด...');
      const detector = new window.BarcodeDetector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
      });

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });

      this.videoElement.srcObject = this.stream;
      await this.videoElement.play();
      this.isRunning = true;
      this.setStatus('เล็งกรอบกล้องให้ตรงบาร์โค้ดสินค้า...');

      const scanFrame = async () => {
        if (!this.isRunning) return;
        try {
          const codes = await detector.detect(this.videoElement);
          if (codes && codes.length > 0 && codes[0].rawValue) {
            const rawCode = codes[0].rawValue.trim();
            this.playBeep();
            this.stop();
            if (typeof this.onDetected === 'function') {
              this.onDetected(rawCode);
            }
            return;
          }
        } catch {
          // ข้ามเฟรมที่ยังอ่านไม่ชัด
        }
        this.rafId = requestAnimationFrame(scanFrame);
      };

      this.rafId = requestAnimationFrame(scanFrame);
    } catch (err) {
      this.stop();
      this.setStatus(`ไม่สามารถเปิดกล้องได้: ${err.message || 'กรุณาอนุญาตการใช้กล้อง'}`);
    }
  }

  stop() {
    this.isRunning = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.videoElement) {
      this.videoElement.pause();
      this.videoElement.srcObject = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }

  setStatus(msg) {
    if (this.statusElement) {
      this.statusElement.textContent = msg;
    }
  }

  playBeep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch {
      // ไม่ต้องแจ้งเตือนหากอุปกรณ์ปิดเสียง
    }
  }
}
