// The connection to the public relay, ported from MemoSuite sync/SyncService.ts. The room, topic and encryption are
// unchanged. It carries connection messages only: anyone may write to the relay, so it must never be able to ask for the
// library or to deliver one. Documents travel between the devices themselves (sync-device-service.js).
import {t} from './i18n.js';
export const cleanRoomId = (roomId) => {
  return roomId.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toUpperCase();
};
const RELAY_BASE = "https://ntfy.sh";
const WS_BASE = "wss://ntfy.sh";
export class SyncService {
  options;
  ws = null;
  roomId = null;
  // The ntfy topic is a one-way hash of roomId; roomId itself (the encryption key) is never sent.
  topic = null;
  isHost = false;
  seenMessageIds = /* @__PURE__ */ new Set();
  isProcessing = false;
  messageQueue = [];
  instanceId = Math.random().toString(36).substring(2, 10);
  heartbeatTimer = null;
  reconnectTimer = null;
  isDestroyed = false;
  constructor(options) {
    this.options = options;
    this.abort = new AbortController();
  }
  setStatus(status, message) {
    if (this.isDestroyed) return;
    this.options.onStatusChange(status, message);
  }
  async analyzeSyncData() {
    if (!this.options.onSyncInfo) return;
    try {
      const info = await this.options.adapter.analyzeSyncData(this.options.initialDataLogId);
      this.options.onSyncInfo(info);
    } catch (e) {
      console.error("Failed to analyze sync data", e);
    }
  }
  async connectRelay() {
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.isDestroyed) return;
    return new Promise((resolve, reject) => {
      const url = `${WS_BASE}/${this.topic}/ws?since=all`;
      const timeout = setTimeout(() => {
        if (this.ws && this.ws.readyState !== WebSocket.OPEN) {
          this.ws.close();
          reject(new Error("Relay connection timeout"));
        }
      }, 1e4);
      this.ws = new WebSocket(url);
      this.ws.onopen = () => {
        clearTimeout(timeout);
        console.log("Relay connected");
        this.heartbeatTimer = setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 15e3);
        if (this.options.onPing) this.options.onPing();
        resolve();
      };
      this.ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.event === "message") {
            if (this.seenMessageIds.has(msg.id)) return;
            this.seenMessageIds.add(msg.id);
            if (this.seenMessageIds.size > 100) {
              const first = this.seenMessageIds.values().next().value;
              if (first) this.seenMessageIds.delete(first);
            }
            this.messageQueue.push(msg);
            this.processQueue();
          }
        } catch (e) {
        }
      };
      this.ws.onerror = (e) => {
        console.error("WebSocket error:", e);
      };
      this.ws.onclose = (event) => {
        console.log("Relay connection closed", event.code);
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        if (!this.isDestroyed && this.roomId) {
          console.log("Attempting to reconnect in 3s...");
          this.reconnectTimer = setTimeout(() => this.connectRelay().catch(error => this.setStatus('error', error?.message || t('중계 서버에 다시 연결하지 못했습니다.'))), 3e3);
        }
      };
    });
  }
  async processQueue() {
    if (this.isProcessing || this.messageQueue.length === 0) return;
    this.isProcessing = true;
    const msg = this.messageQueue.shift();
    try {
      await this.handleRelayMessage(msg);
    } catch (e) {
      console.error("Message processing failed", e);
    } finally {
      this.isProcessing = false;
      this.processQueue();
    }
  }
  async sendRelayAttachment(encryptedData) {
    if (!this.roomId) return;
    const tags = [this.isHost ? "host" : "client", `inst_${this.instanceId}`];
    const response = await fetch(`${RELAY_BASE}/${this.topic}`, {
      method: "PUT",
      signal: this.abort.signal,
      body: encryptedData,
      headers: {
        "Filename": "sync.enc",
        "Tags": tags.join(",")
      }
    });
    if (!response.ok) {
      throw new Error(`Upload failed: ${response.status} ${response.statusText}`);
    }
  }
  async sendRelayMessage(payload) {
    if (!this.roomId) return;
    payload.instanceId = this.instanceId;
    const message = JSON.stringify(payload);
    const response = await fetch(`${RELAY_BASE}/${this.topic}`, {
      method: "POST",
      signal: this.abort.signal,
      body: message
    });
    if (!response.ok) {
      throw new Error(`Message failed: ${response.status} ${response.statusText}`);
    }
  }
  updateSyncInfoMeta(data, isPartial) {
    if (!this.options.onSyncInfo) return;
    let count = 0;
    let label = this.options.remoteItemsLabel || "Remote items";
    if (Array.isArray(data.documents)) {
      const documents=data.documents.filter(value=>value?.record&&!value.record.trashedAt);
      count=documents.length;label=documents[0]?.record.title||"Combined Documents";
    } else if (data.memos && Array.isArray(data.memos)) {
      count = data.memos.length;
      label = data.memos[0]?.title || "Combined Memos";
    } else if (data.logs && Array.isArray(data.logs)) {
      count = data.logs.length;
      label = data.logs[0]?.title || "Combined Logs";
    } else if (data.words && Array.isArray(data.words)) {
      count = data.words.length;
      label = data.words[0]?.title || "Combined Words";
    }
    if (!isPartial) {
      this.options.onSyncInfo({ type: "full", count: count || 0, label: "Full Sync Payload" });
    } else {
      this.options.onSyncInfo({ type: count > 1 ? "thread" : "single", count, label });
    }
  }
  destroy() {
    this.isDestroyed = true;
    this.abort.abort();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
    this.roomId = null;
    this.topic = null;
  }
}
