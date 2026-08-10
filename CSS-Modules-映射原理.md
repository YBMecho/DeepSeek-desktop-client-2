# CSS Modules Hash 映射原理与自动化方案

## 一、当前实现原理

### 1.1 CSS Modules 的 Hash 生成机制

DeepSeek 前端使用了 **CSS Modules** 技术，构建工具（如 Webpack/Rspack）在打包时会：

- 将原始类名（如 `.user-message`）转换成带 hash 的类名（如 `.d29f3d7d`）
- 这个 hash 是根据文件路径、类名、内容等信息计算出来的
- 每次官方改版或重新构建，hash 可能会变化

**示例：**
```css
/* 源代码 */
.userMessage { color: blue; }

/* 构建后 */
.d29f3d7d { color: blue; }
```

### 1.2 当前的"映射"实现

目前的 `selectors.js` 并**不是真正的自动映射**，而是一个**手动维护的查找表**：

```javascript
export const SELECTORS = {
    // 人类可读的名称 → 手动记录的 CSS Modules Hash
    messageUserMark: 'd29f3d7d',      // ← 手动从浏览器开发者工具抄下来的
    messageAiContainer: '_4f9bf79',   // ← 同样是手动记录
    messageUserContainer: '_9663006',
    messageContent: '_63c77b1',
    // ...
};
```

**工作流程：**

1. 开发者打开 DeepSeek 网站
2. 用浏览器开发者工具检查元素，找到实际渲染的 HTML：
   ```html
   <div class="ds-message d29f3d7d">...</div>
   ```
3. 手动将 `d29f3d7d` 记录到 `SELECTORS.messageUserMark`
4. 当 DeepSeek 官方改版后，hash 可能变成 `e3a4b5c6`，需要**重新手动查看并更新**