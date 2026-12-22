# 中文版 Telegram TXT 数据合并机器人

## 功能

- 用户发送 `.txt` 文件，机器人自动处理并返回新文件。
- 每两行非空数据合并成一行。
- 两个数据之间使用一个空格。
- 如果最后剩下一条数据，则单独保留。
- 自动跳过空白行。
- 尝试识别 UTF-8、UTF-8 BOM、GB18030、UTF-16 编码。
- 输出统一为 UTF-8 编码。
- 提供中文 `/start` 和 `/help` 说明。

示例：

输入：
```text
111
222
333
444
555
```

输出：
```text
111 222
333 444
555
```

## 项目文件

```text
txt-merge-telegram-bot/
├── bot.py
├── requirements.txt
├── render.yaml
├── README.md
└── .gitignore
```

## 一、创建 Telegram Bot

1. 在 Telegram 中打开 [@BotFather](https://t.me/BotFather)。
2. 发送 `/newbot`。
3. 按提示设置机器人显示名称和用户名（用户名必须以 `bot` 结尾）。
4. 复制 BotFather 返回的 Token。
5. **不要把 Token 发给任何人，也不要提交到 GitHub。**

## 二、上传到 GitHub

1. 登录 [GitHub](https://github.com/) 并创建一个新仓库，例如 `txt-merge-telegram-bot`。
2. 将本项目中的所有文件上传到仓库根目录。
3. 建议将仓库设为 Private。即使是私有仓库，也不要把 Bot Token 写进代码。

## 三、部署到 Render

1. 登录 [Render](https://render.com/)。
2. 选择 **New → Web Service**，连接刚才的 GitHub 仓库。
3. Render 通常会识别仓库中的 `render.yaml`。确认配置：
   - Runtime：Python
   - Build Command：`pip install -r requirements.txt`
   - Start Command：`uvicorn bot:app --host 0.0.0.0 --port $PORT`
   - Instance Type：Free
4. 在服务的 **Environment** 页面添加环境变量：
   - `BOT_TOKEN`：填入 BotFather 提供的 Token。
   - `WEBHOOK_SECRET`：`render.yaml` 已配置自动生成；若 Render 未自动生成，请手动设置为 1–256 位、仅含英文字母、数字、下划线或连字符的随机字符串。
5. `RENDER_EXTERNAL_URL` 由 Render 自动提供，不需要手动填写。
6. 点击 Deploy，等待部署完成并显示 Live。

> 注意：Render 免费实例可能在闲置后休眠，唤醒需要时间；免费额度、休眠规则和可用性可能变化，以 Render 当前官方说明为准。免费方案不保证 24 小时即时在线。

## 四、测试机器人

1. 在 Telegram 中打开你创建的机器人。
2. 点击 Start，或发送 `/start`。
3. 发送一个 `.txt` 文件。
4. 机器人应返回 `TXT合并结果.txt`。
5. 可以发送 `/help` 查看规则。

也可以在浏览器打开 Render 分配的服务网址，看到类似：
```json
{"status":"ok","message":"TXT 数据合并助手运行正常"}
```

## 文件大小限制

当前版本使用 Telegram 官方托管 Bot API 的文件下载接口，单个输入文件最大支持 20MB。超过限制会提示用户。机器人发送文件也受 Telegram Bot API 的上传限制。

如果需要处理更大的文件，需要另行部署本地 Telegram Bot API Server 或采用其他文件传输架构；这不包含在当前免费云端基础版本中。

## 隐私与安全

- 不要公开 Bot Token。
- 不要把包含密码、身份信息或其他敏感内容的 TXT 文件发送给机器人。
- 当前程序在内存中处理文件，不会主动把文件保存到磁盘或数据库。
- Render 日志可能记录运行状态，不应在日志中输出 Token 或文件内容。

## 常见问题

### 机器人没有响应
- 确认 Render 服务状态为 Live。
- 检查 `BOT_TOKEN` 是否正确。
- 检查 Render 日志中是否有启动或 webhook 错误。
- 免费服务休眠后，首次响应可能较慢。

### 提示文件超过 20MB
这是当前 Telegram 官方云端 Bot API 下载接口的限制，不是 TXT 程序本身的限制。

### 中文乱码
请将原文件另存为 UTF-8 或 GB18030 编码后再发送。

### 空白行
当前版本会跳过空白行；每两条有效数据合并一次。
