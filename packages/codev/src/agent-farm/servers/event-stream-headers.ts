/**
 * The head of every event stream Tower serves: the dashboard's (`GET /api/events`) and each
 * conversation's (Spec 2136).
 *
 * `no-transform` asks any proxy between Tower and the browser not to compress the stream, and
 * `X-Accel-Buffering: no` asks nginx, which buffers proxied responses by default, not to hold it: either
 * would keep events back until a buffer filled.
 */
export const EVENT_STREAM_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};
