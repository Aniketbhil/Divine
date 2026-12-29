import type {
  FieldConstraints,
  FieldOption,
  FormField,
} from "../shared/messages";

export const EXCLUDED_INPUT_TYPES = new Set([
  "hidden",
  "submit",
  "button",
  "reset",
  "image",
  "file",
  "password",
]);

const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  "current-password",
  "new-password",
  "one-time-code",
]);

const SENSITIVE_PATTERNS: RegExp[] = [
  // Password & secrets
  /\b(password|passwd|pwd|passphrase|passcode)\b/,
  /\b(secret|api)\s+key\b/,
  // OTP / MFA / verification codes
  /\b(otp|mfa|2fa|totp)\b/,
  /\bone\s+time\s+(password|passcode|code|pin)\b/,
  /\b(verification|security|auth|authentication)\s+code\b/,
  /\b(mpin|atm\s+pin|card\s+pin|upi\s+pin|login\s+pin|security\s+pin|secret\s+pin)\b/,
  // Payment cards & banking
  /\b(credit|debit|payment)\s+card\b/,
  /\bcard\s+(number|no|num|holder|exp|expiry|expiration|code|security|cvv|cvc|csc|pin)\b/,
  /\bcc\s+(num|number|exp|expiry|expiration|csc|cvv|cvc|name|type)\b/,
  /\b(cvv|cvc|csc|iban)\b/,
  /\bupi\s+id\b/,
  /\b(routing|bank\s+account|account)\s+(number|no|num)\b/,
  // Government IDs
  /\b(ssn|ein|tin|aadhaar|aadhar|uidai|passport|pan)\b/,
  /\bsocial\s+security\b/,
  /\btax\s+(id|number|no|num)\b/,
  /\bdriv(?:er|ers|ing)\s+licen[sc]e\b/,
  /\bdl\s+(number|no|num)\b/,
  /\b(national|gov|govt|government|citizen|citizenship|voter)\s+id\b/,
  /\bepic\s+(no|number|num)\b/,
  /\b(ration|green)\s+card\b/,
  /\bvisa\s+(number|no|num)\b/,
  /\b(nin|sin)\s+(number|no|num)\b/,
];

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function normalizeWhitespace(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function cleanLabelText(text: string | null | undefined): string {
  return normalizeWhitespace(text).replace(/\s*\*\s*$/, "").trim();
}

function normalizeForMatch(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[-_./:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasSensitiveAutocomplete(autocomplete: string | null): boolean {
  if (!autocomplete) return false;
  const tokens = autocomplete.toLowerCase().trim().split(/\s+/);
  return tokens.some(
    (token) =>
      SENSITIVE_AUTOCOMPLETE_TOKENS.has(token) || token.startsWith("cc-"),
  );
}

function isSensitiveText(text: string): boolean {
  const normalized = normalizeForMatch(text);
  if (!normalized) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isSensitiveField(info: {
  type: string;
  autocomplete: string | null;
  name: string;
  id: string;
  label: string;
}): boolean {
  if (info.type === "password") return true;
  if (hasSensitiveAutocomplete(info.autocomplete)) return true;
  return (
    isSensitiveText(info.name) ||
    isSensitiveText(info.id) ||
    isSensitiveText(info.label)
  );
}

function getLabelFromElement(el: Element, doc: Document): string {
  if (el.id) {
    const labels = doc.getElementsByTagName("label");
    for (const label of labels) {
      if (label.htmlFor === el.id) {
        const text = cleanLabelText(label.textContent);
        if (text) return text;
      }
    }
  }

  const wrappingLabel = el.closest("label");
  if (wrappingLabel) {
    const text = cleanLabelText(wrappingLabel.textContent);
    if (text) return text;
  }

  return "";
}

function getAriaLabelledByText(el: Element, doc: Document): string {
  const labelledBy = el.getAttribute("aria-labelledby");
  if (!labelledBy) return "";

  const parts = labelledBy
    .trim()
    .split(/\s+/)
    .map((refId) => cleanLabelText(doc.getElementById(refId)?.textContent))
    .filter(Boolean);

  return parts.join(" ");
}

export function resolveLabel(el: FormControl, doc: Document): string {
  const fromLabelTag = getLabelFromElement(el, doc);
  if (fromLabelTag) return fromLabelTag;

  const ariaLabel = cleanLabelText(el.getAttribute("aria-label"));
  if (ariaLabel) return ariaLabel;

  const ariaLabelledBy = getAriaLabelledByText(el, doc);
  if (ariaLabelledBy) return ariaLabelledBy;

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const placeholder = cleanLabelText(el.getAttribute("placeholder"));
    if (placeholder) return placeholder;
  }

  return "";
}

export function resolveRadioGroupLabel(
  radios: HTMLInputElement[],
  doc: Document,
): string {
  const first = radios[0];
  const fieldset = first.closest("fieldset");
  if (fieldset) {
    const legend = fieldset.querySelector(":scope > legend");
    const legendText = cleanLabelText(legend?.textContent);
    if (legendText) return legendText;

    const fieldsetAria = cleanLabelText(fieldset.getAttribute("aria-label"));
    if (fieldsetAria) return fieldsetAria;

    const fieldsetLabelledBy = getAriaLabelledByText(fieldset, doc);
    if (fieldsetLabelledBy) return fieldsetLabelledBy;
  }

  const radioGroup = first.closest('[role="radiogroup"]');
  if (radioGroup) {
    const groupAria = cleanLabelText(radioGroup.getAttribute("aria-label"));
    if (groupAria) return groupAria;

    const groupLabelledBy = getAriaLabelledByText(radioGroup, doc);
    if (groupLabelledBy) return groupLabelledBy;
  }

  return "";
}

function extractConstraints(el: FormControl): FieldConstraints {
  const constraints: FieldConstraints = {};

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const pattern = el.getAttribute("pattern");
    if (pattern) constraints.pattern = pattern;

    const maxlengthRaw = el.getAttribute("maxlength");
    if (maxlengthRaw !== null && maxlengthRaw.trim() !== "") {
      const parsed = Number.parseInt(maxlengthRaw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        constraints.maxlength = parsed;
      }
    }
  }

  if (el instanceof HTMLInputElement) {
    const min = el.getAttribute("min");
    if (min !== null && min !== "") constraints.min = min;

    const max = el.getAttribute("max");
    if (max !== null && max !== "") constraints.max = max;
  }

  return constraints;
}

function extractSelectOptions(select: HTMLSelectElement): FieldOption[] {
  const options: FieldOption[] = [];
  for (const option of select.querySelectorAll("option")) {
    const rawValue = option.getAttribute("value");
    const text = normalizeWhitespace(option.textContent);
    const value = rawValue !== null ? rawValue : text;
    if (value === "") continue;
    options.push({
      value,
      label: text || value,
    });
  }
  return options;
}

export function getInputType(el: HTMLInputElement): string {
  return (el.getAttribute("type") ?? "text").toLowerCase().trim() || "text";
}

function controlHasValidValue(el: FormControl): boolean {
  if (el instanceof HTMLInputElement && getInputType(el) === "checkbox") {
    return el.checked && el.checkValidity();
  }
  if (el instanceof HTMLSelectElement) {
    return el.value !== "" && el.checkValidity();
  }
  return el.value.trim() !== "" && el.checkValidity();
}

function radioGroupHasValidValue(radios: HTMLInputElement[]): boolean {
  return (
    radios.some((radio) => radio.checked) &&
    radios.every((radio) => radio.checkValidity())
  );
}

function extractFormControls(form: HTMLFormElement, doc: Document): FormField[] {
  const fields: FormField[] = [];
  const handledRadioGroups = new Set<string>();
  const controls = form.querySelectorAll<FormControl>("input, select, textarea");

  for (const el of controls) {
    if (el instanceof HTMLInputElement) {
      const inputType = getInputType(el);
      if (EXCLUDED_INPUT_TYPES.has(inputType)) continue;

      if (inputType === "radio" && el.name) {
        if (handledRadioGroups.has(el.name)) continue;
        handledRadioGroups.add(el.name);

        const groupRadios = Array.from(
          form.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
        ).filter((radio) => radio.name === el.name);

        const groupLabel = resolveRadioGroupLabel(groupRadios, doc);
        const fieldset = el.closest("fieldset");

        const isGroupSensitive =
          isSensitiveField({
            type: "radio",
            autocomplete: el.getAttribute("autocomplete"),
            name: el.name,
            id: fieldset?.id ?? "",
            label: groupLabel,
          }) ||
          groupRadios.some((radio) =>
            isSensitiveField({
              type: "radio",
              autocomplete: radio.getAttribute("autocomplete"),
              name: radio.name,
              id: radio.id,
              label: resolveLabel(radio, doc),
            }),
          );

        if (isGroupSensitive) continue;

        const options: FieldOption[] = groupRadios.map((radio) => {
          const optionLabel = resolveLabel(radio, doc);
          const rawValue = radio.getAttribute("value");
          const value = rawValue !== null ? rawValue : optionLabel;
          return {
            value,
            label: optionLabel || value,
          };
        });

        fields.push({
          id: fieldset?.id ?? "",
          name: el.name,
          label: groupLabel,
          type: "radio",
          required: groupRadios.some((radio) => radio.required),
          options,
          disabled: groupRadios.every((radio) => radio.disabled),
          hasValue: radioGroupHasValidValue(groupRadios),
          constraints: {},
        });
        continue;
      }

      const label = resolveLabel(el, doc);
      if (
        isSensitiveField({
          type: inputType,
          autocomplete: el.getAttribute("autocomplete"),
          name: el.name,
          id: el.id,
          label,
        })
      ) {
        continue;
      }

      fields.push({
        id: el.id,
        name: el.name,
        label,
        type: inputType,
        required: el.required,
        options: [],
        disabled: el.disabled,
        hasValue: controlHasValidValue(el),
        constraints: extractConstraints(el),
      });
      continue;
    }

    const type = el instanceof HTMLSelectElement ? "select" : "textarea";
    const label = resolveLabel(el, doc);
    if (
      isSensitiveField({
        type,
        autocomplete: el.getAttribute("autocomplete"),
        name: el.name,
        id: el.id,
        label,
      })
    ) {
      continue;
    }

    fields.push({
      id: el.id,
      name: el.name,
      label,
      type,
      required: el.required,
      options: el instanceof HTMLSelectElement ? extractSelectOptions(el) : [],
      disabled: el.disabled,
      hasValue: controlHasValidValue(el),
      constraints: extractConstraints(el),
    });
  }

  return fields;
}

export function extractFormFields(root: Document | Element = document): FormField[] {
  const doc = root instanceof Document ? root : root.ownerDocument;
  if (!doc) return [];

  const forms =
    root instanceof HTMLFormElement
      ? [root]
      : Array.from(root.querySelectorAll("form"));

  if (forms.length === 0) return [];

  return forms.flatMap((form) => extractFormControls(form, doc));
}
