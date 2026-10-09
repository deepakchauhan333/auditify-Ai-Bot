import { Router } from 'express';
import { getConfig, getFileConfig, saveOverrides, mergeConfig } from '../../config.js';
import { getMe, sendMessage, escapeHtml } from '../../integrations/telegram.js';
import { postScan } from '../../integrations/telegramBot.js';
import { buildScanPost } from '../../integrations/telegramReport.js';
import { getScan } from '../../db/queries/scans.js';
import { badRequest, notFoundError, asyncRoute, requireIntParam } from '../middleware.js';

export const integrationsRouter = Router();

/**
 * A bot token is a bearer credential: anyone holding it can post as the bot and
 * read everything sent to it. It is never returned by the API — the client is
 * told whether one is set, not what it is.
 */
function publicTelegramSettings(config = getConfig()) {
  const telegram = config.telegram ?? {};
  return {
    enabled: !!telegram.enabled,
    hasToken: !!telegram.botToken,
    chatId: telegram.chatId ?? null,
    threadId: telegram.threadId ?? null,
    allowedChatIds: telegram.allowedChatIds ?? [],
    postOnComplete: telegram.postOnComplete !== false,
  };
}

integrationsRouter.get('/telegram', (req, res) => {
  res.json(publicTelegramSettings());
});

integrationsRouter.put('/telegram', (req, res) => {
  const body = req.body ?? {};
  const patch = {};

  // An empty string clears the token; omitting the field leaves it untouched,
  // so saving other settings from the UI cannot wipe a token by accident.
  if (body.botToken !== undefined) patch.botToken = body.botToken || null;
  if (body.chatId !== undefined) patch.chatId = body.chatId || null;
  if (body.threadId !== undefined) patch.threadId = body.threadId || null;
  if (body.enabled !== undefined) patch.enabled = !!body.enabled;
  if (body.postOnComplete !== undefined) patch.postOnComplete = !!body.postOnComplete;

  if (body.allowedChatIds !== undefined) {
    if (!Array.isArray(body.allowedChatIds)) throw badRequest('INVALID_VALUE', 'allowedChatIds must be an array');
    patch.allowedChatIds = body.allowedChatIds.map(String).filter(Boolean);
  }

  saveOverrides(mergeConfig(getFileConfig(), { telegram: patch }));
  res.json(publicTelegramSettings());
});

/** Proves the token works and, when a chat is configured, that posting works too. */
integrationsRouter.post('/telegram/test', asyncRoute(async (req, res) => {
  const telegram = getConfig().telegram ?? {};
  if (!telegram.botToken) throw badRequest('NOT_CONFIGURED', 'no bot token is set');

  const identity = await getMe(telegram.botToken);
  if (!identity.ok) throw badRequest(identity.error.code, identity.error.message);

  const chatId = req.body?.chatId ?? telegram.chatId;
  if (!chatId) {
    res.json({ ok: true, bot: identity.result.username, delivered: false });
    return;
  }

  const sent = await sendMessage(
    telegram.botToken, chatId,
    `Connected. <b>${escapeHtml(identity.result.username)}</b> will post audit results here.`,
    { threadId: telegram.threadId ?? null },
  );
  if (!sent.ok) throw badRequest(sent.error.code, sent.error.message);

  res.json({ ok: true, bot: identity.result.username, delivered: true });
}));

/** Preview exactly what would be posted, without sending anything. */
integrationsRouter.get('/telegram/preview/:scanId', (req, res) => {
  const scanId = requireIntParam(req.params.scanId, 'scan id');
  if (!getScan(scanId)) throw notFoundError(`no scan ${scanId}`);

  const post = buildScanPost(scanId, { origin: `http://localhost:${getConfig().server.port}` });
  res.json({
    summary: post.summary,
    filename: post.filename,
    documentBytes: post.document ? Buffer.byteLength(post.document) : 0,
    taskCount: post.taskCount,
  });
});

integrationsRouter.post('/telegram/scans/:scanId', asyncRoute(async (req, res) => {
  const scanId = requireIntParam(req.params.scanId, 'scan id');
  if (!getScan(scanId)) throw notFoundError(`no scan ${scanId}`);

  const result = await postScan(scanId, { chatId: req.body?.chatId ?? null });
  if (!result.ok) throw badRequest(result.error.code, result.error.message);
  res.json({ ok: true, scanId });
}));

export default integrationsRouter;
