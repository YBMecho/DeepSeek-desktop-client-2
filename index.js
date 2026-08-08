const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const PORT = 32719;
const ROOT_DIR = __dirname;

// 已缓存到本地的域名（对应根目录下同名文件夹）
const LOCAL_DOMAINS = [
  'apm.volccdn.com',
  'castatic.fengkongcloud.cn',
  'chat.deepseek.com',
  'fe-static.deepseek.com',
  'lf3-data.volccdn.com',
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function getMimeType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

// 本地服务器：URL 第一段路径当作域名，其余是该域名下的路径
// 例如 /fe-static.deepseek.com/chat/static/main.js -> 本地文件 fe-static.deepseek.com/chat/static/main.js
// 本地没有该文件时，反向代理去真实的 https://<域名>/<路径> 抓取并原样返回
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const hostname = segments[0];
      const restPath = segments.slice(1).map(decodeURIComponent);
      const localFile = hostname ? path.join(ROOT_DIR, hostname, ...restPath) : null;

      // 确保响应有 CORS 头，但避免重复
      const ensureCors = (headers) => {
        const h = { ...headers };
        // 处理多值数组情况
        if (Array.isArray(h['access-control-allow-origin'])) h['access-control-allow-origin'] = '*';
        else if (!h['access-control-allow-origin']) h['access-control-allow-origin'] = '*';
        return h;
      };

      if (localFile && fs.existsSync(localFile) && fs.statSync(localFile).isFile()) {
        res.writeHead(200, ensureCors({ 'Content-Type': getMimeType(localFile) }));
        if (path.extname(localFile) === '.html') {
          // 本地/代理内容的哈希与原始 integrity 属性不匹配，会被浏览器拦截，直接去掉该校验
          res.end(fs.readFileSync(localFile, 'utf8').replace(/\s+integrity="[^"]*"/g, ''));
        } else {
          fs.createReadStream(localFile).pipe(res);
        }
        return;
      }

      // 确定代理目标域名：已知域名 -> 对应域名；否则 -> chat.deepseek.com（处理相对 API 路径）
      const proxyHost = LOCAL_DOMAINS.includes(hostname) ? hostname : 'chat.deepseek.com';
      const proxyPath = LOCAL_DOMAINS.includes(hostname)
        ? `/${restPath.join('/')}${parsed.search}`
        : `${parsed.pathname}${parsed.search}`;
      const realUrl = `https://${proxyHost}${proxyPath}`;

      const proxyReq = https.request(realUrl, { method: req.method, headers: { ...req.headers, host: proxyHost } }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, ensureCors(proxyRes.headers));
        proxyRes.pipe(res);
      });
      proxyReq.on('error', () => { res.writeHead(502); res.end('Proxy fetch failed'); });
      req.pipe(proxyReq);
    });

    server.listen(PORT, '127.0.0.1', resolve);
  });
}

// 拦截页面对已知域名的绝对 URL 请求，改写到本地服务器
function setupInterception() {
  const filter = { urls: LOCAL_DOMAINS.map((d) => `*://${d}/*`) };
  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    const u = new URL(details.url);
    callback({ redirectURL: `http://127.0.0.1:${PORT}/${u.hostname}${u.pathname}${u.search}` });
  });
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // 注入 Cookie（可选，如果需要登录态）
  const cookies = [
    { url: 'http://127.0.0.1:32719', name: 'smidV2', value: '2026012118413326fe932f8edf57c6dfe782b8027dd90500f7e9ea131500810', expirationDate: 1803552093 },
    { url: 'http://127.0.0.1:32719', name: 'HWWAFSESTIME', value: '1786197595302' },
    { url: 'http://127.0.0.1:32719', name: 'HWWAFSESID', value: '863a61d2cdd63e0e6f59' },
    { url: 'http://127.0.0.1:32719', name: '.thumbcache_6b2e5483f9d858d7c661c5e276b6a6ae', value: 'nQf0WulFQP2raMgRh92CBQwj96FGmFMUsGXaxXC8SG3P2I2R5LSu0cGV8ZYXqPW9TAlmx6AhENi4D+hy9Bo7hg%3D%3D', expirationDate: 1820747688 },
    { url: 'http://127.0.0.1:32719', name: 'ds_session_id', value: '49045c473f0144d09b4d54b02a252a6c', sameSite: 'strict', secure: false },
  ];
  for (const c of cookies) await session.defaultSession.cookies.set(c);

  win.loadURL(`http://127.0.0.1:${PORT}/chat.deepseek.com/index.html`);
}

app.whenReady().then(async () => {
  await startServer();
  setupInterception();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
