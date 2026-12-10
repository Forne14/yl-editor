# Security policy

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/Forne14/yl-editor/security/advisories/new), not in a public issue or
pull request.

Include the affected tag or commit, what an attacker can do, and the steps to reproduce it. You should hear back
within a week. Fixes ship as a new tag; the advisory names the first tag that contains the fix.

Only the latest tag is supported.

## What the package does, and what the host must do

The handlers check access on every route, validate every body and query, cap JSON bodies (1 MiB by default) and media
uploads, refuse cross-site requests (a custom header plus an `Origin` check), and rebuild rich text from an allow-list.
The chrome needs no `unsafe-inline` script or style in your CSP.

The host still owns the rest. [`docs/http.md` → Host responsibilities](docs/http.md#host-responsibilities) lists it:

- Session cookies are `SameSite=Lax` or `Strict`, `Secure` and `HttpOnly`.
- No CORS headers on the handlers' base path; `request.url` carries the public origin behind a proxy.
- Bodies are capped at your server too.
- `publish-due` is gated by a secret compared in constant time.
- Rich text is sanitised again when you render it with `set:html`, and every plain field is escaped.
- Uploaded media is typed from its bytes, never served as SVG or HTML from your origin, and sent with `nosniff`
  (see [`docs/store.md`](docs/store.md)).

Known limits, by design: single-document routes answer `404` for an unknown key before they check access, so a caller
can tell that a key exists; media ids are not secrets.
