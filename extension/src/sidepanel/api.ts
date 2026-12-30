import type { FormField } from "../shared/messages";
import { getAccessKey } from "../shared/accessKey";

export const BACKEND_URL = (
  import.meta.env.VITE_BACKEND_URL ?? "http://localhost:8000"
).replace(/\/+$/, "");

const UNAUTHORIZED_MESSAGE =
  "Access key is missing or invalid. Please check your key in Divine Options.";

export interface CollectedAnswer {
  field_id: string;
  value: string | boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ExtractedAnswer {
  field_id: string;
  value: string | boolean;
  confidence: number;
}

export interface InterviewTurnRequest {
  fields: FormField[];
  answers: CollectedAnswer[];
  history: ChatMessage[];
  user_message: string;
}

export interface InterviewTurnResponse {
  answers: ExtractedAnswer[];
  assistant_message: string;
  missing_required: string[];
  done: boolean;
}

export class InterviewApiError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "InterviewApiError";
    this.status = status;
  }
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const key = await getAccessKey();
  if (!key) {
    throw new InterviewApiError(UNAUTHORIZED_MESSAGE, 401);
  }
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
  };
}

export async function postInterviewTurn(
  request: InterviewTurnRequest,
): Promise<InterviewTurnResponse> {
  const headers = await buildAuthHeaders();
  let response: Response;
  try {
    response = await fetch(`${BACKEND_URL}/interview/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...request,
        history: request.history.slice(-20),
      }),
    });
  } catch {
    throw new InterviewApiError(
      "Cannot reach the backend. Make sure it is running and click Retry.",
    );
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new InterviewApiError(UNAUTHORIZED_MESSAGE, 401);
    }

    let detail: string | undefined;
    try {
      const errorBody = (await response.json()) as { detail?: unknown };
      if (typeof errorBody?.detail === "string") {
        detail = errorBody.detail;
      }
    } catch {
      detail = undefined;
    }

    if (response.status === 429) {
      throw new InterviewApiError(
        detail ?? "Rate limit reached (429). Please wait a moment and retry.",
        429,
      );
    }
    if (response.status === 504) {
      throw new InterviewApiError(
        detail ?? "The request timed out. Please retry.",
        504,
      );
    }
    throw new InterviewApiError(
      detail ?? `Backend returned an error (HTTP ${response.status}).`,
      response.status,
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new InterviewApiError(
      "Received an invalid response from the backend.",
    );
  }

  if (
    typeof data !== "object" ||
    data === null ||
    typeof (data as InterviewTurnResponse).assistant_message !== "string" ||
    !Array.isArray((data as InterviewTurnResponse).answers) ||
    !Array.isArray((data as InterviewTurnResponse).missing_required) ||
    typeof (data as InterviewTurnResponse).done !== "boolean"
  ) {
    throw new InterviewApiError(
      "Received an invalid response from the backend.",
    );
  }

  return data as InterviewTurnResponse;
}

export async function postVoiceSession(
  fields: FormField[],
): Promise<Record<string, unknown>> {
  const headers = await buildAuthHeaders();
  let response: Response;
  try {
    response = await fetch(`${BACKEND_URL}/voice/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ fields }),
    });
  } catch {
    throw new InterviewApiError(
      "Cannot reach the backend to start a voice call. Make sure it is running.",
    );
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new InterviewApiError(UNAUTHORIZED_MESSAGE, 401);
    }

    let detail: string | undefined;
    try {
      const errorBody = (await response.json()) as { detail?: unknown };
      if (typeof errorBody?.detail === "string") {
        detail = errorBody.detail;
      }
    } catch {
      detail = undefined;
    }

    if (response.status === 504) {
      throw new InterviewApiError(
        detail ?? "Voice session request timed out. Please try again.",
        504,
      );
    }
    throw new InterviewApiError(
      detail ?? `Could not start voice call (HTTP ${response.status}).`,
      response.status,
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new InterviewApiError(
      "Received invalid voice session params from the backend.",
    );
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new InterviewApiError(
      "Received invalid voice session params from the backend.",
    );
  }

  return data as Record<string, unknown>;
}
