# SohBat compact server

One-command install on any Linux server (see README for the exact commands):

- `install.sh --domain voice.example.com` — Caddy + automatic HTTPS.
- `install.sh --ip 203.0.113.10` — panel on `http://IP:8080`.

Layout in `/opt/sohbat`: `docker-compose.yml`, `.env` (secrets, mode 600),
`livekit.yaml` (mode 600), `Caddyfile`, `data/` (SQLite), `logs/`,
`backups/`, `src/` (downloaded source). Containers: `sohbat` (API + web
panel, one image), `sohbat-livekit` (voice SFU), `sohbat-caddy` (edge/TLS,
proxies `/livekit/*` to LiveKit and everything else to the panel).

Ports: domain mode 80/tcp + 443/tcp, IP mode 8080/tcp; both 7881/tcp and
50000-50100/udp for WebRTC media. No TURN yet, so some NAT/CGNAT networks
may fail to connect media; that is a later phase.

CLI: `sohbat status|start|stop|restart|logs|update|backup|doctor|url|uninstall`.
Backups include `.env` secrets — store them privately. Update/reinstall
preserves data and secrets.
