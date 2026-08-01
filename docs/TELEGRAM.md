# Telegram

Post audit results straight into a group, and start audits from one.

---

## Why polling, not webhooks

The bot calls Telegram; Telegram never calls the bot. That is deliberate — a
webhook would need this machine to accept inbound connections from the internet,
and the server binds `127.0.0.1` only by design. With long polling every
connection is outbound, so the tool stays reachable from nowhere, and it works
behind any router without a port forward, a tunnel or a static IP.

The cost is one held-open request every 30 seconds while idle.

---

## Setup

### 1. Create the bot

Message [@BotFather](https://t.me/BotFather) and send `/newbot`. Answer the two
questions and it replies with a token that looks like:

```
8123456789:AAG3xY7pQw-Kn2mLd9fRt5vBcXz1aS4eH0I
```

That token is a bearer credential — anyone holding it can post as your bot and
read everything sent to it. Treat it like a password.

### 2. Give the tool the token

Settings → **Telegram** → paste it into *Bot token* → **Save**.

It is written to `config.json`, which is gitignored. It is never returned by the
API: `GET /api/settings` reports `"<set>"`, and the Telegram endpoint reports
`hasToken: true`. It is redacted from log lines too, including inside URLs.

### 3. Add the bot to your group

Add it as a member, then — important — either promote it to admin or turn off
BotFather's privacy mode (`/setprivacy` → Disable). By default a bot in a group
only receives messages that start with `/`, which is all this bot needs, but
privacy mode can also hide those in some group types.

### 4. Get the chat id

Send `/chatid` in the group. The bot replies with it:

```
This chat's id is -1001234567890
```

Group ids are negative. Put it in *Post results to this chat*, and put it in
*Chats allowed to start scans* as well.

### 5. Test

Press **Test connection**. A message appears in the group if everything is
wired up. If it says the chat was not found, the bot has not been added to that
group yet.

---

## Running the bot

```bash
node src/cli.js telegram
```

It stays in the foreground and prints `@yourbot is listening`. Leave it running
alongside `npm start` — they are separate processes and either can run without
the other.

| Command | What it does |
|---|---|
| `/scan example.com` | Crawl one page, post the fix list back |
| `/scan example.com deep` | All 38 bots per URL — slower, much more detail |
| `/sitemap example.com` | Crawl every URL in the site's sitemap |
| `/last` | Re-post the most recent finished scan |
| `/status` | What is running right now |
| `/chatid` | This chat's id — works from any chat |
| `/help` | The list above |

---

## The allowlist is not optional

A bot added to a group receives commands from **everyone in it**, and `/scan`
makes this machine crawl a site. Without a gate, anyone who joins the group — or
who adds your bot to a group of their own — could point tens of thousands of
requests at a host they do not own, from your IP address.

`telegram.allowedChatIds` is that gate. Only listed chats can start work.
Everything else gets one reply telling it the chat is not allowed, and the
attempt is logged with a warning.

`/chatid` and `/help` are the only commands that work from an unapproved chat —
you cannot allowlist a chat without first knowing its id, and neither one starts
any work.

The ownership acknowledgement still applies. Configuring an allowed chat *is*
the acknowledgement, and `/help` says so.

---

## What gets posted

Two things, every time.

**A summary message** — scan name, URL count, average score, the one-line
verdict, and the top five fixes with severity, scope, score impact and effort.
Under 4,096 characters by construction, so it is never truncated mid-task.

**A Markdown attachment** — the whole action plan. Every task with why it
matters, why it happens, numbered fix steps, a verify command and the affected
URLs. A 58-task plan is around 65 KB, which would be fifteen messages inline and
is one file instead.

Preview exactly what would be sent, without sending it:

```bash
curl -s localhost:7788/api/integrations/telegram/preview/14
```

---

## Posting automatically

With *Post automatically when a scan finishes* on, every scan that completes —
from the UI, the CLI or Telegram itself — posts to the configured chat.

The post happens **after** the scan is marked complete, deliberately. It is an
outbound call to a third party, and a Telegram outage must never leave a finished
scan looking unfinished. A failure is logged and shown in the scan's event log;
nothing is retried, because a stale audit posted an hour late is worse than one
that did not arrive.

To post an older scan by hand:

```bash
node src/cli.js share --scan 14
```

---

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/integrations/telegram` | Current settings. Never includes the token. |
| `PUT /api/integrations/telegram` | Save settings. Omit `botToken` to leave it untouched; send `""` to clear it. |
| `POST /api/integrations/telegram/test` | Verify the token, and post a test message when a chat id is set. |
| `GET /api/integrations/telegram/preview/:scanId` | Exactly what would be posted. Sends nothing. |
| `POST /api/integrations/telegram/scans/:scanId` | Post that scan now. |

Errors carry stable codes rather than Telegram's prose: `BAD_TOKEN`,
`CHAT_NOT_FOUND`, `BOT_BLOCKED`, `RATE_LIMITED`, `NO_TOKEN`, `TIMEOUT`,
`NETWORK`.

---

## Config

```json
{
  "telegram": {
    "enabled": false,
    "botToken": null,
    "chatId": null,
    "threadId": null,
    "allowedChatIds": [],
    "postOnComplete": true,
    "minUrlsToPost": 1
  }
}
```

`threadId` targets one topic inside a forum-style group. `minUrlsToPost` skips
posting for tiny scans, which is useful when the completion hook is on and you
run single-URL checks often.

---

## Things worth knowing

- **Group ids exceed 2³¹.** They arrive from Telegram as numbers and are stored
  as strings; the allowlist compares as strings for that reason. A strict
  numeric comparison would lock you out of your own group.
- **Rate limits.** Telegram allows roughly 20 messages per minute to one group.
  One summary plus one document per scan is nowhere near it; posting each task
  as its own message would be.
- **Message formatting is HTML, not MarkdownV2.** MarkdownV2 requires escaping
  eighteen characters, several of which appear constantly in URLs and code, and
  one missed escape rejects the whole message. HTML needs three.
- **Page titles are hostile input.** They come from crawled sites and are escaped
  before they reach a message, the same as everywhere else in this codebase.
- **The bot posts, it does not read.** It only reacts to `/` commands and stores
  nothing from the group.
