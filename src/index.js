
const TELEGRAM_API = "https://api.telegram.org";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("TXT 合并与拆包机器人运行正常。", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (request.method !== "POST" || url.pathname !== "/webhook") {
      return new Response("Not found", { status: 404 });
    }

    const suppliedSecret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );

    if (
      !env.TELEGRAM_WEBHOOK_SECRET ||
      suppliedSecret !== env.TELEGRAM_WEBHOOK_SECRET
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    ctx.waitUntil(
      handleUpdate(update, env).catch((err) => {
        console.error("处理失败：", err);
      })
    );

    return new Response("OK");
  },
};

async function handleUpdate(update, env) {
  const message = update.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;

  if (message.text === "/start" || message.text === "/help") {
    await sendMessage(env, chatId,
      "欢迎使用 TXT 机器人！\n\n" +
      "【功能一：两行合并】\n" +
      "直接发送 TXT 文件，中间用 Tab 合并相邻两行。\n\n" +
      "【功能二：TXT 拆包】\n" +
      "上传 TXT 文件时，在文件说明中填写：\n\n" +
      "/split 1000  每包1000行\n" +
      "/split 500   每包500行\n" +
      "/split 200   每包200行\n\n" +
      "例如：10000行选择200行，会拆成50个文件。\n" +
      "不足整包的剩余行数会放进最后一个文件。\n\n" +
      "不填写拆包指令，就执行两行合并。"
    );
    return;
  }

  const document = message.document;

  if (!document) {
    await sendMessage(env, chatId,
      "请发送 TXT 文件。\n\n" +
      "拆包时，在文件说明中填写 /split 1000、/split 500 或 /split 200。"
    );
    return;
  }

  const fileName = document.file_name || "input.txt";
  const isTxt =
    fileName.toLowerCase().endsWith(".txt") ||
    document.mime_type === "text/plain";

  if (!isTxt) {
    await sendMessage(env, chatId, "目前只处理 TXT 文件。");
    return;
  }

  if (document.file_size && document.file_size > 20 * 1024 * 1024) {
    await sendMessage(env, chatId,
      "文件超过 Telegram Bot API 的 20 MB 下载限制，请拆分后再发送。"
    );
    return;
  }

  // 读取上传文件说明，判断是否拆包。
  const caption = (message.caption || "").trim();
  let splitSize = null;

  const splitMatch = caption.match(/^\/split(?:@\w+)?\s+(1000|500|200)$/i);

  if (splitMatch) {
    splitSize = Number(splitMatch[1]);
  } else if (/^\/split\b/i.test(caption)) {
    await sendMessage(env, chatId,
      "拆包指令不正确，请使用：\n" +
      "/split 1000\n" +
      "/split 500\n" +
      "/split 200"
    );
    return;
  }

  await sendMessage(env, chatId,
    splitSize
      ? `收到文件，正在按照每包 ${splitSize} 行拆分……`
      : "收到文件，正在进行两行合并……"
  );

  const fileInfo = await telegramCall(env, "getFile", {
    file_id: document.file_id,
  });

  if (!fileInfo?.file_path) {
    throw new Error("Telegram 未返回 file_path");
  }

  const downloadUrl =
    `${TELEGRAM_API}/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileInfo.file_path}`;

  const fileResponse = await fetch(downloadUrl);

  if (!fileResponse.ok) {
    throw new Error(`下载文件失败：HTTP ${fileResponse.status}`);
  }

  const bytes = await fileResponse.arrayBuffer();

  if (bytes.byteLength > 20 * 1024 * 1024) {
    await sendMessage(env, chatId, "文件超过 20 MB 下载限制。");
    return;
  }

  let input;

  try {
    input = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    await sendMessage(env, chatId,
      "文件不是有效的 UTF-8 文本，请另存为 UTF-8 编码后重试。"
    );
    return;
  }

  const lines = getLines(input);
  const safeBase =
    fileName.replace(/\.txt$/i, "")
      .replace(/[^\p{L}\p{N}._-]/gu, "_")
      .slice(0, 80) || "converted";

  if (splitSize) {
    await splitAndSend(env, chatId, lines, splitSize, safeBase);
    return;
  }

  const output = pairAdjacentLines(lines);
  const outputBytes = new TextEncoder().encode(output);

  if (outputBytes.byteLength > 49 * 1024 * 1024) {
    await sendMessage(env, chatId, "合并后的文件过大，无法发送。");
    return;
  }

  await sendDocument(
    env,
    chatId,
    outputBytes,
    `${safeBase}_两行合并.txt`,
    `转换完成！\n原始行数：${lines.length}\n输出行数：${Math.ceil(lines.length / 2)}\n规则：每两行合并，Tab 分隔。`
  );
}

// 获取文本行，兼容 Windows、Unix、Mac 换行。
function getLines(input) {
  let normalized = input
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");

  if (normalized.endsWith("\n")) {
    normalized = normalized.slice(0, -1);
  }

  if (normalized === "") return [];

  return normalized.split("\n");
}

// 原来的两行合并功能。
function pairAdjacentLines(lines) {
  const result = [];

  for (let i = 0; i < lines.length; i += 2) {
    result.push(
      i + 1 < lines.length
        ? `${lines[i]}\t${lines[i + 1]}`
        : lines[i]
    );
  }

  return result.join("\n");
}

// TXT 拆包功能。
async function splitAndSend(env, chatId, lines, size, baseName) {
  if (lines.length === 0) {
    await sendMessage(env, chatId, "文件没有内容，无需拆包。");
    return;
  }

  const total = Math.ceil(lines.length / size);

  await sendMessage(env, chatId,
    `开始拆包！\n总行数：${lines.length}\n每包：${size} 行\n预计生成：${total} 个文件。`
  );

  const encoder = new TextEncoder();

  for (let i = 0; i < total; i++) {
    const start = i * size;
    const end = Math.min(start + size, lines.length);
    const part = lines.slice(start, end);
    const output = part.join("\n");
    const outputBytes = encoder.encode(output);

    const number = String(i + 1).padStart(
      String(total).length,
      "0"
    );

    const outputName =
      `${baseName}_第${number}包_共${total}包.txt`;

    await sendDocument(
      env,
      chatId,
      outputBytes,
      outputName,
      `拆包完成：第 ${i + 1}/${total} 包\n本包行数：${part.length}\n原文件总行数：${lines.length}`
    );
  }

  await sendMessage(env, chatId,
    `全部拆包完成！\n原文件：${lines.length} 行\n每包：${size} 行\n生成文件：${total} 个。`
  );
}

async function telegramCall(env, method, payload) {
  const response = await fetch(
    `${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );

  const data = await response.json();

  if (!response.ok || !data.ok) {
    throw new Error(
      `Telegram ${method} 失败：${data.description || response.status}`
    );
  }

  return data.result;
}

async function sendMessage(env, chatId, text) {
  return telegramCall(env, "sendMessage", {
    chat_id: chatId,
    text,
  });
}

async function sendDocument(env, chatId, bytes, filename, caption) {
  const form = new FormData();

  form.set("chat_id", String(chatId));
  form.set("caption", caption);
  form.set(
    "document",
    new Blob([bytes], { type: "text/plain" }),
    filename
  );

  const response = await fetch(
    `${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`,
    {
      method: "POST",
      body: form,
    }
  );

  const data = await response.json();

  if (!response.ok || !data.ok) {
    throw new Error(
      `Telegram sendDocument 失败：${data.description || response.status}`
    );
  }

  return data.result;
}
