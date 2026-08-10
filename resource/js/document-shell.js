/**
 * 文档层拦截模块
 * 
 * 功能：通过 CDP Fetch 拦截 chat.deepseek.com 的文档请求，
 * 将响应体替换为本地 index.html 内容，同时移除 integrity 属性。
 * 保持 origin 为 https://chat.deepseek.com，使 API 请求能携带 Cookie。
 */

const fs = require('fs');
const path = require('path');

/**
 * 为窗口附加文档拦截逻辑
 * @param {BrowserWindow} win - Electron 窗口实例
 * @param {string} localHtmlPath - 本地 index.html 文件的绝对路径
 */
function attachDocumentShell(win, localHtmlPath) {
  const dbg = win.webContents.debugger;
  
  try {
    dbg.attach('1.3');
  } catch (err) {
    console.error('[document-shell] Failed to attach debugger:', err.message);
    return;
  }

  // 拦截 chat.deepseek.com 的所有文档响应
  dbg.sendCommand('Fetch.enable', {
    patterns: [{
      urlPattern: '*://chat.deepseek.com/*',
      resourceType: 'Document',
      requestStage: 'Response'
    }],
  }).catch(err => {
    console.error('[document-shell] Failed to enable Fetch:', err.message);
  });

  dbg.on('message', async (event, method, params) => {
    if (method !== 'Fetch.requestPaused') return;

    const { requestId, request, responseStatusCode, responseHeaders } = params;
    const url = request.url;

    try {
      // API 请求直接放行，不替换响应体
      if (url.includes('/api/')) {
        console.log('[document-shell] API request, pass through:', url);
        await dbg.sendCommand('Fetch.continueRequest', { requestId });
        return;
      }

      // 3xx 重定向直接放行让浏览器跟随
      if (responseStatusCode >= 300 && responseStatusCode < 400) {
        console.log('[document-shell] Redirect, pass through:', url);
        await dbg.sendCommand('Fetch.continueRequest', { requestId });
        return;
      }

      // 读取本地 HTML（每次重新读取方便调试）
      let localHtml;
      try {
        localHtml = fs.readFileSync(localHtmlPath, 'utf8');
      } catch (err) {
        console.error('[document-shell] Failed to read local HTML:', err.message);
        await dbg.sendCommand('Fetch.continueRequest', { requestId });
        return;
      }

      // 移除 integrity 属性，避免本地修改的静态资源被 SRI 拦截
      const strippedHtml = localHtml.replace(/\sintegrity="[^"]*"/g, '');

      console.log('[document-shell] Serving local HTML for:', url);

      // 保留原始响应头，但移除会冲突的 Content-Length 和 Content-Encoding
      const headers = (responseHeaders || []).filter(
        h => !/^(content-length|content-encoding)$/i.test(h.name)
      );

      // 添加正确的 Content-Length
      const bodyBuffer = Buffer.from(strippedHtml, 'utf8');
      headers.push({ name: 'Content-Length', value: String(bodyBuffer.length) });

      // 用本地 HTML 内容响应
      await dbg.sendCommand('Fetch.fulfillRequest', {
        requestId,
        responseCode: responseStatusCode || 200,
        responseHeaders: headers,
        body: bodyBuffer.toString('base64'),
      });
    } catch (err) {
      console.error('[document-shell] Error handling request:', err.message);
      // 出错时尝试放行
      try {
        await dbg.sendCommand('Fetch.continueRequest', { requestId });
      } catch {}
    }
  });

  console.log('[document-shell] Document interception attached for:', localHtmlPath);
}

module.exports = { attachDocumentShell };