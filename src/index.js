
const TELEGRAM_API = "https://api.telegram.org";

const MENU = {
  inline_keyboard: [
    [{ text: "两行合并", callback_data: "mode:merge" }],
    [{ text: "合并 + 拆包 500 行", callback_data: "mode:merge_split:500" }],
    [{ text: "拆包 1000 行", callback_data: "mode:split:1000" }],
    [{ text: "拆包 500 行", callback_data: "mode:split:500" }],
    [{ text: "拆包 200 行", callback_data: "mode:split:200" }],
  ],
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("TXT 合并与拆包机器人运行正常。");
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
        console.error("处理 Telegram update 失败：", err);
      })
    );

    return new Response("OK");
  },
};

async function handleUpdate(update, env) {
  if (update.callback_query) {
    await handleCallback(update.callback_query, env);
    return;
  }

  const message = update.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;

  if (message.text === "/start" || message.text === "/help") {
    await showMenu(env, chatId);
    return;
  }

  const document = message.document;

  if (!document) {
    await sendMessage(
      env,
      chatId,
      "请先选择一个功能，再发送 TXT 文件。",
      { reply_markup: MENU }
    );
    return;
  }

  const fileName = document.file_name || "input.txt";

  const isTxt =
    fileName.toLowerCase().endsWith(".txt") ||
    document.mime_type === "text/plain";

  if (!isTxt) {
    await sendMessage(env, chatId, "目前只支持 TXT 文件。", {
      reply_markup: MENU,
    });
    return;
  }

  const key = `mode:${chatId}`;
  const mode = await env.BOT_SETTINGS.get(key);

  if (!mode) {
    await sendMessage(
      env,
      chatId,
      "你还没有选择处理功能，请先点击下面的按钮。",
      { reply_markup: MENU }
    );
    return;
  }

  if (document.file_size && document.file_size > 20 * 1024 * 1024) {
    await sendMessage(
      env,
      chatId,
      "文件超过 20 MB 下载限制，请拆分后再发送。",
      { reply_markup: MENU }
    );

    await env.BOT_SETTINGS.delete(key);
    return;
  }

  // 一次选择只处理一个文件
  await env.BOT_SETTINGS.delete(key);

  try {
    await sendMessage(
      env,
      chatId,
      "收到 TXT 文件，正在处理，请稍等……"
    );

    const fileInfo = await telegramCall(env, "getFile", {
      file_id: document.file_id,
    });

    if (!fileInfo?.file_path) {
      throw new Error("Telegram 未返回文件路径");
    }

    const downloadUrl =
      `${TELEGRAM_API}/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileInfo.file_path}`;

    const fileResponse = await fetch(downloadUrl);

    if (!fileResponse.ok) {
      throw new Error(
        `下载文件失败：HTTP ${fileResponse.status}`
      );
    }

    const bytes = await fileResponse.arrayBuffer();

    if (bytes.byteLength > 20 * 1024 * 1024) {
      throw new Error("文件超过 20 MB 下载限制");
    }

    let input;

    try {
      input = new TextDecoder("utf-8", {
        fatal: true,
      }).decode(bytes);
    } catch {
      throw new Error(
        "文件不是 UTF-8 编码，请另存为 UTF-8 后重试"
      );
    }

    const lines = getLines(input);

    const safeBase =
      fileName
        .replace(/\.txt$/i, "")
        .replace(/[^\p{L}\p{N}._-]/gu, "_")
        .slice(0, 80) || "converted";

    // 普通两行合并
    if (mode === "merge") {
      await mergeFile(env, chatId, lines, safeBase);

    // 两行合并 + 拆包 500 行
    } else if (mode === "merge_split:500") {
      const mergedLines = mergeLines(lines);

      await splitFile(
        env,
        chatId,
        mergedLines,
        500,
        `${safeBase}_两行合并`
      );

    // 普通拆包
    } else {
      const size = Number(mode);

      if (![1000, 500, 200].includes(size)) {
        throw new Error("拆包设置无效，请重新选择功能");
      }

      await splitFile(
        env,
        chatId,
        lines,
        size,
        safeBase
      );
    }

    await sendMessage(
      env,
      chatId,
      "本次文件处理完成！请选择下一个功能：",
      { reply_markup: MENU }
    );

  } catch (err) {
    console.error("文件处理错误：", err);

    await sendMessage(
      env,
      chatId,
      `处理失败：${err.message}\n\n请重新选择功能后再发送文件。`,
      { reply_markup: MENU }
    );
  }
}

// 处理按钮点击
async function handleCallback(query, env) {
  const chatId = query.message?.chat?.id;
  if (!chatId) return;

  const data = query.data || "";

  let mode = null;
  let description = "";

  if (data === "mode:merge") {
    mode = "merge";
    description = "两行合并";

  } else if (data === "mode:merge_split:500") {
    mode = "merge_split:500";
    description = "两行合并 + 每包 500 行";

  } else if (data === "mode:split:1000") {
    mode = "1000";
    description = "每包 1000 行";

  } else if (data === "mode:split:500") {
    mode = "500";
    description = "每包 500 行";

  } else if (data === "mode:split:200") {
    mode = "200";
    description = "每包 200 行";
  }

  await telegramCall(env, "answerCallbackQuery", {
    callback_query_id: query.id,
  });

  if (!mode) return;

  await env.BOT_SETTINGS.put(
    `mode:${chatId}`,
    mode,
    { expirationTtl: 3600 }
  );

  await sendMessage(
    env,
    chatId,
    `已选择：${description}\n\n现在请发送 TXT 文件。`
  );
}

// 显示主菜单
async function showMenu(env, chatId) {
  await sendMessage(
    env,
    chatId,
    "欢迎使用 TXT 文件处理机器人！\n\n请选择要使用的功能：",
    { reply_markup: MENU }
  );
}

// 读取 TXT 行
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

// 两行合并，返回合并后的行数组
function mergeLines(lines) {
  const result = [];

  for (let i = 0; i < lines.length; i += 2) {
    result.push(
      i + 1 < lines.length
        ? `${lines[i]}\t${lines[i + 1]}`
        : lines[i]
    );
  }

  return result;
}

// 两行合并并发送文件
async function mergeFile(env, chatId, lines, baseName) {
  const result = mergeLines(lines);

  const output = result.join("\n");
  const outputBytes = new TextEncoder().encode(output);

  if (outputBytes.byteLength > 49 * 1024 * 1024) {
    throw new Error("合并后的文件过大，无法发送");
  }

  await sendDocument(
    env,
    chatId,
    outputBytes,
    `${baseName}_两行合并.txt`,
    `合并完成！\n原始行数：${lines.length}\n输出行数：${result.length}`
  );
}

// TXT 拆包
async function splitFile(env, chatId, lines, size, baseName) {
  if (lines.length === 0) {
    await sendMessage(env, chatId, "文件没有内容，无需拆包。");
    return;
  }

  const total = Math.ceil(lines.length / size);
  const encoder = new TextEncoder();

  await sendMessage(
    env,
    chatId,
    `开始拆包！\n总行数：${lines.length}\n每包：${size} 行\n预计生成：${total} 个文件。`
  );

  for (let i = 0; i < total; i++) {
    const start = i * size;
    const end = Math.min(start + size, lines.length);
    const part = lines.slice(start, end);

    const outputBytes = encoder.encode(part.join("\n"));

    if (outputBytes.byteLength > 49 * 1024 * 1024) {
      throw new Error(`第 ${i + 1} 包超过发送大小限制`);
    }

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
      `第 ${i + 1}/${total} 包\n本包行数：${part.length}\n原文件总行数：${lines.length}`
    );
  }

  await sendMessage(
    env,
    chatId,
    `全部拆包完成！\n原文件：${lines.length} 行\n每包：${size} 行\n生成文件：${total} 个。`
  );
}

// Telegram API 请求
async function telegramCall(env, method, payload) {
  const response = await fetch(
    `${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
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

// 发送文字
async function sendMessage(env, chatId, text, extra = {}) {
  return telegramCall(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...extra,
  });
}

// 发送 TXT 文件
async function sendDocument(
  env,
  chatId,
  bytes,
  filename,
  caption
) {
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
