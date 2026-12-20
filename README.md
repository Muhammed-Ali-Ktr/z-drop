# z-drop

z-drop sends files between phones, tablets, and computers from the browser. Create a short-lived invitation, approve the other device, choose files, and start a transfer. No account is required.

## Run locally

Use Node.js 24 or later and npm.

```sh
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite serves the Vue application and proxies Socket.IO and health requests to the Node server on port 3001. To customize the instance, copy `.env.example` to `.env`. For a production build:

```sh
npm run lint
npm test
npm run build
npm start
```

Without production settings, the built application is available at [localhost:3001](http://localhost:3001). Start commands run from the project root.

## How it works

1. A device creates an invitation with a random 192-bit URL token, a six-digit alternative code, and a five-minute default lifetime. The token is kept in the URL fragment and removed from the address bar on entry.
2. The host sees and approves or declines the joining device. Approved invitations are consumed. Socket.IO routes SDP and ICE messages only between the approved pair.
3. WebRTC opens one ordered, reliable DataChannel. ICE prefers direct routes where possible. Configured TURN relays can forward encrypted traffic when a direct route is unavailable.
4. The receiver approves each file. The sender reads 32 KiB slices, with a 1 MiB application window tied to bytes the receiver has written and a separate 1 MiB DataChannel buffer threshold. Files travel sequentially. Transfer speed uses acknowledged bytes on the sender and written bytes on the receiver.
5. Both peers calculate SHA-256 incrementally. The receiver checks the byte count and digest before committing the file. The sender reports completion after receiving confirmation.

`client/` contains the Vue 3, Router, Pinia, TypeScript, Tailwind and Lucide application. `server/` contains the Express and Socket.IO signaling service. `shared/` defines the signaling contract. Signaling has no file endpoint and does not store file payloads.

## Receiving large files

- **Choose location and receive** streams into the destination selected in browsers that offer the [save picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker). For a large file, prefer this option when available.
- **Receive** buffers up to 32 MiB total across retained downloads. Files beyond that budget stream to temporary, origin-private browser storage using [File System writable streams](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable). Select **Download** when verification completes. The browser needs free space and enough origin quota. Exporting can require additional disk space.
- Completed staged files are available while the page stays open. Clear finished transfers to release them when the browser has finished downloading. Cleanup is attempted on page exit. After an interrupted browser session, files more than 48 hours old are removed on a later visit.
- Keep both tabs in the foreground and screens awake. Some mobile browsers can suspend transfers when locked or backgrounded. For large files, use a regular browser window. Private modes can back browser-managed files with RAM, as in [Chromium's file system backend](https://chromium.googlesource.com/chromium/src/+/HEAD/storage/browser/file_system). A receive path that cannot write a large file reports an error.
- The sender can pause on an open connection. A dropped connection, reload, or cancellation requires pairing again if disconnected and restarting the affected file. Completed files are removed from the sending queue.

## Host and configure

The [ziftstudio.site deployment files](deploy/README.md) provide a Render Blueprint and a Caddy and systemd configuration for the chosen application subdomain.

Serve the frontend and signaling from the same HTTPS origin using a trusted reverse proxy. Allow the WebSocket upgrade at `/socket.io/`, pass the original `Host`, and overwrite the forwarded scheme and client IP headers. The production server expects exactly one trusted proxy. It binds to loopback on a VPS and to `0.0.0.0` in Render's managed network. Use a public origin with a certificate trusted by mobile devices. HTTP on a LAN IP is normally not a secure context. Socket.IO is configured for WebSocket transport.

| Environment variable   | Purpose                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`             | Set to `production` for HTTPS enforcement and HSTS.                                                                                                                                                                                   |
| `PORT`                 | HTTP listener behind the reverse proxy, default `3001`.                                                                                                                                                                               |
| `CLIENT_ORIGIN`        | Comma-separated, exact client origins. Use HTTPS URLs in production.                                                                                                                                                                  |
| `TRUST_PROXY`          | Set to `1` behind the trusted TLS reverse proxy.                                                                                                                                                                                      |
| `PUBLIC_ORIGIN`        | Public application origin used by the sitemap. Defaults to the first production origin.                                                                                                                                               |
| `SESSION_TTL`          | Invitation lifetime in seconds, default `300`.                                                                                                                                                                                        |
| `STUN_SERVERS`         | Comma-separated STUN URLs. Set to an empty value to disable.                                                                                                                                                                          |
| `TURN_SERVER_URL`      | Comma-separated TURN URLs. Offer UDP plus TURN over TLS/TCP for restrictive networks.                                                                                                                                                 |
| `TURN_SHARED_SECRET`   | Secret shared only with coturn using its [time-limited credential scheme](https://github.com/coturn/coturn/blob/master/README.turnserver).                                                                                            |
| `TURN_TTL`             | TURN credential lifetime in seconds, default `43200`. Set high enough for long transfers.                                                                                                                                             |
| `ICE_TRANSPORT_POLICY` | `all` by default. Set to `relay` to verify TURN on a configured instance.                                                                                                                                                             |
| `VITE_SOCKET_URL`      | Optional alternate signaling URL at build time. The combined deployment uses the same origin. For a split deployment, allow the frontend origin on the signaling instance and the signaling WebSocket URL in the frontend host’s CSP. |
| `VITE_CONTACT_EMAIL`   | Optional address for the contact page, set before building.                                                                                                                                                                           |

Before public deployment, configure a coturn instance or equivalent service that accepts the credential scheme, open its allocation ports, enforce relay-side bandwidth and session quotas, and test with ICE forced to relay. This repository does not include a running TURN service. Pairing state and application rate limits are process-local. Run a single signaling process per public instance unless shared session state and cross-instance delivery are implemented.

## Security and privacy

WebRTC [encrypts DataChannel payloads using DTLS](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels). TURN forwards ciphertext and can observe relay traffic metadata. Each peer trusts the HTTPS signaling service to introduce the approved connection. A device name is self-reported. Use invitations with people you expect, and treat received files as you would other downloaded files.

Signaling checks exact WebSocket origins, limits message and session sizes, applies IP-based pairing attempt limits, and validates message schemas and session membership. Behind a proxy, configure the real client address carefully. Use edge connection and request controls for public deployments. Pairing invites and signaling messages remain in memory. Theme, language, and a custom device name are stored locally. Transfer rows live in the current page and can be cleared. The project has no tracking code.

## Tests

- GitHub Actions runs lint, unit tests and the production build on pushes and pull requests using Node.js 24.
- `npm test` exercises session permissions, rejection, expiry, origin enforcement, limits and TURN credential generation.
- `npm run build && npm run test:browser` runs the actual built app against Chrome and Edge installed on the host. Set `Z_DROP_CHROME_CHANNEL` or `Z_DROP_SECOND_CHANNEL` to alternate installed Chromium channels. The browser test verifies file sizes and hashes independently after downloading.
- Run `npm run test:browser -- --large` for the 5 GiB browser case. The local browser profile, test directory, and downloads need enough space for multiple copies.
- See the [physical device test procedure](docs/device-testing.md) for Android, iPhone, desktop and cross-network checks.

## License

z-drop is released under the [MIT License](LICENSE).
