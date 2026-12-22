# Telegram TXT 两行合并机器人

使用 GitHub 保存代码、Cloudflare Workers 运行、Telegram Bot 接收和返回 TXT 文件。

## 转换规则

输入（每行一条数据）：

```text
A
B
C
D
E
```

输出：

```text
A<TAB>B
C<TAB>D
E
```

- 每两行合并为一行，中间使用 Tab（制表符）。
- 奇数行时，最后一行原样保留。
- 支持 UTF-8 TXT、Windows/Unix 换行符和 UTF-8 BOM。
- 空行也视为一条数据行。
- 不会把文件末尾的换行符误认为额外数据行。

## 一、创建 Telegram 机器人

1. 在 Telegram 搜索 `@BotFather`。
2. 发送 `/newbot`，按提示设置名称和用户名。
3. BotFather 会给出 Bot Token。妥善保管，不要提交到 GitHub。

## 二、上传到 GitHub

1. 在 GitHub 新建一个仓库，例如 `txt-pair-telegram-bot`。
2. 将本项目所有文件上传到仓库，保持目录结构不变。
3. 确认 `src/index.js` 和 `wrangler.toml` 位于仓库根目录对应位置。

## 三、创建 Cloudflare Worker

1. 登录 Cloudflare Dashboard，打开 **Workers & Pages**。
2. 创建 Worker，或使用 Wrangler 部署本项目。
3. 将 GitHub 仓库连接到 Worker（Workers Builds / Git integration）。
4. 项目根目录使用默认值，Worker 名称应与 `wrangler.toml` 中的 `name` 一致。
5. 首次部署后，记下 Worker 地址，例如 `https://txt-pair-telegram-bot.<你的子域>.workers.dev`。

也可以在本地安装 Node.js 后执行：

```bash
npm install -g wrangler
wrangler login
wrangler deploy
```

## 四、设置 Worker 密钥

在项目目录运行以下命令，按提示分别输入值：

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

- `TELEGRAM_BOT_TOKEN`：BotFather 提供的 Token。
- `TELEGRAM_WEBHOOK_SECRET`：自己生成的一段随机字符串，只使用英文字母、数字、下划线和连字符，建议至少 32 个字符。

不要把这两个值写入源代码、`wrangler.toml` 或公开仓库。

## 五、设置 Telegram Webhook

把下面命令中的三个占位内容替换成自己的值：

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://<WORKER域名>/webhook","secret_token":"<TELEGRAM_WEBHOOK_SECRET>"}'
```

成功时 Telegram 会返回 `{"ok":true,"result":true,...}`。

检查 webhook：

```bash
curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo"
```

## 六、测试

1. 打开自己的 Telegram 机器人，点击 Start 或发送 `/start`。
2. 上传一个 `.txt` 文件（作为文件，不要粘贴成普通消息）。
3. 机器人会返回转换后的 `*_两行合并.txt` 文件。

## GitHub 自动部署

在 Cloudflare Dashboard 的 Workers & Pages 中，将 Worker 连接到 GitHub 仓库并启用自动构建。之后推送代码即可触发部署。也可以改用 GitHub Actions，但需要在 GitHub Secrets 中安全保存 Cloudflare API Token 和 Account ID。

## 限制与注意事项

- Telegram 官方云端 Bot API 的 `getFile` 下载限制为 20 MB；本项目对输入文件按 20 MB 限制处理。
- Telegram `sendDocument` 也有文件大小限制；本项目预留余量并在过大时提示。
- 建议只在私聊中使用。当前版本没有用户白名单，任何能找到机器人的人都可以向它发送文件。
- 文件内容只在本次 Worker 请求处理期间读取，不写入 KV、R2 或数据库。
- 默认按 UTF-8 解码；非 UTF-8 文件会提示重新保存为 UTF-8。
- 若需要限制只有自己能使用，请后续增加 Telegram 用户 ID 白名单。

## 安全

如果 Bot Token 曾经被提交到公开仓库，请立即通过 BotFather 撤销并重新生成。Webhook secret 与 Bot Token 不要分享给他人。
