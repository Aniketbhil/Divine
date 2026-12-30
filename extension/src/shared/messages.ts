export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldConstraints {
  pattern?: string;
  maxlength?: number;
  min?: string;
  max?: string;
}

export interface FormField {
  id: string;
  name: string;
  label: string;
  type: string;
  required: boolean;
  options: FieldOption[];
  disabled: boolean;
  hasValue: boolean;
  constraints: FieldConstraints;
}

export const GET_FORM_FIELDS_MESSAGE = "GET_FORM_FIELDS";
export const FILL_FORM_FIELDS_MESSAGE = "FILL_FORM_FIELDS";
export const FORM_FIELDS_CHANGED_MESSAGE = "FORM_FIELDS_CHANGED";

export interface FormFieldsChangedMessage {
  type: typeof FORM_FIELDS_CHANGED_MESSAGE;
  fields: FormField[];
}

export interface GetFormFieldsRequest {
  type: typeof GET_FORM_FIELDS_MESSAGE;
}

export interface GetFormFieldsResponse {
  fields: FormField[];
}

export interface FillFieldInput {
  fieldId: string;
  value: string | boolean;
}

export type FillStatus = "filled" | "skipped" | "failed";

export interface FillFieldResult {
  fieldId: string;
  status: FillStatus;
  reason?: string;
}

export interface FillFormFieldsRequest {
  type: typeof FILL_FORM_FIELDS_MESSAGE;
  entries: FillFieldInput[];
}

export interface FillFormFieldsResponse {
  results: FillFieldResult[];
}
