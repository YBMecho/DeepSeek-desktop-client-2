const { app, BrowserWindow, session, webContents } = require('electron');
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

      // SPA 路由处理：chat.deepseek.com 的无扩展名路径（如 /sign_in）返回 index.html
      const isSpaRoute = hostname === 'chat.deepseek.com' && !path.extname(parsed.pathname);
      const fileToServe = isSpaRoute 
        ? path.join(ROOT_DIR, 'chat.deepseek.com', 'index.html')
        : localFile;

      if (fileToServe && fs.existsSync(fileToServe) && fs.statSync(fileToServe).isFile()) {
        res.writeHead(200, ensureCors({ 'Content-Type': getMimeType(fileToServe) }));
        if (path.extname(fileToServe) === '.html') {
          // 本地/代理内容的哈希与原始 integrity 属性不匹配，会被浏览器拦截，直接去掉该校验
          res.end(fs.readFileSync(fileToServe, 'utf8').replace(/\s+integrity="[^"]*"/g, ''));
        } else {
          fs.createReadStream(fileToServe).pipe(res);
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
        
        // 如果是 HTML，去掉 integrity 属性
        if (proxyRes.headers['content-type']?.includes('text/html')) {
          let body = '';
          proxyRes.setEncoding('utf8');
          proxyRes.on('data', chunk => body += chunk);
          proxyRes.on('end', () => {
            res.end(body.replace(/\s+integrity="[^"]*"/g, ''));
          });
        } else {
          proxyRes.pipe(res);
        }
      });
      proxyReq.on('error', () => { res.writeHead(502); res.end('Proxy fetch failed'); });
      req.pipe(proxyReq);
    });

    server.listen(PORT, '127.0.0.1', resolve);
  });
}

// /sign_in 必须保持真实 origin：微信按 redirect_uri 的域名校验，
// 一旦被改写成 127.0.0.1 就会返回错误页，二维码出不来
const SIGN_IN_PATH = '/sign_in';

function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

// 请求本身是 /sign_in 文档，或由 /sign_in 页面发出的子资源
function isSignInContext(details) {
  if (pathOf(details.url) === SIGN_IN_PATH) return true;
  const wc = details.webContentsId && webContents.fromId(details.webContentsId);
  return !!wc && pathOf(wc.getURL()) === SIGN_IN_PATH;
}

// 拦截页面对已知域名的绝对 URL 请求，改写到本地服务器
function setupInterception() {
  const filter = { urls: LOCAL_DOMAINS.map((d) => `*://${d}/*`) };
  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    if (isSignInContext(details)) {
      callback({});
      return;
    }
    const u = new URL(details.url);
    callback({ redirectURL: `http://127.0.0.1:${PORT}/${u.hostname}${u.pathname}${u.search}` });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // 直接访问真实的 chat.deepseek.com，通过拦截机制自动将静态资源重定向到本地
  win.loadURL(`https://chat.deepseek.com/sign_in`);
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
