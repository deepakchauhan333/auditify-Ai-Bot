# Deploying

The tool is built to run on one machine, bound to loopback, with no accounts.
That is the safe default and it stays the default. This document is for the case
where other people need to reach it.

---

## What a public deployment actually publishes

Not a report viewer. A **crawler trigger**.

Anyone who reaches the URL and signs in can point this server at any site on the
internet. A deep scan of 1,000 URLs is around 38,000 requests at one host, sent
from the server's IP address and attributed to whoever owns it. That is
indistinguishable from an attack if the target did not agree to it.

So the deployment has two jobs: keep strangers out, and keep the account list
short enough that you know everyone on it.

---

## Netlify and Vercel will not work

Both host static files and short-lived serverless functions. This is neither.

Pointing Netlify at this repository produces a **404**, and that is the honest
outcome — there is no `index.html` at the repository root because the UI lives in
`public/` and is served by the Node process. Setting the publish directory to
`public/` is worse, not better: the shell renders, every API call 404s, and you
get a dashboard that looks half-alive with no data in it.

| Needs | Serverless platform |
|---|---|
| Chromium, ~450 MB | Function bundles cap at 50 MB |
| Scans that run for 5–50 minutes | Functions time out in seconds |
| A SQLite file that persists | Filesystem is read-only except `/tmp`, wiped between invocations |
| One process holding a browser pool | Every invocation is a cold start |

It needs a container or a VM: Railway, Render, Fly.io, a DigitalOcean droplet,
or any box you can SSH into.

---

## The startup interlock

`server.host` defaults to `127.0.0.1`. Setting it to anything else makes the
server refuse to start unless **both** are true:

- `auth.enabled` is `true`
- at least one account exists

Refusing to start is deliberate. A warning in a log gets missed, and the failure
mode here is an open crawler on the public internet.

```
server.host is "0.0.0.0", which is reachable beyond this machine, but auth.enabled is false.
Enable authentication and create a user first:
  node src/cli.js user add <username>
Or set server.host back to 127.0.0.1.
```

---

## Accounts

```bash
node src/cli.js user add deepak      # prompts twice, never takes the password as an argument
node src/cli.js user list
node src/cli.js user password deepak # ends every session for that user
node src/cli.js user remove deepak
```

Passwords are read from stdin, never from a command-line argument — an argument
lands in shell history and in the process list. Scripted creation works too:

```bash
printf '%s\n%s\n' "$PASSWORD" "$PASSWORD" | node src/cli.js user add deepak
```

Stored as scrypt hashes (N=32768, r=8, p=1, 16-byte salt), roughly 100 ms per
verification. Nothing anywhere holds a plaintext password.

---

## How the session works

| | |
|---|---|
| Session cookie | `HttpOnly`, `SameSite=Strict`, `Secure` when the request arrived over TLS |
| Session store | SQLite, so a restart does not sign everyone out |
| Session id | 256 bits from the CSPRNG |
| CSRF | A second, JS-readable cookie echoed back in `X-Rillex-Csrf` on every write, compared against the value stored with the session |
| Lockout | 10 failures in 15 minutes, counted per username **and** per IP |
| Wrong password vs. no such user | Identical response, identical timing — the hash comparison runs either way |

Changing a password deletes every session for that user. A password change after
a suspected compromise is worthless if the attacker's session survives it.

---

## Free: run the audit on GitHub, host nothing

The cheapest deployment is no deployment. `.github/workflows/audit.yml` runs the
crawler on GitHub's machines and attaches the report to the run.

Free minutes come with every repository — 2,000 a month on a private one,
unlimited on a public one — and a runner has plenty of memory for Chromium. A
standard scan of 100 URLs takes about six minutes of that.

**On demand:** Actions → Audit → *Run workflow*. Type a URL, pick a mode, tick
*sitemap* to crawl the whole site.

**Weekly:** edit `sites.txt`. The scheduled run audits everything listed there
every Monday.

**The output** lands in two places: a summary table on the run page itself —
score, blocked pages, AI-blind pages and the top ten fixes, readable without
downloading anything — and `report.html`, `report.json`, `urls.csv` and
`bots.csv` attached as artifacts, kept 90 days.

Artifacts rather than GitHub Pages, deliberately. Pages is public, and a client's
audit on the open web is not yours to publish.

Add two repository secrets and every run also posts to Telegram:

| Secret | Value |
|---|---|
| `RILLEX_TELEGRAM_TOKEN` | Bot token |
| `RILLEX_TELEGRAM_CHAT` | Chat id |

Without them the step skips silently, so a fresh clone does not fail on it.

### What this cannot do

Nobody can open a browser and click *New scan* — there is no server running. Each
run starts with an empty database, so there is no history to compare against and
no URL explorer to click through. It produces reports, not a live dashboard.

For most audit work that is the whole job. When it is not, run the tool locally,
or deploy it.

---

## Railway or Render — no local Docker needed

The easiest route, and the one that does not require installing anything.

1. Push the repository to GitHub (already done).
2. Create a project on [Railway](https://railway.app) or [Render](https://render.com)
   and point it at the repository. Both detect the `Dockerfile` and build **in
   the cloud** — Docker does not have to exist on your machine.
3. Add a persistent volume mounted at `/data`.
4. Set these environment variables:

   | Variable | Value |
   |---|---|
   | `RILLEX_AUTH` | `true` |
   | `RILLEX_TRUST_PROXY` | `true` |
   | `RILLEX_ADMIN_USER` | your username |
   | `RILLEX_ADMIN_PASSWORD` | a long password |

5. Deploy. The first account is created at boot from those last two variables,
   because a container is not a machine you can easily open a shell on.
6. Sign in, change the password from Settings, then **delete
   `RILLEX_ADMIN_PASSWORD`** — anyone who can see the deployment config can read
   it.

`PORT` is read automatically; these platforms assign one and route to it.

---

## Docker on your own machine

Only if you have Docker installed.

```bash
docker build -t rillex .
docker run -d --name rillex \
  -p 7788:7788 \
  -v rillex-data:/data \
  -e RILLEX_AUTH=true \
  rillex
```

Then create the first account inside the container:

```bash
docker exec -it rillex node src/cli.js user add deepak
```

The volume on `/data` is not optional — SQLite, captured HTML and screenshots
all live there, and without it every scan disappears on restart.

The image is Playwright's own, pinned to the version in `package.json`, and runs
as the non-root `pwuser` it ships. A crawler that renders untrusted pages should
not be running as root.

### Environment variables

| Variable | Sets |
|---|---|
| `RILLEX_HOST` | `server.host` — the container sets `0.0.0.0` |
| `RILLEX_PORT` | `server.port` |
| `RILLEX_AUTH` | `auth.enabled` |
| `RILLEX_TRUST_PROXY` | `auth.trustProxy` — see below |
| `RILLEX_DB_FILE` | Database path |
| `RILLEX_TELEGRAM_TOKEN` | Bot token, so it never enters the image |
| `RILLEX_TELEGRAM_CHAT` | Chat id |
| `RILLEX_ADMIN_USER` / `RILLEX_ADMIN_PASSWORD` | Creates the first account at boot, once. Never overwrites an existing one, so leaving it set cannot reset a password you have since changed. |
| `PORT` | Honoured as a fallback for `RILLEX_PORT`, which is what container hosts assign |

`RILLEX_AUTH` cannot weaken anything on its own — a non-loopback host with auth
off still refuses to start.

---

## Behind a reverse proxy

Set `auth.trustProxy` to `true` **only** when a proxy you control terminates
every request. It makes the server read `X-Forwarded-For` and
`X-Forwarded-Proto`, which a client can otherwise set freely — with it on and no
real proxy in front, per-IP rate limiting is defeated by one header.

```nginx
location / {
    proxy_pass http://127.0.0.1:7788;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # SSE for live scan progress. Without these the progress screen stalls.
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

Terminate TLS at the proxy. Over plain HTTP the session cookie cannot carry
`Secure`, and a session id crossing the network in the clear is a session anyone
on the path can take.

---

## Before you expose it

- [ ] `auth.enabled` is `true` and accounts exist
- [ ] HTTPS, with a real certificate
- [ ] `auth.trustProxy` matches reality — on behind a proxy, off otherwise
- [ ] A volume mounted on the data directory
- [ ] `engine.perDomainRps` still sane; it is clamped to 50 but 50 is already a lot
- [ ] You know every name in `user list`

---

## The alternative worth considering first

If the point is showing results to a few people rather than letting them run
scans, none of this is needed:

```bash
node src/cli.js report --scan 15 --format html --out report.html
```

That is a single self-contained file with the scores, the bot matrix and the
whole fix list. No server, no accounts, no exposure — mail it, or drop it in a
shared folder. The Telegram integration does the same job continuously.

Expose the tool only when people need to *run* scans, not to read them.
