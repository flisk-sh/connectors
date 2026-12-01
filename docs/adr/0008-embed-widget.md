# 0008. Embed widget: no cookies in the frame, token by postMessage, top-level connect

## Context

Some apps want to show a connector's connect or approve step inside their own page. `GET /embed` (wave 2) would be that widget. A third-party frame has three traps. Cookies set inside a cross-site iframe are blocked or partitioned in modern browsers, so a flow that depends on a session cookie breaks or, worse, works only in some browsers. A frame that any site can load can be used to phish a connect or approve click (clickjacking). And a token passed into the frame by URL leaks into logs and history.

The connect and approve flows also rely on state cookies (`__Host-cx_<name>`) and on the provider's redirect, which a frame cannot complete reliably.

## Decision

- The widget sets no cookies. It holds no session.
- The host app passes the app token to the widget with `postMessage`, never in the frame's URL. The widget checks `event.origin` against the Flisk allow-list before it accepts a token, and it posts back only to that origin.
- `Content-Security-Policy: frame-ancestors` allows only Flisk origins (the chat, build, code and account origins listed in config). Any other parent is refused.
- Connect and approve are never done inside the frame. The widget opens them as a top-level navigation (`POST /connect/<name>/start` with a form, and `POST /api/pending/<id>/approve` from the page itself), so the state cookie and the provider's redirect work the normal way.
- The widget shows the pending action's connector, action and args before the approve button is enabled.

## Consequences

- The widget works in every browser that allows a cross-site frame to run without cookies.
- Approve happens in a window the user can see at the top level, which is harder to fake than a button in a frame.
- The origin allow-list is a config value that must be kept with the app list. A missing origin fails closed.
- A widget that needs a session cannot exist. That is intended.

Status: Accepted
