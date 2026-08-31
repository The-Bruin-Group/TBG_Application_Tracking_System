"""ASGI middleware enforcing a maximum request body size.

Pydantic caps individual fields, but the body must be bounded BEFORE it is buffered
and parsed — otherwise a multi-hundred-MB body is read into memory first. This
rejects oversized requests with 413 based on Content-Length, and also counts bytes
as they stream (chunked/omitted Content-Length) and aborts if the cap is exceeded.

A reverse proxy (Cloudflare, or `uvicorn --limit-max-requests`/nginx
client_max_body_size) should enforce the same cap at the edge; this is the
in-process backstop.
"""

from __future__ import annotations

# 1 MB is comfortably larger than any application JSON (essays are metadata + text;
# the actual files go to Storage, not through this endpoint).
DEFAULT_MAX_BODY_BYTES = 1_000_000


class MaxBodySizeMiddleware:
    def __init__(self, app, max_body_bytes: int = DEFAULT_MAX_BODY_BYTES):
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # Fast path: reject on a declared Content-Length that already exceeds the cap.
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    if int(value) > self.max_body_bytes:
                        await self._too_large(send)
                        return
                except ValueError:
                    await self._bad_request(send)
                    return

        received = 0

        async def guarded_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_body_bytes:
                    # Signal end-of-stream; the app sees a truncated body and fails
                    # to parse, but we have already prevented unbounded buffering.
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        await self.app(scope, guarded_receive, send)

    async def _send_json(self, send, status: int, detail: str) -> None:
        body = b'{"detail":"%s"}' % detail.encode()
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})

    async def _too_large(self, send) -> None:
        await self._send_json(send, 413, "Request body too large")

    async def _bad_request(self, send) -> None:
        await self._send_json(send, 400, "Invalid Content-Length")
