const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PORT = 32719;
const ROOT_DIR = __dirname;

// 默认 profile 目录 %APPDATA%\DeepSeek 与官方桌面端同名，共用会互锁缓存文件
// （启动报 Unable to move the cache / quota database 拒绝访问），换用独占目录
app.setPath('userData', path.join(app.getPath('appData'), 'DeepSeek-local'));

// 单实例：重复启动只聚焦已有窗口，避免两个实例抢占 profile 目录和本地端口
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) win.focus();
  });
}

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
// 只服务本地已存在的文件，其余请求根本不会被改写到这里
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
        // no-cache：本地文件随时会改，避免 Chromium 启发式缓存导致改动不生效
        res.writeHead(200, ensureCors({ 'Content-Type': getMimeType(localFile), 'Cache-Control': 'no-cache' }));
        fs.createReadStream(localFile).pipe(res);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(PORT, '127.0.0.1', resolve);
  });
}

// 线上 HTML 给 main.*.js 和 default-vendors.*.js 写了 SRI（integrity）校验，
// 本地改过的文件哈希对不上会被浏览器拦截。HTML 本身必须走真实网络（保持源站和登录 Cookie），
// 所以用 CDP Fetch 拦截文档响应，剥掉 integrity 属性后再交给页面，本地 JS 即可生效。
function stripSRI(win) {
  const dbg = win.webContents.debugger;
  try { dbg.attach('1.3'); } catch {}
  dbg.sendCommand('Fetch.enable', {
    patterns: [{ urlPattern: '*://chat.deepseek.com/*', resourceType: 'Document', requestStage: 'Response' }],
  });
  dbg.on('message', async (event, method, params) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId } = params;
    try {
      const { body, base64Encoded } = await dbg.sendCommand('Fetch.getResponseBody', { requestId });
      const html = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
      const stripped = html.replace(/\sintegrity="[^"]*"/g, '');
      if (stripped === html) {
        dbg.sendCommand('Fetch.continueRequest', { requestId });
        return;
      }
      console.log('[sri] stripped integrity:', params.request.url);
      const headers = (params.responseHeaders || []).filter(
        (h) => !/^(content-length|content-encoding)$/i.test(h.name)
      );
      const buf = Buffer.from(stripped, 'utf8');
      headers.push({ name: 'Content-Length', value: String(buf.length) });
      dbg.sendCommand('Fetch.fulfillRequest', {
        requestId,
        responseCode: params.responseStatusCode || 200,
        responseHeaders: headers,
        body: buf.toString('base64'),
      });
    } catch {
      // 拿不到响应体（如重定向）就放行，页面照常用线上版本
      try { dbg.sendCommand('Fetch.continueRequest', { requestId }); } catch {}
    }
  });
}

// 只把本地已缓存的静态文件改写到本地服务器。
// API 等动态请求必须保持原域名，否则会变成跨域请求、丢掉登录 Cookie。
function setupInterception() {
  const filter = { urls: LOCAL_DOMAINS.map((d) => `*://${d}/*`) };
  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    const u = new URL(details.url);
    const file = path.join(ROOT_DIR, u.hostname, ...u.pathname.split('/').filter(Boolean));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      console.log('[local]', details.url, '->', file);
      callback({ redirectURL: `http://127.0.0.1:${PORT}/${u.hostname}${u.pathname}${u.search}` });
    } else {
      callback({});
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'DeepSeek',
    icon: path.join(__dirname, 'resource', 'icons', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // 防止页面覆盖窗口标题
  win.on('page-title-updated', (event) => event.preventDefault());

  // 直接访问真实的 chat.deepseek.com，通过拦截机制自动将静态资源重定向到本地
  stripSRI(win);
  win.loadURL(`https://chat.deepseek.com/sign_in`);
}

app.whenReady().then(async () => {
  // 清掉旧缓存，避免磁盘缓存里的旧 HTML/JS 绕过拦截
  await session.defaultSession.clearCache();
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
