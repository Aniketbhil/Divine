import {
  PipecatClient,
  RTVIEvent,
  type BotLLMTextData,
  type TranscriptData,
  type UICommandData,
} from "@pipecat-ai/client-js";
import {
  VoqalizeMediaManager,
  createVoqalizeTransport,
} from "@voqalize/client-transport";
import type { FormField } from "../shared/messages";

export interface SetFieldValuePayload {
  fieldId: string;
  value: string | boolean;
}

export interface VoiceClientAdapter {
  connect: (params: unknown) => Promise<unknown>;
  disconnectBot: () => void;
  disconnect: () => Promise<void>;
  sendUIEvent: (event: string, payload?: unknown) => void;
  sendText: (content: string) => Promise<void>;
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  off: (event: string, handler: (...args: unknown[]) => void) => void;
  onCallHealthChanged?: (
    listener: (health: { mic?: { state?: string; problem?: string } }) => void,
  ) => () => void;
}

export function withRealHeaders(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const webrtc = params.webrtc_request_params;
  if (typeof webrtc !== "object" || webrtc === null) {
    return params;
  }

  const webrtcRecord = webrtc as Record<string, unknown>;
  const rawHeaders = webrtcRecord.headers;
  if (
    typeof rawHeaders !== "object" ||
    rawHeaders === null ||
    rawHeaders instanceof Headers
  ) {
    return params;
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof value === "string") {
      headers.set(key, value);
    }
  }

  return {
    ...params,
    webrtc_request_params: {
      ...webrtcRecord,
      headers,
    },
  };
}

export function getCanonicalFieldId(field: FormField): string {
  return field.id.trim() || field.name.trim();
}

export function validateSetFieldValuePayload(
  payload: unknown,
  fields: FormField[],
): SetFieldValuePayload | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !("field_id" in record) || !("value" in record)) {
    return null;
  }

  const { field_id: fieldId, value } = record;
  if (typeof fieldId !== "string" || !fieldId.trim()) {
    return null;
  }
  if (typeof value !== "string" && typeof value !== "boolean") {
    return null;
  }

  const knownIds = new Set(fields.map(getCanonicalFieldId));
  if (!knownIds.has(fieldId)) {
    return null;
  }

  return { fieldId, value };
}

export function createVoiceClient(): VoiceClientAdapter {
  const mediaManager = new VoqalizeMediaManager();
  const transport = createVoqalizeTransport({ mediaManager });
  const client = new PipecatClient({
    transport,
    enableMic: true,
  });

  return {
    connect: (params: unknown) =>
      client.connect(params as Parameters<PipecatClient["connect"]>[0]),
    disconnectBot: () => client.disconnectBot(),
    disconnect: () => client.disconnect(),
    sendUIEvent: (event: string, payload?: unknown) =>
      client.sendUIEvent(event, payload),
    sendText: (content: string) => client.sendText(content),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      client.on(event as RTVIEvent, handler as never);
    },
    off: (event: string, handler: (...args: unknown[]) => void) => {
      client.off(event as RTVIEvent, handler as never);
    },
    onCallHealthChanged: (listener) =>
      mediaManager.onCallHealthChanged(listener as never),
  };
}

export {
  RTVIEvent,
  type BotLLMTextData,
  type TranscriptData,
  type UICommandData,
};
