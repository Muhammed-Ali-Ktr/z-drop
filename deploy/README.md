# Deploy z-drop on ziftstudio.site

The application URL is `https://app.z-drop.ziftstudio.site`. Run z-drop as a single Web Service on Render or as a Node.js process behind Caddy on a Linux VPS.

## Render beta

1. Connect the project repository to Render and create a Blueprint from the root `render.yaml`. The Blueprint selects the free compute plan for the beta. An idle free service may take about a minute to wake.
2. Test pairing and transfers with the service's assigned `.onrender.com` URL. Render terminates TLS and forwards WebSockets to the Node process. Keep the service on one instance because pairing state lives in memory.
3. In the Hostinger DNS zone for `ziftstudio.site`, add a `CNAME` named `app.z-drop` pointing to the exact `.onrender.com` hostname shown in the service. Verify the custom domain in Render and wait for its TLS certificate.
4. Add `TURN_SERVER_URL` and `TURN_SHARED_SECRET` in the Render service environment after provisioning an external TURN relay. Use a relay host that exposes the necessary TURN and media ports. Run the physical device checks below on the custom domain.

## Linux VPS DNS

Use a Linux VPS with Node.js 24 and a public IP address. Create records in the parent `ziftstudio.site` zone. For IPv4:

| Type | Record name   | Target                      |
| ---- | ------------- | --------------------------- |
| A    | `app.z-drop`  | Application VPS public IPv4 |
| A    | `turn.z-drop` | TURN server public IPv4     |

Create the TURN record when its server has been selected. Use the same IP in both records if both services run on the same VPS.

## Application and HTTPS

1. Copy the project to `/opt/z-drop` and run `npm ci` and `npm run build` there. Install Node.js on the system PATH. Create a dedicated unprivileged `z-drop` user and group with read access to the build and runtime dependencies.
2. Copy `z-drop.env.example` to `/etc/z-drop/z-drop.env`. Restrict access to the file to root and add TURN settings once the relay is configured.
3. Install `z-drop.service` in `/etc/systemd/system/`, run `sudo systemctl daemon-reload`, then run `sudo systemctl enable --now z-drop`.
4. Add the site block from `Caddyfile` to the server's Caddy configuration. Allow TCP ports 80 and 443 and keep the Node listener on loopback. Validate the Caddy configuration before reloading it.
5. Check `https://app.z-drop.ziftstudio.site/api/health`, then approve a pairing and transfer a file in two browsers.

## TURN and beta verification

For coturn, configure authenticated allocations, the public relay address, and a TLS certificate for `turn.z-drop.ziftstudio.site`. Allow the actual TURN listener ports and its configured UDP relay port range in the firewall. Follow the [project configuration](../README.md#host-and-configure) to add the relay URLs and shared secret. Test `ICE_TRANSPORT_POLICY=relay` on the beta with devices on different networks, then restore `ICE_TRANSPORT_POLICY=all`. See the [physical device acceptance procedure](../docs/device-testing.md).
