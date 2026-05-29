# 部署指南

文档站点是纯静态站点，构建产物在 `docs/.vitepress/dist/`。
本文给几种常见的部署方式。

---

## 一、本地预览

```bash
# 构建后预览（推荐验证生产产物）
npx vitepress build docs
npx vitepress preview docs

# 或开发模式（热重载）
npx vitepress dev docs
```

---

## 二、Nginx 部署

把 `docs/.vitepress/dist/` 上传到服务器某个目录（如 `/var/www/docs`），然后配 Nginx：

```nginx
server {
    listen 80;
    server_name docs.example.com;

    root /var/www/docs;
    index index.html;

    # 静态资源缓存
    location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
        expires 30d;
        add_header Cache-Control "public, no-transform";
    }

    # HTML 不缓存，方便更新
    location ~* \.html$ {
        expires -1;
        add_header Cache-Control "no-cache, no-store, must-revalidate";
    }

    # SPA fallback：所有未匹配路径返回 index.html
    location / {
        try_files $uri $uri/ $uri.html /index.html;
    }

    # gzip
    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml text/javascript;
}
```

启用 HTTPS：用 certbot 一键搞定，或者参考 Nginx 官方文档。

---

## 三、Caddy 部署

`Caddyfile`：

```caddy
docs.example.com {
    root * /var/www/docs
    try_files {path} {path}/ {path}.html /index.html
    file_server
    encode gzip zstd
}
```

Caddy 会自动签发 HTTPS 证书。

---

## 四、对象存储 / CDN（OSS / COS / S3）

把 `dist/` 整个上传到 bucket，启用静态站点托管：
- **404 页**指向 `index.html`（实现 SPA fallback）
- **首页**：`index.html`

绑定 CDN + HTTPS 即可。

---

## 五、Vercel / Netlify

仓库直接连过去即可，构建命令：

```
npm install && npx vitepress build docs
```

输出目录：

```
docs/.vitepress/dist
```

注意：Vercel/Netlify 默认 build 内存可能不够（VitePress 处理上千篇 md 会 OOM），需要在项目设置里加环境变量：

```
NODE_OPTIONS=--max-old-space-size=12288
```

---

## 六、子路径部署

如果不是顶层域名而是部署在 `https://example.com/docs/`，编辑 `docs/.vitepress/config.mjs`：

```js
export default defineConfig({
  base: '/docs/',   // 末尾斜杠不能省
  // ... 其他配置
})
```

然后重新 build。

---

## 七、常见问题

### Q1：build 时 OOM（Out of memory）

文档量大（千篇级）时容易 OOM。`scripts/import_docs.sh` 默认会设：

```
export NODE_OPTIONS="--max-old-space-size=12288"
```

如果手动跑 build，也得显式带上这个变量。

### Q2：切换语言 404

确保 `docs/index.md` 和 `docs/en/index.md` 都存在。
`scripts/import_docs.sh` 会自动检查并从 `templates/` 恢复，正常不会出现这个问题。

### Q3：sidebar 顺序乱

`docs/_index.json` 和 `docs/en/_index.json` 决定 sidebar 顺序，必须来自文档包。
如果导入后 sidebar 乱序，先确认 `docs/_index.json` 是否存在；若没有，说明文档包不完整，请联系提供方重打。

### Q4：Node 版本

必须 ≥ v20。v14 / v16 / v18 都会报 `SyntaxError: Unexpected token '??='` 之类。

```bash
node -v   # 必须 v20.x 或以上
```

### Q5：图片不显示

图片路径在 `docs/assets/` 和 `docs/en/assets/`，是 import 进来的。
如果显示不出来，确认这两个目录在 dist 里有对应的输出（构建时 VitePress 会拷贝 public 资源）。
