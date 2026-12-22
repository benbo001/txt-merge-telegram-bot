const TELEGRAM_API = "https://api.telegram.org";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("TXT 两行合并机器人运行正常。", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (request.method !== "POST" || url.pathname !== "/webhook") {
      return new Response("Not found", { status: 404 });
    }

    // Telegram 会在每个 webhook 请求中携带此校验请求头。
    const suppliedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!env.TELEGRAM_WEBHOOK_SECRET || suppliedSecret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    // 尽快确认 webhook，实际处理放到 Worker 后台继续执行。
    ctx.waitUntil(handleUpdate(update, env).catch((err) => {
      console.error("处理 Telegram update 失败：", err);
    }));
    return new Response("OK");
  },
};

async function handleUpdate(update, env) {
  const message = update.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;

  if (message.text === "/start" || message.text === "/help") {
    await sendMessage(env, chatId,
      "你好！请直接发送一个 .txt 文档。\n\n我会将相邻两行合并为一行，中间用 Tab 分隔；如果最后剩下一行，就原样保留。\n\n示例：\nA\nB\nC\nD\n\n结果：\nA    B\nC    D"
    );
    return;
  }

  const document = message.document;
  if (!document) {
    await sendMessage(env, chatId, "请发送 TXT 文档（作为文件上传），我会帮你每两行合并成一行。");
    return;
  }

  const fileName = document.file_name || "input.txt";
  const isTxt = fileName.toLowerCase().endsWith(".txt") ||
    document.mime_type === "text/plain";
  if (!isTxt) {
    await sendMessage(env, chatId, "目前只处理 .txt 文档，请重新发送 TXT 文件。");
    return;
  }

  // Telegram Bot API 云端 getFile 下载限制为 20 MB。
  if (document.file_size && document.file_size > 20 * 1024 * 1024) {
    await sendMessage(env, chatId, "文件超过 Telegram Bot API 的 20 MB 下载限制，请拆分后再发送。");
    return;
  }

  await sendMessage(env, chatId, "收到文件，正在转换……");

  const fileInfo = await telegramCall(env, "getFile", { file_id: document.file_id });
  const filePath = fileInfo?.file_path;
  if (!filePath) throw new Error("Telegram 未返回 file_path");

  const downloadUrl = `${TELEGRAM_API}/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`;
  const fileResponse = await fetch(downloadUrl);
  if (!fileResponse.ok) throw new Error(`下载 Telegram 文件失败：HTTP ${fileResponse.status}`);

  const bytes = await fileResponse.arrayBuffer();
  if (bytes.byteLength > 20 * 1024 * 1024) {
    await sendMessage(env, chatId, "文件超过 20 MB 限制，请拆分后再发送。");
    return;
  }

  let input;
  try {
    input = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    await sendMessage(env, chatId, "文件不是有效的 UTF-8 文本。请将 TXT 另存为 UTF-8 编码后重试。");
    return;
  }

  const output = pairAdjacentLines(input);
  const outputBytes = new TextEncoder().encode(output);
  if (outputBytes.byteLength > 49 * 1024 * 1024) {
    await sendMessage(env, chatId, "转换后的文件过大，无法通过 Telegram Bot API 发送。");
    return;
  }

  const safeBase = fileName.replace(/\.txt$/i, "").replace(/[^\p{L}\p{N}._-]/gu, "_").slice(0, 80) || "converted";
  const outputName = `${safeBase}_两行合并.txt`;
  await sendDocument(env, chatId, outputBytes, outputName,
    `转换完成！\n原始行数：${countLines(input)}\n输出行数：${countLines(output)}\n规则：每两行合并，Tab 分隔；奇数行最后一行保留。`
  );
}

function pairAdjacentLines(input) {
  // 去掉 UTF-8 BOM；兼容 Windows、Unix 和旧式 Mac 换行。
  let normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // 文件末尾的换行符不是额外数据行，不将其误认为空白数据。
  if (normalized.endsWith("\n")) normalized = normalized.slice(0, -1);
  if (normalized === "") return "";

  const lines = normalized.split("\n");
  const result = [];
  for (let i = 0; i < lines.length; i += 2) {
    result.push(i + 1 < lines.length ? `${lines[i]}\t${lines[i + 1]}` : lines[i]);
  }
  return result.join("\n");
}

function countLines(input) {
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (normalized === "") return 0;
  return normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n").length
    : normalized.split("\n").length;
}

async function telegramCall(env, method, payload) {
  const response = await fetch(`${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    throw new Error(`Telegram ${method} 失败：${data.description || response.status}`);
  }
  return data.result;
}

async function sendMessage(env, chatId, text) {
  return telegramCall(env, "sendMessage", { chat_id: chatId, text });
}

async function sendDocument(env, chatId, bytes, filename, caption) {
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("caption", caption);
  form.set("document", new Blob([bytes], { type: "text/plain" }), filename);

  const response = await fetch(`${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form,
  });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    throw new Error(`Telegram sendDocument 失败：${data.description || response.status}`);
  }
  return data.result;
}
