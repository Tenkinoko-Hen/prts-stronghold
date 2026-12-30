// 青逝痕 Tenkinoko 制作
const { execFile } = require('node:child_process');
const path = require('node:path');

// DWM 可见框不做 DPI 虚拟化；在同一条每屏 DPI 感知线程取物理工作区。
const probe = `Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DrawerFrame {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect bounds, work; public int flags; }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, int flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref Monitor info);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int key, out Rect frame, int size);
  public static int[] Read(long handle) {
    IntPtr hwnd = new IntPtr(handle);
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) return null;
    Monitor m = new Monitor { size = Marshal.SizeOf(typeof(Monitor)) };
    Rect f;
    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    if (!GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref m) ||
        DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out f, Marshal.SizeOf(typeof(Rect))) != 0) return null;
    return new int[] { f.left, f.top, f.right, f.bottom, m.work.left, m.work.top, m.work.right, m.work.bottom };
  }
}
'@
`;

function parseFrame(stdout) {
  const coords = stdout.trim().split(/\s+/).map(Number);
  const [x, y, r, b, wx, wy, wr, wb] = coords;
  return coords.length === 8 && coords.every(Number.isSafeInteger)
    && r > x && b > y && wr > wx && wb > wy ? coords : null;
}

function measure(win) {
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', `${probe}[DrawerFrame]::Read(${hwnd})`],
      { windowsHide: true, timeout: 4000 }, (error, stdout) => {
        resolve(error ? null : parseFrame(stdout));
      });
  });
}

module.exports = { measure, parseFrame };
