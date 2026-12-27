# ORBIT Cloud Deployment — Oracle Cloud Always Free VM

ORBIT runs on an always-free Oracle Cloud ARM VM so it is independent of the
laptop. Oracle was chosen because it is genuinely free forever (no sleep, no
credit burn), which matters because scheduled briefings must deliver on time.

## Why this option

| Option | Verdict |
|---|---|
| Oracle Always Free VM (ARM, up to 4 OCPU/24 GB) | ✅ chosen — free forever, always on |
| Fly.io | ❌ no real free tier; bills after trial credit |
| Render / Railway | ❌ free tiers sleep or run out of credit → missed briefings |
| Koyeb free tier | ❌ limited monthly hours, suspension risk |

Trade-off: polling mode (fine on an always-on host) instead of webhook; Oracle
signup requires identity verification (the only manual step).

## Step 0 — Oracle account (manual, user)

1. Sign up at cloud.oracle.com (free tier, Always Free eligible).
2. Create a **VM.Standard.A1.Flex** ARM instance (Oracle Linux or Ubuntu),
   1–4 OCPU, 1–8 GB RAM (boot volume ≤ 200 GB to stay free).
3. Add an SSH key; open outbound access (default) — inbound only port 22 from
   your IP.

## Step 1 — Provision the host

```bash
# on the VM (Oracle Linux 9 / Ubuntu 24.04)
sudo dnf install -y git        # or: sudo apt install -y git curl
```

## Step 2 — Install Hermes on the VM

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
source ~/.bashrc
hermes --version
hermes doctor
```

## Step 3 — Move ORBIT state

From the laptop (paths adapted to your shell):

```bash
# structured store + docs (this repo)
scp -r Orbit/*  opc@<vm-ip>:~/orbit-workspace/

# skill
scp -r ~/.hermes/skills/orbit  opc@<vm-ip>:~/.hermes/skills/

# credentials (NEVER commit these; or re-enter them on the VM instead)
scp ~/.hermes/.env  opc@<vm-ip>:~/.hermes/.env
```

Prefer re-entering credentials on the VM over copying `.env` when possible.

## Step 4 — Configure and start

```bash
hermes gateway setup      # select Telegram; token + allowlist already in .env
hermes gateway install    # systemd user service (boot + crash restart)
hermes gateway start
hermes gateway status
```

Headless hosts need lingering so the service survives logout:

```bash
sudo loginctl enable-linger $USER
```

## Step 5 — Verify

1. `hermes gateway status` → running, Telegram connected.
2. From your phone: message the bot → get a reply.
3. `curl ifconfig.me` on the VM → confirm egress IP; the laptop gateway must
   be stopped before the VM gateway starts (one poller per bot token).

## Step 6 — Retire the laptop gateway

```powershell
# on Windows
hermes gateway stop
hermes gateway uninstall   # removes the scheduled task
```

## Backups

- `orbit/` is plain markdown — nightly `git push` or `rsync` to object storage:
  ```bash
  crontab -e
  0 3 * * * cd ~/orbit-workspace && git add -A && git commit -m backup || true && git push
  ```
- Hermes takes its own config snapshots on `hermes update`
  (`updates.pre_update_backup: quick`).

## Cost & security notes

- Always Free as long as usage stays within the free-tier shape; keep the VM
  at ≤ 4 OCPU / 24 GB RAM and ≤ 200 GB boot volume.
- `.env` holds the bot token — file mode 600, never in git.
- Telegram allowlist is single-user; gateway denies everyone else by default.
- Keep the dangerous-command approval flow on (default).
