import {
  GET_FORM_FIELDS_MESSAGE,
  type GetFormFieldsRequest,
  type GetFormFieldsResponse,
} from "../shared/messages";
import { extractFormFields } from "./extractFormFields";

chrome.runtime.onMessage.addListener(
  (
    message: Partial<GetFormFieldsRequest> | undefined,
    _sender,
    sendResponse: (response: GetFormFieldsResponse) => void,
  ) => {
    if (message?.type === GET_FORM_FIELDS_MESSAGE) {
      sendResponse({ fields: extractFormFields(document) });
    }
  },
);
