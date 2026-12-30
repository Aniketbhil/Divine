import {
  FILL_FORM_FIELDS_MESSAGE,
  FORM_FIELDS_CHANGED_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFormFieldsRequest,
  type FillFormFieldsResponse,
  type GetFormFieldsRequest,
  type GetFormFieldsResponse,
} from "../shared/messages";
import { extractFormFields } from "./extractFormFields";
import { fillFormFields } from "./fillFormFields";

type IncomingMessage =
  | Partial<GetFormFieldsRequest>
  | Partial<FillFormFieldsRequest>
  | undefined;

let notifyTimer: number | null = null;

function notifyFieldsChanged(): void {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  try {
    void chrome.runtime
      .sendMessage({
        type: FORM_FIELDS_CHANGED_MESSAGE,
        fields: extractFormFields(document),
      })
      .catch(() => {
        // Side panel may not be open; ignore.
      });
  } catch {
    // Extension context invalidated; ignore.
  }
}

function handleUserEdit(event: Event): void {
  if (!event.isTrusted) return;
  const target = event.target;
  if (
    !(target instanceof HTMLInputElement) &&
    !(target instanceof HTMLSelectElement) &&
    !(target instanceof HTMLTextAreaElement)
  ) {
    return;
  }

  if (notifyTimer !== null) {
    window.clearTimeout(notifyTimer);
  }
  if (event.type === "change") {
    notifyTimer = null;
    notifyFieldsChanged();
    return;
  }
  notifyTimer = window.setTimeout(() => {
    notifyTimer = null;
    notifyFieldsChanged();
  }, 200);
}

document.addEventListener("input", handleUserEdit, true);
document.addEventListener("change", handleUserEdit, true);

chrome.runtime.onMessage.addListener(
  (
    message: IncomingMessage,
    _sender,
    sendResponse: (
      response: GetFormFieldsResponse | FillFormFieldsResponse,
    ) => void,
  ) => {
    if (message?.type === GET_FORM_FIELDS_MESSAGE) {
      sendResponse({ fields: extractFormFields(document) });
      return false;
    }

    if (
      message?.type === FILL_FORM_FIELDS_MESSAGE &&
      "entries" in message &&
      Array.isArray(message.entries)
    ) {
      void fillFormFields(message.entries, document).then((results) => {
        sendResponse({ results });
      });
      return true;
    }

    return false;
  },
);
