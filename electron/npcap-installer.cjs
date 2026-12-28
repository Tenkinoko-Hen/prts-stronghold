// 青逝痕 Tenkinoko 制作
const fs = require('node:fs');
const https = require('node:https');
const { Readable } = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const NPCAP_DIST_URL = 'https://npcap.com/dist/';
const NPCAP_DOWNLOAD_PAGE = 'https://npcap.com/#download';
const NPCAP_180_VERSION = '1.80';
const NPCAP_180_FILENAME = 'npcap-1.80.exe';
const NPCAP_180_URL = NPCAP_DIST_URL + NPCAP_180_FILENAME;
const DEFAULT_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '131.0.0.0'} Safari/537.36 NpcapInstaller/1.0`;
const DOWNLOAD_HINT = '请点击「浏览器下 1.80」下载，再通过「本地安装包」安装。';
const MIN_INSTALLER_BYTES = 64 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_INSTALLER_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TOTAL_TIMEOUT_MS = 90_000;
const LOG_TAIL_BYTES = 16 * 1024;
const MARKED_FOR_DELETE_RE = /0x80070430|marked for deletion|已标记为删除|\b1072\b/i;
const NPCAP_PROVIDER_RE = /nmap|insecure|npcap/i;
const CONFLICTING_APPS = new Map([
  ['clash for windows.exe', 'Clash for Windows'],
  ['clash-verge.exe', 'Clash Verge'],
  ['clash-nyanpasu.exe', 'Clash Nyanpasu'],
  ['mihomo.exe', 'Mihomo/Clash'],
  ['wireshark.exe', 'Wireshark'],
  ['dumpcap.exe', 'Wireshark'],
  ['uu.exe', 'UU 加速器'],
  ['uubooster.exe', 'UU 加速器'],
]);
const FALLBACK_CAPTURE_HINT = '未安装 Npcap 前仍可通过内置通道正常记录本路战报。';

function npcapDllPath() {
  const windir = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.join(windir, 'System32', 'Npcap', 'wpcap.dll');
}

function legacyWinPcapDllPath() {
  const windir = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.join(windir, 'System32', 'wpcap.dll');
}

function defaultHasLegacyWinPcap() {
  try {
    return fs.existsSync(legacyWinPcapDllPath());
  } catch {
    return false;
  }
}

function hasNpcap() {
  if (process.platform !== 'win32') return false;
  try {
    return fs.existsSync(npcapDllPath());
  } catch {
    return false;
  }
}

function compareVersion(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const count = Math.max(left.length, right.length);
  for (let i = 0; i < count; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function collectNpcapInstallers(html) {
  const seen = new Map();
  if (typeof html !== 'string' || !html) return seen;
  const pattern = /\bnpcap-(\d+(?:\.\d+)+)\.exe\b/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    seen.set(match[1], match[0]);
  }
  return seen;
}

function isWindows10OrOlder(release = os.release(), platform = process.platform) {
  if (platform !== 'win32' || typeof release !== 'string') return false;
  const match = release.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number.parseInt(match[1], 10);
  const build = Number.parseInt(match[3], 10);
  if (!Number.isFinite(major) || !Number.isFinite(build)) return false;
  if (major < 10) return true;
  if (major === 10) return build < 22000;
  return false;
}

function pickLatestNpcapInstaller(html) {
  const seen = collectNpcapInstallers(html);
  if (!seen.size) return null;
  const latestVersion = [...seen.keys()].sort(compareVersion).at(-1);
  const filename = seen.get(latestVersion);
  return { version: latestVersion, filename, url: `${NPCAP_DIST_URL}${filename}` };
}

function pickNpcapInstallerForOs(html, { platform = process.platform, release = os.release(), preferCompat180 = true } = {}) {
  const seen = collectNpcapInstallers(html);
  if (!seen.size) return null;
  const versions = [...seen.keys()].sort(compareVersion);
  const latestVersion = versions.at(-1);
  if (preferCompat180 || isWindows10OrOlder(release, platform)) {
    let chosenVersion = seen.has('1.80') ? '1.80' : null;
    if (!chosenVersion) {
      const compat = versions.filter((v) => compareVersion(v, '1.80') <= 0);
      chosenVersion = compat.at(-1) || latestVersion;
    }
    const filename = seen.get(chosenVersion);
    return {
      version: chosenVersion,
      filename,
      url: `${NPCAP_DIST_URL}${filename}`,
      reason: isWindows10OrOlder(release, platform) ? 'win10-compat' : 'default-compat',
    };
  }
  const filename = seen.get(latestVersion);
  return {
    version: latestVersion,
    filename,
    url: `${NPCAP_DIST_URL}${filename}`,
    reason: 'latest',
  };
}

class NpcapDownloadError extends Error {}

function assertNpcapUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'npcap.com' || parsed.username || parsed.password) {
    throw new NpcapDownloadError('非官方 Npcap 下载地址');
  }
  return parsed;
}

function nodeHttpsResponse(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, signal }, (res) => {
      resolve({ status: res.statusCode, headers: new Headers(res.headers), body: Readable.toWeb(res) });
    });
    req.on('error', reject);
  });
}

async function electronResponse(net, url, options) {
  try {
    return await net.fetch(url.href, options);
  } catch (error) {
    if (error.message !== 'Redirect was cancelled' || !net.request || options.signal.aborted) throw error;
  }
  // 部分 Electron 版本的 fetch 不暴露手动重定向响应，使用同一网络栈读取这一跳。
  return new Promise((resolve, reject) => {
    const req = net.request({ url: url.href, method: 'GET', redirect: 'manual' });
    const abort = () => req.abort();
    options.signal.addEventListener('abort', abort, { once: true });
    req.once('close', () => options.signal.removeEventListener('abort', abort));
    req.once('error', reject);
    req.once('abort', () => reject(options.signal.reason || new Error('下载已取消')));
    req.once('redirect', (status, _method, location) => {
      resolve({ status, headers: new Headers({ location }) });
      req.abort();
    });
    req.once('response', (res) => {
      resolve({ status: res.statusCode, headers: new Headers(res.headers), body: Readable.toWeb(res) });
    });
    for (const [name, value] of Object.entries(options.headers)) req.setHeader(name, value);
    req.end();
  });
}

function checkInstallerFile(filePath, errorMessage) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const magic = Buffer.alloc(2);
    if (!stat.isFile() || stat.size < MIN_INSTALLER_BYTES || stat.size > MAX_INSTALLER_BYTES
      || fs.readSync(fd, magic, 0, 2, 0) !== 2 || magic[0] !== 0x4d || magic[1] !== 0x5a) {
      throw new NpcapDownloadError(errorMessage);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function validateLocalNpcapInstaller(filePath) {
  const hint = '请选择从 npcap.com 下载的官方 npcap-*.exe 安装程序。';
  const filename = typeof filePath === 'string' ? path.basename(filePath) : '';
  if (!/^npcap.*\.exe$/i.test(filename)) throw new Error(hint);
  try {
    checkInstallerFile(filePath, hint);
  } catch {
    throw new Error(`本地文件无法读取或安装包格式、大小不正确。${hint}`);
  }
  return { filename, version: /^npcap-(\d+(?:\.\d+)+)/i.exec(filename)?.[1] || '' };
}

async function defaultFetchNpcap(urlString, {
  destPath, maxBytes = destPath ? MAX_INSTALLER_BYTES : MAX_HTML_BYTES, redirects = 0, electronNet,
} = {}) {
  if (electronNet === undefined) {
    try { electronNet = require('electron').net; } catch {}
  }
  const headers = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: destPath ? '*/*' : 'text/html,application/xhtml+xml,*/*;q=0.8',
  };
  const deadline = Date.now() + DOWNLOAD_TOTAL_TIMEOUT_MS;
  let url = assertNpcapUrl(urlString);
  for (; redirects <= 3; redirects++) {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = () => controller.abort(new NpcapDownloadError(`连接或下载 npcap.com 超时，请检查系统代理。${DOWNLOAD_HINT}`));
    const headerTimer = setTimeout(timeout, REQUEST_TIMEOUT_MS);
    const totalTimer = setTimeout(timeout, Math.max(0, deadline - Date.now()));
    let file;
    try {
      const options = { method: 'GET', redirect: 'manual', headers, signal };
      const response = electronNet?.fetch
        ? await electronResponse(electronNet, url, options)
        : await nodeHttpsResponse(url, options);
      clearTimeout(headerTimer);
      const { status } = response;
      const location = response.headers.get('location');
      if (status >= 300 && status < 400 && location) {
        url = assertNpcapUrl(new URL(location, url));
        controller.abort();
        continue;
      }
      if (status !== 200) {
        const reason = [403, 429, 503].includes(status) ? '官网访问受限或需要浏览器验证' : '官网请求失败';
        throw new NpcapDownloadError(`${reason}（HTTP ${status}）。${DOWNLOAD_HINT}`);
      }
      if (destPath && /text\/html/i.test(response.headers.get('content-type') || '')) {
        throw new NpcapDownloadError(`官网返回了网页校验页。${DOWNLOAD_HINT}`);
      }
      if (destPath) file = await fs.promises.open(destPath, 'wx');
      const chunks = [];
      let bytes = 0;
      const body = response.body ? Readable.fromWeb(response.body, { signal }) : [Buffer.from(await response.arrayBuffer())];
      for await (const chunk of body) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new NpcapDownloadError(`${destPath ? '安装包' : '版本目录'}体积超出限制`);
        if (file) await file.writeFile(chunk);
        else chunks.push(chunk);
      }
      if (!file) return Buffer.concat(chunks).toString('utf8');
      await file.close();
      checkInstallerFile(destPath, `下载内容不完整或被拦截。${DOWNLOAD_HINT}`);
      return { bytes };
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error;
      controller.abort();
      if (file) {
        await file.close();
        await fs.promises.rm(destPath, { force: true });
      }
      if (reason instanceof NpcapDownloadError) throw reason;
      throw new Error(`从 npcap.com 下载失败（${reason.message}），请检查网络或系统代理。${DOWNLOAD_HINT}`, { cause: reason });
    } finally {
      clearTimeout(headerTimer);
      clearTimeout(totalTimer);
    }
  }
  throw new Error('下载重定向次数过多');
}

function parsePnputilNpcapDrivers(output) {
  if (typeof output !== 'string' || !output.trim()) return [];
  const drivers = new Set();
  let current = {};

  const flush = () => {
    const pubMatch = String(current.publishedName || '').trim().match(/^(oem\d+\.inf)$/i);
    const origName = String(current.originalName || '').trim().toLowerCase();
    const providerName = String(current.providerName || '').trim();
    if (pubMatch && origName === 'npcap.inf' && NPCAP_PROVIDER_RE.test(providerName)) {
      drivers.add(pubMatch[1].toLowerCase());
    }
    current = {};
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    const match = line.match(/^([^:：]+?)\s*[:：]\s*(.+)$/);
    if (!match) continue;
    const key = match[1].trim().toLowerCase();
    const value = match[2].trim();
    if (key === 'published name' || key === '发布名称') {
      if (current.publishedName) flush();
      current.publishedName = value;
    } else if (key === 'original name' || key === '原始名称') {
      current.originalName = value;
    } else if (key === 'provider name' || key === '提供程序名称') {
      current.providerName = value;
    }
  }
  flush();
  return [...drivers];
}

function parseSymlinkEvaluationDisabled(regOutput) {
  if (typeof regOutput !== 'string' || !regOutput) return false;
  for (const line of regOutput.split(/\r?\n/)) {
    const match = line.match(/^\s*SymlinkLocalTo(?:Local|Remote)Evaluation\s+REG_\w+\s+(\S+)\s*$/i);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value === 0) return true;
  }
  return false;
}

function parseMaxNumFilters(regOutput) {
  if (typeof regOutput !== 'string' || !regOutput) return null;
  for (const line of regOutput.split(/\r?\n/)) {
    const match = line.match(/^\s*MaxNumFilters\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)\s*$/i);
    if (!match) continue;
    const raw = match[1];
    const value = /^0x/i.test(raw) ? Number.parseInt(raw, 16) : Number.parseInt(raw, 10);
    if (Number.isSafeInteger(value) && value >= 0) return value;
  }
  return null;
}

function parseNpcapInstallLog(logText) {
  const text = typeof logText === 'string' ? logText : '';
  return {
    symlinkDisabled: /0x800705b7|ERROR_SYMLINK_CLASS_DISABLED/i.test(text),
    filesInUse: /files in use|Cannot completely uninstall Npcap/i.test(text),
    markedForDelete: MARKED_FOR_DELETE_RE.test(text),
    serviceCreateFailed: /Failed to create the npcap service/i.test(text),
    alreadyExists: /0x800700b7|\b800700b7\b|ERROR_ALREADY_EXISTS/i.test(text),
  };
}

function detectConflictingNetworkApps(tasklistOutput) {
  if (typeof tasklistOutput !== 'string' || !tasklistOutput.trim()) return [];
  const found = new Set();
  for (const rawLine of tasklistOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const csvMatch = line.match(/^"([^"]+)"/);
    const imageName = (csvMatch ? csvMatch[1] : line.split(',')[0]).trim().toLowerCase();
    const label = CONFLICTING_APPS.get(imageName);
    if (label) found.add(label);
  }
  return [...found];
}

function defaultRunCommand(file, args = []) {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        { windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : String(stdout || '');
          const errOut = typeof stderr === 'string' ? stderr : String(stderr || '');
          if (!err) {
            resolve({ code: 0, stdout: out, stderr: errOut });
            return;
          }
          const code = typeof err.code === 'number'
            ? err.code
            : typeof err.status === 'number'
              ? err.status
              : 1;
          resolve({ code, stdout: out, stderr: errOut || err.message || '' });
        },
      );
    } catch (err) {
      resolve({
        code: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err || ''),
      });
    }
  });
}

async function safeRunCommand(runCommand, file, args = []) {
  const runner = typeof runCommand === 'function' ? runCommand : defaultRunCommand;
  try {
    const res = await runner(file, args);
    return {
      code: typeof res?.code === 'number' ? res.code : 0,
      stdout: typeof res?.stdout === 'string' ? res.stdout : String(res?.stdout ?? ''),
      stderr: typeof res?.stderr === 'string' ? res.stderr : String(res?.stderr ?? ''),
    };
  } catch (err) {
    return {
      code: typeof err?.code === 'number' ? err.code : 1,
      stdout: typeof err?.stdout === 'string' ? err.stdout : '',
      stderr: typeof err?.stderr === 'string' ? err.stderr : (err instanceof Error ? err.message : String(err || '')),
    };
  }
}

function outputMarksDeletion(res) {
  return res?.code === 1072 || MARKED_FOR_DELETE_RE.test(`${res?.stdout || ''}\n${res?.stderr || ''}`);
}

async function cleanupResidualService(serviceName, { runCmd, sleep }) {
  const queryRes = await runCmd('sc.exe', ['query', serviceName]);
  if (queryRes.code !== 0) {
    return { cleaned: false, needsReboot: false };
  }
  let needsReboot = outputMarksDeletion(queryRes);
  const stopRes = await runCmd('sc.exe', ['stop', serviceName]);
  if (outputMarksDeletion(stopRes)) needsReboot = true;

  if (stopRes.code !== 1062) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await sleep(300);
      const poll = await runCmd('sc.exe', ['query', serviceName]);
      if (poll.code !== 0 || /\bSTOPPED\b/i.test(poll.stdout)) break;
    }
  }

  const delRes = await runCmd('sc.exe', ['delete', serviceName]);
  if (outputMarksDeletion(delRes)) needsReboot = true;
  return { cleaned: true, needsReboot };
}

function defaultRemovePath(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch {}
}

async function prepareNpcapEnvironment({
  platform = process.platform,
  runCommand,
  hasNpcapFn = hasNpcap,
  hasLegacyWinPcapFn = defaultHasLegacyWinPcap,
  removePathFn,
  preserveInstallerPath,
  sleepFn,
  onProgress,
} = {}) {
  const result = {
    cleanedServices: [],
    cleanedDrivers: [],
    repairedSymlink: false,
    repairedMaxFilters: false,
    needsReboot: false,
  };
  if (platform !== 'win32' || hasNpcapFn()) {
    return result;
  }

  const runCmd = (file, args) => safeRunCommand(runCommand, file, args);
  const sleep = typeof sleepFn === 'function' ? sleepFn : (ms) => new Promise((r) => setTimeout(r, ms));
  const removePath = typeof removePathFn === 'function' ? removePathFn : defaultRemovePath;
  void onProgress;

  // A. 修复被组策略/精简系统关闭的本地符号链接评估策略（仅恢复 L2L/L2R 默认值）
  const regRes = await runCmd('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem']);
  if (parseSymlinkEvaluationDisabled(regRes.stdout)) {
    const fsutilRes = await runCmd('fsutil.exe', ['behavior', 'set', 'SymlinkEvaluation', 'L2L:1', 'L2R:1']);
    if (fsutilRes.code === 0) {
      result.repairedSymlink = true;
    }
  }

  // B. 清理 wpcap.dll 缺失但内核仍残留的 npcap 服务与残留注册表项
  const npcapCleanup = await cleanupResidualService('npcap', { runCmd, sleep });
  if (npcapCleanup.cleaned) {
    result.cleanedServices.push('npcap');
    if (npcapCleanup.needsReboot) result.needsReboot = true;
  }
  if (!npcapCleanup.needsReboot) {
    await runCmd('reg.exe', ['delete', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\npcap', '/f']);
  }

  // C. 仅在系统未安装传统 WinPcap 时清理残留 npf 服务与注册表项
  if (!hasLegacyWinPcapFn()) {
    const npfCleanup = await cleanupResidualService('npf', { runCmd, sleep });
    if (npfCleanup.cleaned) {
      result.cleanedServices.push('npf');
      if (npfCleanup.needsReboot) result.needsReboot = true;
    }
    if (!npfCleanup.needsReboot) {
      await runCmd('reg.exe', ['delete', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\npf', '/f']);
    }
  }

  // D. 严格白名单清理残留 npcap.inf 驱动包，并清除半截残留驱动文件与目录
  const enumRes = await runCmd('pnputil.exe', ['/enum-drivers']);
  const oemDrivers = parsePnputilNpcapDrivers(enumRes.stdout);
  for (const oemInf of oemDrivers) {
    const delDriverRes = await runCmd('pnputil.exe', ['/delete-driver', oemInf, '/uninstall', '/force']);
    result.cleanedDrivers.push(oemInf);
    if (outputMarksDeletion(delDriverRes)) {
      result.needsReboot = true;
    }
  }

  const windir = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const residualPaths = [
    path.join(windir, 'System32', 'drivers', 'npcap.sys'),
    path.join(programFiles, 'Npcap'),
    path.join(windir, 'System32', 'Npcap'),
  ];
  for (const targetPath of residualPaths) {
    try {
      if (preserveInstallerPath && fs.existsSync(targetPath)) {
        const dir = fs.realpathSync.native(targetPath) + path.sep;
        const installer = fs.realpathSync.native(preserveInstallerPath);
        if (installer.toLowerCase().startsWith(dir.toLowerCase())
          || path.resolve(preserveInstallerPath).toLowerCase().startsWith((path.resolve(targetPath) + path.sep).toLowerCase())) continue;
      }
      await removePath(targetPath);
    } catch {}
  }

  // E. 避免默认 MaxNumFilters=8 触发 NDIS 轻型过滤器上限冲突（0x800700b7）
  const filterRes = await runCmd('reg.exe', [
    'query',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Network',
    '/v',
    'MaxNumFilters',
  ]);
  const maxNumFilters = filterRes.code === 0 ? parseMaxNumFilters(filterRes.stdout) : null;
  if (maxNumFilters === null || maxNumFilters < 14) {
    const addFilterRes = await runCmd('reg.exe', [
      'add',
      'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Network',
      '/v',
      'MaxNumFilters',
      '/t',
      'REG_DWORD',
      '/d',
      '14',
      '/f',
    ]);
    if (addFilterRes.code === 0) {
      result.repairedMaxFilters = true;
    }
  }

  return result;
}

function formatNpcapFailureMessage({ prep, logDiag, conflicts = [], exitCode } = {}) {
  const conflictList = Array.isArray(conflicts) ? conflicts.filter(Boolean) : [];
  if (prep?.needsReboot || logDiag?.markedForDelete) {
    return `已自动清理旧版残留，但旧驱动服务被 Windows 内核锁定待重启释放（1072），请重启电脑一次后再点「一键安装 Npcap」即可一次成功；${FALLBACK_CAPTURE_HINT}`;
  }
  if ((logDiag?.filesInUse || logDiag?.symlinkDisabled || logDiag?.serviceCreateFailed || logDiag?.alreadyExists) && conflictList.length > 0) {
    return `安装未能完成（检测到可能占用网卡过滤驱动的程序：${conflictList.join('、')}）。已自动清理残留并校准符号链接策略，请先退出这些程序（如仍受锁可重启一次电脑）后再点「一键安装 Npcap」；${FALLBACK_CAPTURE_HINT}`;
  }
  if (logDiag?.alreadyExists) {
    return `Npcap 驱动安装遇到 0x800700b7（同名残留驱动或系统过滤器上限冲突），已自动清理残留驱动与注册表并将 MaxNumFilters 调至 14，请重启电脑一次后再点「一键安装 Npcap」重试；${FALLBACK_CAPTURE_HINT}`;
  }
  if (logDiag?.symlinkDisabled || logDiag?.serviceCreateFailed) {
    const codeTag = logDiag?.symlinkDisabled ? '（如 0x800705b7）' : '';
    return `Npcap 驱动服务注册失败${codeTag}，已自动修复系统符号链接策略并清理残留驱动，请重启电脑一次或放行安全软件驱动拦截后重试；${FALLBACK_CAPTURE_HINT}`;
  }
  const exitTag = Number.isFinite(exitCode) && exitCode !== 0 ? `（退出码 ${exitCode}）` : '';
  return `安装向导已关闭但未检测到 Npcap${exitTag}，如被安全软件拦截请放行后重试；${FALLBACK_CAPTURE_HINT}`;
}

function readFileTailUtf8(filePath, minMtimeMs, maxBytes = LOG_TAIL_BYTES) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.mtimeMs < minMtimeMs || stat.size <= 0) return '';
    const readLen = Math.min(stat.size, maxBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, stat.size - readLen);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

async function inspectNpcapFailure({
  startedAt = Date.now(),
  prep,
  runCommand,
  hasNpcapFn = hasNpcap,
  programFilesDir,
  preserveInstallerPath,
  prepareEnvFn = prepareNpcapEnvironment,
} = {}) {
  const programFiles = programFilesDir || process.env.ProgramFiles || 'C:\\Program Files';
  const npcapDir = path.join(programFiles, 'Npcap');
  const minMtimeMs = startedAt - 5000;
  const combinedLog = [
    readFileTailUtf8(path.join(npcapDir, 'install.log'), minMtimeMs),
    readFileTailUtf8(path.join(npcapDir, 'NPFInstall.log'), minMtimeMs),
  ].filter(Boolean).join('\n');
  const logDiag = parseNpcapInstallLog(combinedLog);

  let postPrep = null;
  if (logDiag.symlinkDisabled || logDiag.serviceCreateFailed || logDiag.filesInUse || logDiag.alreadyExists) {
    postPrep = await prepareEnvFn({ platform: process.platform, runCommand, hasNpcapFn, preserveInstallerPath });
    if (logDiag.symlinkDisabled) {
      const fsutilRes = await safeRunCommand(runCommand, 'fsutil.exe', ['behavior', 'set', 'SymlinkEvaluation', 'L2L:1', 'L2R:1']);
      if (fsutilRes.code === 0) {
        postPrep = { ...(postPrep || {}), repairedSymlink: true };
      }
    }
  }

  const taskRes = await safeRunCommand(runCommand, 'tasklist.exe', ['/FO', 'CSV', '/NH']);
  const conflicts = detectConflictingNetworkApps(taskRes.stdout);
  const mergedPrep = {
    cleanedServices: [...new Set([...(prep?.cleanedServices || []), ...(postPrep?.cleanedServices || [])])],
    cleanedDrivers: [...new Set([...(prep?.cleanedDrivers || []), ...(postPrep?.cleanedDrivers || [])])],
    repairedSymlink: Boolean(prep?.repairedSymlink || postPrep?.repairedSymlink),
    repairedMaxFilters: Boolean(prep?.repairedMaxFilters || postPrep?.repairedMaxFilters),
    needsReboot: Boolean(prep?.needsReboot || postPrep?.needsReboot),
  };
  return { prep: mergedPrep, logDiag, conflicts };
}

async function downloadNpcapInstaller({ tempDir, fetchFn, onProgress, platform, osRelease, preferCompat180 }) {
  const win10 = isWindows10OrOlder(osRelease, platform);
  const compatible = {
    version: NPCAP_180_VERSION, filename: NPCAP_180_FILENAME, url: NPCAP_180_URL,
    reason: win10 ? 'win10-compat' : 'default-compat',
  };
  async function download(target, message) {
    onProgress?.('downloading', message);
    await fetchFn(target.url, { maxBytes: MAX_INSTALLER_BYTES, destPath: path.join(tempDir, target.filename) });
    return target;
  }

  if (preferCompat180 || win10) {
    return download(compatible, `${win10 ? '检测到 Windows 10，' : ''}正在下载高兼容官方 ${compatible.filename}…`);
  }
  onProgress?.('downloading', '正在从 npcap.com 获取官方安装程序目录…');
  let latest;
  try {
    const listing = await fetchFn(NPCAP_DIST_URL, { maxBytes: MAX_HTML_BYTES });
    latest = pickNpcapInstallerForOs(listing, { platform, release: osRelease, preferCompat180 });
    if (latest) return await download(latest, `正在下载官方 ${latest.filename}…`);
  } catch (error) {
    if (latest?.url === compatible.url) throw error;
  }
  return download(compatible, `最新版获取失败，正在自动切换高兼容官方 ${compatible.filename}…`);
}

async function installNpcap({
  installerPath,
  onProgress,
  prepareEnvFn = prepareNpcapEnvironment,
  inspectFailureFn,
  hasNpcapFn = hasNpcap,
  fetchFn = defaultFetchNpcap,
  spawnFn = spawn,
  osRelease = os.release(),
  platform = process.platform,
  preferCompat180 = true,
} = {}, local) {
  if (hasNpcapFn()) {
    return { installed: true, version: '', exitCode: 0 };
  }
  let tempDir;
  try {
    let target;
    if (local) {
      target = validateLocalNpcapInstaller(installerPath);
    } else {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npcap-'));
      target = await downloadNpcapInstaller({ tempDir, fetchFn, onProgress, platform, osRelease, preferCompat180 });
      installerPath = path.join(tempDir, target.filename);
      checkInstallerFile(installerPath, `下载内容不完整或被拦截。${DOWNLOAD_HINT}`);
    }

    const preserveInstallerPath = local ? installerPath : undefined;
    onProgress?.('installing', '正在检查并自动清理残留 Npcap 驱动与安装环境…');
    const prep = await prepareEnvFn({ platform, hasNpcapFn, onProgress, preserveInstallerPath });
    if (prep?.needsReboot) {
      return {
        installed: false,
        version: '',
        exitCode: 1072,
        needsReboot: true,
        canFallbackCompat180: false,
        failureMessage: formatNpcapFailureMessage({ prep, logDiag: {}, conflicts: [], exitCode: 1072 }),
      };
    }

    onProgress?.('installing', `已打开${local ? '本地 ' : '官方 '}${target.filename} 安装向导，请按提示完成安装（驱动固定装系统盘约 3MB，建议勾选 WinPcap 兼容模式）…`);
    const startedAt = Date.now();
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawnFn(installerPath, [], { cwd: path.dirname(installerPath), windowsHide: false, stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 0));
    });
    if (hasNpcapFn()) {
      return { installed: true, version: target.version, exitCode };
    }
    const inspectFn = typeof inspectFailureFn === 'function' ? inspectFailureFn : inspectNpcapFailure;
    const diag = (await inspectFn({ startedAt, prep, exitCode, hasNpcapFn, preserveInstallerPath })) || {};
    const effectivePrep = diag.prep || prep;
    const logDiag = diag.logDiag || {};
    const conflicts = diag.conflicts || [];
    const needsReboot = Boolean(effectivePrep?.needsReboot || logDiag?.markedForDelete);
    const canFallbackCompat180 = Boolean(!needsReboot && target.reason === 'latest' && target.version !== NPCAP_180_VERSION);
    return {
      installed: false,
      version: target.version,
      exitCode,
      needsReboot,
      canFallbackCompat180,
      failureMessage: diag.failureMessage || formatNpcapFailureMessage({
        prep: effectivePrep,
        logDiag,
        conflicts,
        exitCode,
      }),
    };
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
  }
}

function runNpcapInstaller(options) {
  return installNpcap(options, false);
}

function runLocalNpcapInstaller(options) {
  return installNpcap(options, true);
}

module.exports = {
  NPCAP_180_VERSION,
  NPCAP_180_FILENAME,
  NPCAP_180_URL,
  NPCAP_DOWNLOAD_PAGE,
  fetchNpcapUrl: defaultFetchNpcap,
  validateLocalNpcapInstaller,
  runLocalNpcapInstaller,
  hasNpcap,
  npcapDllPath,
  isWindows10OrOlder,
  pickLatestNpcapInstaller,
  pickNpcapInstallerForOs,
  parsePnputilNpcapDrivers,
  parseSymlinkEvaluationDisabled,
  parseMaxNumFilters,
  parseNpcapInstallLog,
  detectConflictingNetworkApps,
  prepareNpcapEnvironment,
  formatNpcapFailureMessage,
  inspectNpcapFailure,
  runNpcapInstaller,
};
