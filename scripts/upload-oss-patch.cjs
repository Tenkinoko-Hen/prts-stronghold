// 青逝痕 Tenkinoko 制作
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const { parseArgs } = require('node:util');

const DEFAULT_BUCKET = 'prts-stronghold-hot';
const DEFAULT_ENDPOINT = 'oss-cn-hangzhou.aliyuncs.com';
const DEFAULT_CONFIG_PATH = 'work/secrets/aliyun-oss.json';
const MAX_PATCH_BYTES = 24 * 1024 * 1024; // 与双源发布的 Worker / KV 单对象上限一致
const OSS_OBJECT_KEY_PATTERN = /^releases\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;
const CONTENT_TYPE_ZIP = 'application/zip';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

function validateOssObjectKey(rawKey) {
  if (typeof rawKey !== 'string') {
    throw new Error('Invalid OSS object key: expected a string');
  }
  const key = rawKey.trim();
  if (!key || key !== rawKey || (!OSS_OBJECT_KEY_PATTERN.test(key) && !/^manifests\/[a-zA-Z0-9._-]+\.json$/.test(key)) || key.includes('..')) {
    throw new Error('Invalid OSS object key: expected releases/<tag>/<filename> without ".."');
  }
  return key;
}

function buildOssAuthHeader({
  method = 'PUT',
  contentMd5 = '',
  contentType = CONTENT_TYPE_ZIP,
  date,
  bucket = DEFAULT_BUCKET,
  key,
  accessKeyId,
  accessKeySecret,
}) {
  if (!accessKeyId || typeof accessKeyId !== 'string' || !accessKeySecret || typeof accessKeySecret !== 'string') {
    throw new Error('Missing OSS AccessKey credentials');
  }
  if (!bucket || typeof bucket !== 'string' || /[\s/]/.test(bucket)) {
    throw new Error('Invalid OSS bucket');
  }
  const cleanKey = validateOssObjectKey(key);
  const gmtDate = date || new Date().toUTCString();
  const stringToSign = `${String(method).toUpperCase()}\n${contentMd5}\n${contentType}\n${gmtDate}\n/${bucket}/${cleanKey}`;
  const signature = crypto
    .createHmac('sha1', accessKeySecret)
    .update(stringToSign, 'utf8')
    .digest('base64');
  return `OSS ${accessKeyId}:${signature}`;
}

function resolveOssConfig({ configPath = DEFAULT_CONFIG_PATH, config } = {}) {
  let raw = config;
  if (!raw) {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid OSS config object');
  }
  const accessKeyId = raw.accessKeyId ?? raw.AccessKeyId ?? raw.access_key_id ?? raw.ak ?? process.env.OSS_ACCESS_KEY_ID;
  const accessKeySecret = raw.accessKeySecret ?? raw.AccessKeySecret ?? raw.access_key_secret ?? raw.sk ?? process.env.OSS_ACCESS_KEY_SECRET;
  const bucket = String(raw.bucket ?? raw.Bucket ?? process.env.OSS_BUCKET ?? DEFAULT_BUCKET).trim();
  const rawEndpoint = String(
    raw.endpoint ?? raw.Endpoint ?? process.env.OSS_ENDPOINT
      ?? (raw.region ? `oss-${String(raw.region).trim()}.aliyuncs.com` : DEFAULT_ENDPOINT),
  ).trim();
  const cleanEndpoint = rawEndpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const endpoint = cleanEndpoint.startsWith(`${bucket}.`) ? cleanEndpoint.slice(bucket.length + 1) : cleanEndpoint;
  if (!accessKeyId || !accessKeySecret) {
    throw new Error('Missing OSS AccessKey credentials in config');
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || !/^[a-z0-9.-]+$/.test(endpoint)) {
    throw new Error('Invalid OSS bucket or endpoint');
  }
  const host = `${bucket}.${endpoint}`;
  if (host !== `${DEFAULT_BUCKET}.${DEFAULT_ENDPOINT}`) {
    throw new Error(`Unsupported OSS host: ${host}`);
  }
  return { accessKeyId, accessKeySecret, bucket, endpoint, host };
}

function requestHttpsBuffer({
  httpsModule = https,
  url,
  method = 'GET',
  headers = {},
  body = null,
  timeoutMs = 60_000,
  maxResponseBytes = 64 * 1024,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    let req;
    try {
      req = httpsModule.request(url, { method, family: 4, headers }, (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > maxResponseBytes) {
            const err = new Error('OSS response exceeds allowed size limit');
            try { res.destroy(err); } catch {}
            fail(err);
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks, total),
          });
        });
        res.on('error', fail);
      });
    } catch (err) {
      fail(err);
      return;
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof req.setTimeout === 'function') {
      req.setTimeout(timeoutMs, () => {
        const err = Object.assign(new Error(`OSS request timed out after ${timeoutMs}ms`), {
          name: 'TimeoutError',
          code: 'ETIMEDOUT',
        });
        try { req.destroy(err); } catch {}
        fail(err);
      });
    }

    req.on('error', fail);
    if (body !== null && body.byteLength > 0) {
      req.write(body);
    }
    req.end();
  });
}

async function uploadPatchToOss({
  filePath,
  key,
  configPath = DEFAULT_CONFIG_PATH,
  config,
  verify = true,
  httpsModule = https,
  timeoutMs = 60_000,
}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('Expected --file <zipPath>');
  }
  const cleanKey = validateOssObjectKey(key);
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    throw new Error(`Patch file not found: ${filePath}`);
  }
  if (stat.size <= 0 || stat.size > MAX_PATCH_BYTES) {
    throw new Error(`Invalid patch file size: ${stat.size} bytes (maximum 24 MiB for KV and OSS)`);
  }

  const bytes = fs.readFileSync(filePath);
  const size = bytes.byteLength;
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const { accessKeyId, accessKeySecret, bucket, host } = resolveOssConfig({ configPath, config });
  const objectUrl = `https://${host}/${cleanKey}`;
  const manifest = cleanKey.startsWith('manifests/');
  const contentType = manifest ? 'application/json; charset=utf-8' : CONTENT_TYPE_ZIP;
  const date = new Date().toUTCString();
  const authorization = buildOssAuthHeader({
    method: 'PUT',
    contentMd5: '',
    contentType,
    date,
    bucket,
    key: cleanKey,
    accessKeyId,
    accessKeySecret,
  });

  const putRes = await requestHttpsBuffer({
    httpsModule,
    url: objectUrl,
    method: 'PUT',
    headers: {
      Host: host,
      Date: date,
      'Content-Type': contentType,
      'Content-Length': String(size),
      'Cache-Control': manifest ? 'public, max-age=15, must-revalidate' : IMMUTABLE_CACHE_CONTROL,
      Authorization: authorization,
    },
    body: bytes,
    timeoutMs,
    maxResponseBytes: 64 * 1024,
  });
  if (putRes.statusCode !== 200) {
    const snippet = putRes.body.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`OSS PUT failed (HTTP ${putRes.statusCode})${snippet ? `: ${snippet}` : ''}`);
  }

  let acceptRanges = null;
  if (verify) {
    const getRes = await requestHttpsBuffer({
      httpsModule,
      url: objectUrl,
      method: 'GET',
      headers: {
        Host: host,
        'Accept-Encoding': 'identity',
      },
      timeoutMs,
      maxResponseBytes: size + 1024,
    });
    if (getRes.statusCode !== 200) {
      throw new Error(`OSS verify GET failed (HTTP ${getRes.statusCode})`);
    }
    const actualSha256 = crypto.createHash('sha256').update(getRes.body).digest('hex');
    if (getRes.body.byteLength !== size || actualSha256 !== sha256) {
      throw new Error('OSS verify integrity mismatch (size or SHA-256)');
    }
    const rawAcceptRanges = getRes.headers['accept-ranges'];
    acceptRanges = typeof rawAcceptRanges === 'string' && rawAcceptRanges.trim()
      ? rawAcceptRanges.trim()
      : null;
  }

  return {
    ok: true,
    url: objectUrl,
    size,
    sha256,
    acceptRanges,
  };
}

async function runCli(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      file: { type: 'string' },
      key: { type: 'string' },
      config: { type: 'string' },
      'no-verify': { type: 'boolean', default: false },
    },
  });
  const result = await uploadPatchToOss({
    filePath: values.file,
    key: values.key,
    configPath: values.config || DEFAULT_CONFIG_PATH,
    verify: !values['no-verify'],
  });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  runCli().catch((error) => {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_BUCKET,
  DEFAULT_ENDPOINT,
  DEFAULT_CONFIG_PATH,
  validateOssObjectKey,
  buildOssAuthHeader,
  uploadPatchToOss,
};
