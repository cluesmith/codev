import * as vscode from 'vscode';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';

export type SSEListener = (eventType: string, data: string) => void;

/**
 * SSE client for Tower's /api/events endpoint.
 *
 * Filters heartbeats and dispatches every other event to listeners.
 * Scoping and throttling are each consumer's responsibility: coalescing
 * here would silently drop payload-carrying events like `builder-spawned`.
 * The overview cache ignores events for other workspaces, throttles the
 * rest (one leading fetch plus one trailing per window) and fires only on
 * a changed signature; the fleet cache debounces with a maximum wait and
 * refetches only the workspace an event names (Issue #2036).
 */
export class SSEClient {
  private eventSource: EventSource | null = null;
  private listeners: SSEListener[] = [];
  private disposed = false;

  constructor(
    private baseUrl: string,
    private outputChannel: vscode.OutputChannel,
    private onDisconnect: () => void,
    private getAuthKey: () => string | null = () => null,
  ) {}

  /**
   * Connect to Tower SSE endpoint.
   */
  connect(): void {
    if (this.disposed) { return; }
    this.disconnect();

    const url = `${this.baseUrl}/api/events`;
    this.log('INFO', `SSE connecting to ${url}`);

    // Use fetch-based SSE since Node.js EventSource may not be available
    this.startSSE(url);
  }

  /**
   * Register a listener for SSE events.
   */
  onEvent(listener: SSEListener): vscode.Disposable {
    this.listeners.push(listener);
    return new vscode.Disposable(() => {
      const idx = this.listeners.indexOf(listener);
      if (idx >= 0) { this.listeners.splice(idx, 1); }
    });
  }

  disconnect(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disconnect();
    this.listeners = [];
  }

  private async startSSE(url: string): Promise<void> {
    try {
      // Request authentication (advisory GHSA-xvjp-7748-v88v): /api/events is a
      // key-required route; SSE via fetch can carry the codev-tower-key header.
      const headers: Record<string, string> = { 'Accept': 'text/event-stream' };
      const key = this.getAuthKey();
      if (key) { headers[TOWER_KEY_HEADER] = key; }
      const response = await fetch(url, { headers });

      if (!response.ok || !response.body) {
        this.log('WARN', `SSE connection failed: ${response.status}`);
        this.onDisconnect();
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const read = async (): Promise<void> => {
        if (this.disposed) { return; }

        try {
          const { done, value } = await reader.read();
          if (done) {
            this.log('INFO', 'SSE stream ended');
            this.onDisconnect();
            return;
          }

          buffer += decoder.decode(value, { stream: true });

          // Parse SSE events from buffer
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? ''; // Keep incomplete last line

          let currentEvent = '';
          let currentData = '';

          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              currentData = line.slice(5).trim();
            } else if (line === '') {
              // Empty line = event boundary
              if (currentEvent || currentData) {
                this.handleEvent(currentEvent, currentData);
                currentEvent = '';
                currentData = '';
              }
            }
          }

          // Continue reading
          await read();
        } catch (err) {
          if (!this.disposed) {
            this.log('ERROR', `SSE read error: ${(err as Error).message}`);
            this.onDisconnect();
          }
        }
      };

      await read();
    } catch (err) {
      if (!this.disposed) {
        this.log('ERROR', `SSE connection error: ${(err as Error).message}`);
        this.onDisconnect();
      }
    }
  }

  private handleEvent(eventType: string, data: string): void {
    if (eventType === 'heartbeat' || eventType === 'ping') {
      return;
    }
    this.dispatch(eventType, data);
  }

  private dispatch(eventType: string, data: string): void {
    for (const listener of this.listeners) {
      try {
        listener(eventType, data);
      } catch (err) {
        this.log('ERROR', `SSE listener error: ${(err as Error).message}`);
      }
    }
  }

  private log(level: string, message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [SSE] [${level}] ${message}`);
  }
}
