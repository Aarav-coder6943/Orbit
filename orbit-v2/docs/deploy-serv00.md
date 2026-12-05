# ORBIT — Serv00 Deployment Runbook

Serv00: free SSH hosting (no payment method), 3 GB disk, 512 MB RAM, 15
background processes, cron, Python. EU servers. Run by a non-profit.

Replaces the Oracle plan (Oracle now requires a payment method).

## Step 0 — User: create the account (≈2 minutes)

1. Go to https://www.serv00.com/register-account/
2. Email + password (save it — needed for the control panel).
3. Confirm the email if it asks.
4. Sign in at https://www.serv00.com/sign-in/ → note which panel
   (panel0–panel16.serv00.com) you're assigned to.

## Step 1 — Get SSH credentials

- Panel → access data: username, server hostname (e.g. `sX.serv00.com`),
  port 22.
- Add your SSH public key (panel has a key manager) — generate one on the
  laptop if none exists:
  `ssh-keygen -t ed25519 -f $env:USERPROFILE\.ssh\id_ed25519_orbit -N '""'`
  Then paste the `.pub` contents into the panel.
- Unblock your IP if the firewall blocks it: https://www.serv00.com/unblock-ip/
  (needed only if SSH connection is refused).

## Step 2 — Verify SSH works (from laptop)

```powershell
ssh -i $env:USERPROFILE\.ssh\id_ed25519_orbit <user>@<server> "uname -a; python3 --version; free -m"
```

Expected: FreeBSD, Python 3.9+, ~512 MB total RAM.

## Step 3 — Install Hermes on the server

Hermes is installed from git (official installer targets macOS/Linux; on
FreeBSD fall back to manual git + venv if the script objects):

```sh
git clone https://github.com/NousResearch/hermes-agent.git ~/hermes-agent
cd ~/hermes-agent
# follow README: uv/venv install; the CLI entry is ./hermes or bin/hermes
hermes doctor
```

If `hermes doctor` complains about missing Node: Serv00 supports Node.js —
enable it per docs.serv00.com → Programming languages → Node.js.

## Step 4 — Move ORBIT state to the server

From the laptop (store is plain markdown; git repo is the transport):

```powershell
# on laptop: push to a bare repo on the server over ssh
cd "C:\Users\Aarav Arora\Desktop\AI_Experiments\Orbit"
git init --bare ~/orbit.git   # run this ON the server via ssh
git remote add server <user>@<server>:orbit.git
git push server main
```

On the server: `git clone ~/orbit.git ~/orbit-store` (or clone from the
laptop's repo path as convenient). The **ORBIT skill** also moves:
copy `SKILL.md` to `~/hermes-agent/skills/orbit/SKILL.md` (or the skills
dir `hermes skills path` reports) and update the store path inside it to
`/home/<user>/orbit-store/orbit/`.

## Step 5 — Configure credentials on the server

Create `~/.hermes/.env` (Serv00 home is the HERMES_HOME) with:

```
TELEGRAM_BOT_TOKEN=...        # same token as laptop
TELEGRAM_ALLOWED_USERS=9023380742
OPENROUTER_API_KEY=...        # same key as laptop
```

Config `config.yaml`: model `stepfun/step-3.7-flash:free`, provider `nous`,
same `fallback_providers` block as the laptop (both OpenRouter free models).

**Never commit these to git.**

## Step 6 — Start the gateway on the server

```sh
hermes gateway run     # foreground test first; check Telegram connects
```

Then make it a background daemon — Serv00 "system processes" run
continuously: use `nohup hermes gateway run > ~/gateway.log 2>&1 &` or a
cron `@reboot` + keep-alive line (docs.serv00.com → Cron).

## Step 7 — Cutover (one poller per bot token!)

1. On laptop: `hermes gateway stop` (stop FIRST — two pollers fight over
   Telegram updates and drop messages).
2. On server: gateway already running.
3. Test from Telegram: send `What is the ORBIT project?` → expect a reply.
4. Verify a capture lands: `Capture this: serv00 cutover test` → check
   `orbit-store/orbit/inbox/` on the server, INDEX row present.

## Step 8 — Re-enable laptop as backup (optional)

The laptop gateway can be restarted manually if the server dies — but only
one at a time. Keep the Startup-folder auto-start REMOVED while the server
is primary, or the laptop will grab the poller at next login.

Delete to disable: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Hermes_Gateway.vbs`

## Step 9 — Backups from server

- Git push server → laptop remains the existing backup path (reverse the
  push direction: laptop pulls from server before daily backup).
- Adjust `scripts/backup.ps1` to `git pull` from the server remote first.
- Serv00 also keeps 7-day server-side backups of home dirs.

## RAM watch

512 MB is the main risk. If the gateway OOMs: `hermes config set
compression.*` lower limits, disable unused plugins, or free memory by
stopping the title-generator. Watch with `top` on the server.

## Known FreeBSD risks

- Official installer may assume Linux; manual git+venv fallback is fine.
- python-telegram-bot and deps are pure/manylinux wheels — FreeBSD uses
  source builds; first `pip install` may take several minutes (allowed).
- If a hard blocker appears (e.g. a Linux-only dependency), fall back to
  the laptop-only setup (already working) and revisit hosting later.
