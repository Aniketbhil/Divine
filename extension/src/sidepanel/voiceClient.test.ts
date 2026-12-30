import { describe, expect, it } from "vitest";
import type { FormField } from "../shared/messages";
import {
  validateSetFieldValuePayload,
  withRealHeaders,
} from "./voiceClient";

const FIELDS: FormField[] = [
  {
    id: "state",
    name: "state",
    label: "State",
    type: "select",
    required: true,
    options: [{ value: "Maharashtra", label: "Maharashtra" }],
    disabled: false,
    hasValue: false,
    constraints: {},
  },
  {
    id: "",
    name: "gender",
    label: "Gender",
    type: "radio",
    required: true,
    options: [{ value: "Male", label: "Male" }],
    disabled: false,
    hasValue: false,
    constraints: {},
  },
];

describe("voiceClient helpers", () => {
  it("converts plain webrtc_request_params.headers into a Headers instance", () => {
    const out = withRealHeaders({
      webrtc_request_params: {
        endpoint: "https://node.voqalize.test/webrtc",
        headers: { Authorization: "Bearer tok-123" },
      },
      session_id: "sess_1",
    });

    const webrtc = out.webrtc_request_params as { headers: Headers };
    expect(webrtc.headers).toBeInstanceOf(Headers);
    expect(webrtc.headers.get("Authorization")).toBe("Bearer tok-123");
  });

  it("validates set_field_value payloads strictly and rejects unknown ids or extra keys", () => {
    expect(
      validateSetFieldValuePayload(
        { field_id: "state", value: "Maharashtra" },
        FIELDS,
      ),
    ).toEqual({ fieldId: "state", value: "Maharashtra" });

    expect(
      validateSetFieldValuePayload(
        { field_id: "gender", value: "Male" },
        FIELDS,
      ),
    ).toEqual({ fieldId: "gender", value: "Male" });

    expect(
      validateSetFieldValuePayload(
        { field_id: "portal-password", value: "secret" },
        FIELDS,
      ),
    ).toBeNull();

    expect(
      validateSetFieldValuePayload(
        { field_id: "state", value: "Maharashtra", extra: true },
        FIELDS,
      ),
    ).toBeNull();

    expect(
      validateSetFieldValuePayload({ field_id: "state", value: 123 }, FIELDS),
    ).toBeNull();

    expect(validateSetFieldValuePayload("not-an-object", FIELDS)).toBeNull();
  });
});
