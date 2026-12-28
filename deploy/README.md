# Production deploy (DigitalOcean)

## Live URLs

| URL | App |
|-----|-----|
| https://www.can-rides.ca | Passenger web |
| https://admin.can-rides.ca | Admin |
| https://www.can-rides.ca/api/health | API (proxied; same for admin host) |
| http://api.can-rides.ca/api/health | API direct (HTTP until LE cert for `api`) |
| https://can-rides.ca | Redirects to https://www.can-rides.ca |

Email: production uses a **cPanel HTTPS mail relay** (`EMAIL_RELAY_URL` + `EMAIL_RELAY_KEY`) because DigitalOcean blocks outbound SMTP. See `deploy/cpanel/README-mail-relay.md`. Optional fallback: Resend (`RESEND_API_KEY`). Direct SMTP only for local/dev.

SSL: Let's Encrypt covers `www.can-rides.ca` + `can-rides.ca` (same cert) and `admin.can-rides.ca`. Apex HTTPS redirects to `https://www.can-rides.ca`. `api` still HTTP-only until its own cert is issued.

Finish API cert later:

```bash
certbot certonly --nginx -d api.can-rides.ca
```

## Maps (Google)

On the droplet backend `/opt/cango/backend/.env`:

```
MAPS_PROVIDER=google
GOOGLE_MAPS_API_KEY=<cango-maps-server>
```

Passenger + admin production env (rebuild Next after change):

```
# apps/web-passenger/.env.production.local
# apps/admin/.env.production.local
NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=<cango-maps-browser>
```

Server key: IP-restrict to droplet `165.227.45.3`. Browser key: HTTP referrers for `www` / `admin` / local ports. Enable Places API (New) on the server key for `/api/maps/places`.

## Auto deploy

Push to `main` → `.github/workflows/deploy.yml` SSHs to the droplet and runs `deploy/scripts/deploy.sh`.

The script builds everything in `/opt/cango/.deploy/build` and only then swaps it in, so a failed build leaves the live site as it was. If the new version does not answer on ports 4000, 3001 and 3002, the previous one is put back. Database changes are not undone, so keep them compatible with the previous version. Needs about 3 GB of free disk space.

GitHub secrets: `DROPLET_HOST`, `DROPLET_USER`, `DROPLET_SSH_KEY`.

## One-time bootstrap

See `deploy/scripts/bootstrap.sh`. Env files live on the server only:

- `/opt/cango/backend/.env`
- `/opt/cango/deploy/.env.infra`
- `/opt/cango/apps/*/.env.production.local`
- `/etc/cango/firebase-adminsdk.json`
