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
  constraints: FieldConstraints;
}

export const GET_FORM_FIELDS_MESSAGE = "GET_FORM_FIELDS";

export interface GetFormFieldsRequest {
  type: typeof GET_FORM_FIELDS_MESSAGE;
}

export interface GetFormFieldsResponse {
  fields: FormField[];
}
