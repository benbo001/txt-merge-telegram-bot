
const TELEGRAM_API = "https://api.telegram.org";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("Telegram TXT Merge Bot is running.");
    }

    if (url.pathname !== "/webhook" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (secret !== env.WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }

    const update = await request.json();
    await handleUpdate(update, env);

    return new Response("OK");
  }
};

async function handleUpdate(update, env) {
  const message = update.message;
  if (!message) return;

  const chatId = message.chat.id;

  if (message.text === "/start") {
    await sendMessage(env.BOT_TOKEN, chatId,
      "你好！我是 TXT 数据合并机器人。\n\n请发送 TXT 文件，我会每两行合并成一行，两个数据之间用空格分隔。最后剩余的一条数据会单独保留。");
    return;
  }

  if (message.text === "/help") {
    await sendMessage(env.BOT_TOKEN, chatId,
      "使用方法：直接发送 TXT 文件即可。\n每两行合并成一行，最后剩余一行单独保留。");
    return;
  }

  if (!message.document) {
    await sendMessage(env.BOT_TOKEN, chatId, "请发送 TXT 文件，不要直接发送文字。");
    return;
  }

  const document = message.document;
  if (!document.file_name?.toLowerCase().endsWith(".txt")) {
    await sendMessage(env.BOT_TOKEN, chatId, "请上传 .txt 格式的文件。");
    return;
  }

  if (document.file_size > 20 * 1024 * 1024) {
    await sendMessage(env.BOT_TOKEN, chatId, "文件超过 20MB，请拆分后再上传。");
    return;
  }

  try {
    await sendMessage(env.BOT_TOKEN, chatId, "收到文件，正在处理，请稍候……");

    const fileInfo = await telegram("getFile", env.BOT_TOKEN, {
      file_id: document.file_id
    });

    const fileResponse = await fetch(
      `https://api.telegram.org/file/bot${env.BOT_TOKEN}/${fileInfo.result.file_path}`
    );

    if (!fileResponse.ok) throw new Error("下载文件失败");

    const buffer = await fileResponse.arrayBuffer();
    const content = decodeText(buffer);
    const lines = content.split(/\r\n|\n|\r/).filter(line => line.trim() !== "");

    const merged = [];
    for (let i = 0; i < lines.length; i += 2) {
      merged.push(i + 1 < lines.length
        ? lines[i] + " " + lines[i + 1]
        : lines[i]);
    }

    const output = merged.join("\n");
    const filename = "merged_" + document.file_name;

    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("document", new Blob(
      ["\uFEFF" + output],
      { type: "text/plain;charset=utf-8" }
    ), filename);
    form.append("caption", "处理完成！共合并 " + merged.length + " 行。");

    const response = await fetch(
      `${TELEGRAM_API}/bot${env.BOT_TOKEN}/sendDocument`,
      { method: "POST", body: form }
    );

    if (!response.ok) throw new Error("发送文件失败");
  } catch (error) {
    await sendMessage(env.BOT_TOKEN, chatId,
      "处理失败，请稍后重试。错误：" + error.message);
  }
}

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  const encodings = ["utf-8", "gb18030", "utf-16le"];
  for (const encoding of encodings) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes)
        .replace(/^\uFEFF/, "");
    } catch {}
  }
  return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
}

async function telegram(method, token, data) {
  const response = await fetch(
    `${TELEGRAM_API}/bot${token}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram API 错误");
  return result;
}

async function sendMessage(token, chatId, text) {
  return telegram("sendMessage", token, {
    chat_id: chatId,
    text
  });
}
