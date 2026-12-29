import {
  FILL_FORM_FIELDS_MESSAGE,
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

chrome.runtime.onMessage.addListener(
  (
    message: IncomingMessage,
    _sender,
    sendResponse: (response: GetFormFieldsResponse | FillFormFieldsResponse) => void,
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
