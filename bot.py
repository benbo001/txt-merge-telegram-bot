import io
import logging
import os
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from telegram import Update
from telegram.ext import (
    Application,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)

BOT_TOKEN = os.environ["BOT_TOKEN"]
WEBHOOK_SECRET = os.environ["WEBHOOK_SECRET"]
# Render automatically provides this HTTPS URL to web services.
WEBHOOK_URL = os.environ["RENDER_EXTERNAL_URL"].rstrip("/")
MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024  # Telegram hosted Bot API download limit

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

telegram_app = Application.builder().token(BOT_TOKEN).build()


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(
        "👋 欢迎使用「TXT 数据合并助手」！\n\n"
        "请直接发送一个 .txt 文件，我会自动处理：\n"
        "• 每两行合并成一行\n"
        "• 两个数据之间用一个空格\n"
        "• 如果最后剩下一条，就单独保留\n"
        "• 空白行会自动跳过\n\n"
        "处理完成后，我会把新的 TXT 文件发还给你。\n"
        "发送 /help 查看示例。"
    )


async def help_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(
        "📖 使用说明\n\n"
        "原始内容：\n"
        "111\n222\n333\n444\n555\n\n"
        "处理结果：\n"
        "111 222\n333 444\n555\n\n"
        "规则：每两条非空数据合并成一行，以一个空格分隔；"
        "末尾不足两条时原样保留。\n\n"
        "支持常见 TXT 编码：UTF-8、带 BOM 的 UTF-8、GB18030、UTF-16。\n"
        "当前版本通过 Telegram 官方云端 Bot API 下载文件，"
        "单个文件最大支持 20MB。"
    )


def decode_text(data: bytes) -> str:
    for encoding in ("utf-8-sig", "gb18030", "utf-16"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    raise ValueError("无法识别文件编码，请将文件另存为 UTF-8 或 GB18030 编码后重试。")


def merge_lines(content: str) -> str:
    # Empty/whitespace-only lines are ignored. Other line contents are trimmed.
    lines = [line.strip() for line in content.splitlines() if line.strip()]
    merged = [
        lines[i] + " " + lines[i + 1] if i + 1 < len(lines) else lines[i]
        for i in range(0, len(lines), 2)
    ]
    return "\n".join(merged) + ("\n" if merged else "")


async def handle_document(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    message = update.effective_message
    document = message.document
    if document is None:
        return

    filename = document.file_name or "uploaded_file"
    if not filename.lower().endswith(".txt"):
        await message.reply_text("❌ 请发送 .txt 格式的文本文档。")
        return

    if document.file_size is not None and document.file_size > MAX_DOWNLOAD_BYTES:
        await message.reply_text(
            "❌ 文件超过 20MB，当前版本无法通过 Telegram 官方云端接口下载。\n"
            "请先拆小文件，或联系管理员升级为自建 Bot API Server 版本。"
        )
        return

    status = await message.reply_text("⏳ 正在读取并整理文件，请稍候……")
    try:
        telegram_file = await context.bot.get_file(document.file_id)
        raw = await telegram_file.download_as_bytearray()
        if len(raw) > MAX_DOWNLOAD_BYTES:
            await status.edit_text("❌ 文件超过当前版本的 20MB 下载限制。")
            return

        original = decode_text(bytes(raw))
        result = merge_lines(original)
        output = io.BytesIO(result.encode("utf-8"))
        output.name = "TXT合并结果.txt"

        await message.reply_document(
            document=output,
            filename="TXT合并结果.txt",
            caption="✅ 处理完成！每行两个数据，以空格分隔；末尾单条数据已保留。",
        )
        await status.delete()
    except ValueError as exc:
        await status.edit_text(f"❌ {exc}")
    except Exception:
        logger.exception("处理文件时发生错误")
        await status.edit_text("❌ 处理失败，请稍后重试或检查文件是否损坏。")


telegram_app.add_handler(CommandHandler("start", start))
telegram_app.add_handler(CommandHandler("help", help_command))
telegram_app.add_handler(MessageHandler(filters.Document.ALL, handle_document))


@asynccontextmanager
async def lifespan(app: FastAPI):
    await telegram_app.initialize()
    await telegram_app.start()
    await telegram_app.bot.set_webhook(
        url=f"{WEBHOOK_URL}/telegram",
        secret_token=WEBHOOK_SECRET,
        allowed_updates=Update.ALL_TYPES,
    )
    logger.info("Telegram webhook 已设置")
    try:
        yield
    finally:
        try:
            await telegram_app.bot.delete_webhook()
        finally:
            await telegram_app.stop()
            await telegram_app.shutdown()


app = FastAPI(title="TXT 数据合并助手", lifespan=lifespan)


@app.get("/")
async def health():
    return {"status": "ok", "message": "TXT 数据合并助手运行正常"}


@app.post("/telegram")
async def telegram_webhook(request: Request):
    supplied_secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", WEBHOOK_SECRET):
        logger.error("WEBHOOK_SECRET 格式不符合 Telegram 要求")
        raise HTTPException(status_code=500, detail="Webhook configuration error")
    if supplied_secret != WEBHOOK_SECRET:
        raise HTTPException(status_code=403, detail="Forbidden")

    payload = await request.json()
    update = Update.de_json(payload, telegram_app.bot)
    await telegram_app.process_update(update)
    return {"ok": True}
