// 青逝痕 Tenkinoko 制作
const drawerFrame = require('./drawer-frame.cjs');
const frameChecks = new WeakMap();
const DEFAULT_WORK_AREA = { x: 0, y: 0, width: 1920, height: 1080 };

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeWorkArea(workArea) {
  if (
    workArea
    && Number.isFinite(workArea.x)
    && Number.isFinite(workArea.y)
    && Number.isFinite(workArea.width)
    && Number.isFinite(workArea.height)
    && workArea.width > 0
    && workArea.height > 0
  ) {
    return {
      x: Math.round(workArea.x),
      y: Math.round(workArea.y),
      width: Math.round(workArea.width),
      height: Math.round(workArea.height),
    };
  }
  return { ...DEFAULT_WORK_AREA };
}

function isValidRect(rect) {
  return Boolean(
    rect
    && Number.isFinite(rect.x)
    && Number.isFinite(rect.y)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && Math.abs(rect.x) < 10000
    && Math.abs(rect.y) < 10000
    && rect.width > 0
    && rect.height > 0,
  );
}

function fitWindowBounds(bounds, workArea, { minWidth, minHeight }) {
  const width = clamp(bounds.width, Math.min(minWidth, workArea.width), workArea.width);
  const height = clamp(bounds.height, Math.min(minHeight, workArea.height), workArea.height);
  return {
    x: clamp(bounds.x, workArea.x, workArea.x + workArea.width - width),
    y: clamp(bounds.y, workArea.y, workArea.y + workArea.height - height),
    width, height,
  };
}

function placeWindow(win, screen, target, minimum, animate = false, area = screen.getDisplayMatching(target).workArea,
  hiddenTitleBar = false) {
  // 宽窗切换只撤销旧结果，保留在途测量，避免切回抽屉时并发启动进程。
  const check = { pending: frameChecks.get(win)?.pending };
  frameChecks.set(win, check);
  let placed;
  const apply = (workArea, animated, bounds = target) => {
    win.setMinimumSize(Math.min(minimum.minWidth, workArea.width), Math.min(minimum.minHeight, workArea.height));
    placed = fitWindowBounds(bounds, workArea, minimum);
    win.setBounds(placed, animated);
  };
  apply(area, animate);
  const actual = win.getBounds();
  const { workArea: wa, scaleFactor } = screen.getDisplayMatching(actual);
  const right = actual.x + actual.width;
  const bottom = actual.y + actual.height;
  const leftOver = Math.max(0, wa.x - actual.x);
  const topOver = Math.max(0, wa.y - actual.y);
  let rightOver = right - (wa.x + wa.width);
  let bottomOver = bottom - (wa.y + wa.height);
  // 混合 DPI 的隐藏标题栏可能只在内容区回读中体现边框。已越界时不重复扣边。
  const mixedDrawer = hiddenTitleBar && screen.getAllDisplays().some(d => d.scaleFactor !== scaleFactor);
  if (mixedDrawer) {
    const content = win.getContentBounds();
    if (rightOver === 0) rightOver = right - (content.x + content.width);
    if (bottomOver === 0) bottomOver = bottom - (content.y + content.height);
  }
  rightOver = Math.max(0, rightOver);
  bottomOver = Math.max(0, bottomOver);
  const overflow = Math.max(leftOver, topOver, rightOver, bottomOver);
  // 大幅偏离是首帧仍用旧屏尺寸，按实际屏重放；小幅外扩仅收窄对应边一次。
  if (overflow) apply(overflow > 16 ? wa : {
    x: wa.x + leftOver, y: wa.y + topOver,
    width: wa.width - leftOver - rightOver, height: wa.height - topOver - bottomOver,
  }, false);
  const edge = 2;
  if (!mixedDrawer || (target.x > wa.x + edge && target.y > wa.y + edge
      && target.x + target.width < wa.x + wa.width - edge && target.y + target.height < wa.y + wa.height - edge)) return;
  const expected = overflow ? win.getBounds() : actual;
  // 同一窗口只运行一个测量进程，拖动期间合并排队请求；过期结果不得挪动主窗。
  const current = () => frameChecks.get(win) === check && !win.isDestroyed()
    && !win.isMinimized() && !win.isMaximized() && !win.isFullScreen();
  check.pending = Promise.resolve(check.pending).then(async () => {
    if (!current()) return;
    const frame = await drawerFrame.measure(win);
    if (!frame || !current()) return;
    const now = win.getBounds();
    if (Object.keys(expected).some(k => now[k] !== expected[k])) return;
    const [x, y, r, b, wx, wy, wr, wb] = frame;
    const [left, top, right, bottom] = [wx - x, wy - y, r - wr, b - wb]
      .map(px => Math.max(0, Math.ceil(px / scaleFactor)));
    if (!(left || top || right || bottom)) return;
    if (wa.width - left - right < Math.min(minimum.minWidth, wa.width)
        || wa.height - top - bottom < Math.min(minimum.minHeight, wa.height)) return;
    apply({
      x: wa.x + left, y: wa.y + top, width: wa.width - left - right, height: wa.height - top - bottom,
    }, false, {
      x: placed.x + left, y: placed.y + top,
      width: placed.width - left - right, height: placed.height - top - bottom,
    });
  });
  return check.pending;
}

function watchWindowDisplays(win, screen, reposition) {
  const events = ['display-metrics-changed', 'display-added', 'display-removed'];
  const update = () => {
    if (!win.isMinimized() && !win.isMaximized() && !win.isFullScreen()) reposition();
  };
  for (const event of events) screen.on(event, update);
  win.on('restore', update);
  win.on('unmaximize', update);
  win.on('leave-full-screen', update);
  win.once('closed', () => {
    for (const event of events) screen.removeListener(event, update);
  });
}

function computeMumuDrawerBounds({
  mumuWindow,
  workArea,
  drawerWidth = 416,
  minWidth = 380,
  minHeight = 560,
} = {}) {
  const wa = normalizeWorkArea(workArea);
  const safeMinW = Math.min(minWidth, wa.width);
  const safeMinH = Math.min(minHeight, wa.height);

  if (isValidRect(mumuWindow)) {
    const winX = Math.round(mumuWindow.x);
    const winY = Math.round(mumuWindow.y);
    const winW = Math.round(mumuWindow.width);
    const winH = Math.round(mumuWindow.height);
    const rightSpace = (wa.x + wa.width) - (winX + winW);

    if (rightSpace >= drawerWidth + 4) {
      const width = clamp(Math.round(drawerWidth), safeMinW, wa.width);
      const height = clamp(winH, safeMinH, wa.height);
      const x = clamp(winX + winW + 4, wa.x, wa.x + wa.width - width);
      const y = clamp(winY, wa.y, wa.y + wa.height - height);
      return { bounds: { x, y, width, height }, placement: 'outside-right' };
    }

    const maxInsideW = Math.min(440, wa.width);
    const minInsideW = Math.min(Math.max(390, safeMinW), maxInsideW);
    const width = clamp(Math.round(winW * 0.28), minInsideW, maxInsideW);
    const height = clamp(winH, safeMinH, wa.height);
    const x = clamp(winX + winW - width, wa.x, wa.x + wa.width - width);
    const y = clamp(winY, wa.y, wa.y + wa.height - height);
    return { bounds: { x, y, width, height }, placement: 'inside-right' };
  }

  const width = clamp(Math.round(drawerWidth), safeMinW, wa.width);
  const height = clamp(wa.height, safeMinH, wa.height);
  return {
    bounds: {
      x: wa.x + wa.width - width,
      y: wa.y,
      width,
      height,
    },
    placement: 'screen-right',
  };
}

function computeMumuHudBounds({
  mumuWindow,
  workArea,
  hudWidth = 460,
  hudHeight = 188,
} = {}) {
  const wa = normalizeWorkArea(workArea);
  const width = Math.min(Math.round(hudWidth), wa.width);
  const height = Math.min(Math.round(hudHeight), wa.height);

  if (isValidRect(mumuWindow)) {
    const winX = Math.round(mumuWindow.x);
    const winY = Math.round(mumuWindow.y);
    const winW = Math.round(mumuWindow.width);
    const winH = Math.round(mumuWindow.height);
    const rawX = Math.round(winX + winW * 0.56 - width / 2);
    const topOffset = Math.min(48, Math.max(16, Math.round(winH * 0.05)));
    const rawY = Math.round(winY + topOffset);
    return {
      x: clamp(rawX, wa.x, wa.x + wa.width - width),
      y: clamp(rawY, wa.y, wa.y + wa.height - height),
      width,
      height,
    };
  }

  return {
    x: clamp(wa.x + Math.round((wa.width - width) / 2), wa.x, wa.x + wa.width - width),
    y: clamp(wa.y + 16, wa.y, wa.y + wa.height - height),
    width,
    height,
  };
}

module.exports = { computeMumuDrawerBounds, computeMumuHudBounds, fitWindowBounds, placeWindow, watchWindowDisplays };
