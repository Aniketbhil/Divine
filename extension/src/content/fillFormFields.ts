import type { FillFieldInput, FillFieldResult } from "../shared/messages";
import {
  EXCLUDED_INPUT_TYPES,
  getInputType,
  isSensitiveField,
  resolveLabel,
  resolveRadioGroupLabel,
} from "./extractFormFields";

const SUPPORTED_TEXT_INPUT_TYPES = new Set([
  "text",
  "email",
  "tel",
  "number",
  "date",
]);

const DEFAULT_WAIT_TIMEOUT_MS = 1500;
const HIGHLIGHT_OUTLINE = "2px solid #1d4ed8";
const HIGHLIGHT_BG = "#eff6ff";

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

type TargetMatch =
  | { kind: "radio-group"; form: HTMLFormElement; radios: HTMLInputElement[] }
  | { kind: "control"; form: HTMLFormElement; element: FormControl };

export interface FillOptions {
  timeoutMs?: number;
}

function normalizeMatch(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
}

function setNativeChecked(el: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "checked",
  )?.set;
  if (setter) {
    setter.call(el, checked);
  } else {
    el.checked = checked;
  }
}

function dispatchValueEvents(el: Element): void {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function highlightElement(el: HTMLElement): void {
  el.dataset.divineFilled = "true";
  el.style.outline = HIGHLIGHT_OUTLINE;
  el.style.outlineOffset = "2px";
  el.style.backgroundColor = HIGHLIGHT_BG;
}

function highlightRadioGroup(radios: HTMLInputElement[], target: HTMLInputElement): void {
  const fieldset = radios[0]?.closest("fieldset");
  if (fieldset instanceof HTMLElement) {
    highlightElement(fieldset);
    return;
  }
  const wrappingLabel = target.closest("label");
  highlightElement(wrappingLabel instanceof HTMLElement ? wrappingLabel : target);
}

function findTarget(root: Document | Element, fieldId: string): TargetMatch | null {
  const forms =
    root instanceof HTMLFormElement
      ? [root]
      : Array.from(root.querySelectorAll("form"));

  // First pass: exact element id match (or fieldset id match for radio group)
  for (const form of forms) {
    const controls = Array.from(
      form.querySelectorAll<FormControl>("input, select, textarea"),
    );

    const byId = controls.find((el) => el.id === fieldId);
    if (byId) {
      if (byId instanceof HTMLInputElement && getInputType(byId) === "radio" && byId.name) {
        const group = controls.filter(
          (el): el is HTMLInputElement =>
            el instanceof HTMLInputElement &&
            getInputType(el) === "radio" &&
            el.name === byId.name,
        );
        return { kind: "radio-group", form, radios: group };
      }
      return { kind: "control", form, element: byId };
    }

    const fieldsets = Array.from(form.querySelectorAll<HTMLFieldSetElement>("fieldset"));
    const matchingFieldset = fieldsets.find((fs) => fs.id === fieldId);
    if (matchingFieldset) {
      const radios = Array.from(
        matchingFieldset.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
      );
      if (radios.length > 0) {
        return { kind: "radio-group", form, radios };
      }
    }
  }

  // Second pass: match by name (covers radio groups whose id is empty)
  for (const form of forms) {
    const controls = Array.from(
      form.querySelectorAll<FormControl>("input, select, textarea"),
    );
    const byName = controls.filter((el) => el.name === fieldId);
    if (byName.length === 0) continue;

    if (byName[0] instanceof HTMLInputElement && getInputType(byName[0]) === "radio") {
      const radios = byName.filter(
        (el): el is HTMLInputElement =>
          el instanceof HTMLInputElement && getInputType(el) === "radio",
      );
      return { kind: "radio-group", form, radios };
    }

    return { kind: "control", form, element: byName[0] };
  }

  return null;
}

function getNonEmptySelectOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.querySelectorAll("option")).filter((opt) => {
    const rawValue = opt.getAttribute("value");
    const text = (opt.textContent ?? "").trim();
    const val = rawValue !== null ? rawValue : text;
    return val !== "";
  });
}

function isTargetReady(target: TargetMatch): boolean {
  if (target.kind === "radio-group") {
    return target.radios.some((radio) => !radio.disabled);
  }
  const el = target.element;
  if (el.disabled) return false;
  if (el instanceof HTMLSelectElement) {
    return getNonEmptySelectOptions(el).length > 0;
  }
  return true;
}

function waitForTargetReady(target: TargetMatch, timeoutMs: number): Promise<boolean> {
  if (isTargetReady(target)) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      window.clearTimeout(timer);
      resolve(ready);
    };

    const observer = new MutationObserver(() => {
      if (isTargetReady(target)) {
        finish(true);
      }
    });

    observer.observe(target.form, {
      attributes: true,
      attributeFilter: ["disabled"],
      childList: true,
      subtree: true,
    });

    const timer = window.setTimeout(() => {
      finish(isTargetReady(target));
    }, timeoutMs);
  });
}

function parseCheckboxValue(value: string | boolean): boolean | null {
  if (typeof value === "boolean") return value;
  const normalized = normalizeMatch(value);
  if (["true", "yes", "1", "on", "checked"].includes(normalized)) return true;
  if (["false", "no", "0", "off", "unchecked"].includes(normalized)) return false;
  return null;
}

async function fillSingleEntry(
  entry: FillFieldInput,
  root: Document | Element,
  doc: Document,
  timeoutMs: number,
): Promise<FillFieldResult> {
  const { fieldId, value } = entry;
  const target = findTarget(root, fieldId);

  if (!target) {
    return { fieldId, status: "failed", reason: "Field not found" };
  }

  if (target.kind === "radio-group") {
    const groupLabel = resolveRadioGroupLabel(target.radios, doc);
    const fieldset = target.radios[0].closest("fieldset");
    const groupSensitive =
      isSensitiveField({
        type: "radio",
        autocomplete: target.radios[0].getAttribute("autocomplete"),
        name: target.radios[0].name,
        id: fieldset?.id ?? "",
        label: groupLabel,
      }) ||
      target.radios.some((radio) =>
        isSensitiveField({
          type: "radio",
          autocomplete: radio.getAttribute("autocomplete"),
          name: radio.name,
          id: radio.id,
          label: resolveLabel(radio, doc),
        }),
      );

    if (groupSensitive) {
      return { fieldId, status: "skipped", reason: "Excluded sensitive field" };
    }

    const ready = await waitForTargetReady(target, timeoutMs);
    if (!ready) {
      return { fieldId, status: "failed", reason: "Field remained disabled" };
    }

    if (target.radios.some((radio) => radio.checked)) {
      return { fieldId, status: "skipped", reason: "Already has a value" };
    }

    const desired = normalizeMatch(String(value));
    const matchedRadio = target.radios.find((radio) => {
      if (radio.disabled) return false;
      const optionValue = normalizeMatch(radio.getAttribute("value") ?? "");
      const optionLabel = normalizeMatch(resolveLabel(radio, doc));
      return optionValue === desired || optionLabel === desired;
    });

    if (!matchedRadio) {
      return { fieldId, status: "skipped", reason: "No matching option" };
    }

    setNativeChecked(matchedRadio, true);
    dispatchValueEvents(matchedRadio);
    highlightRadioGroup(target.radios, matchedRadio);
    return { fieldId, status: "filled" };
  }

  const el = target.element;
  const label = resolveLabel(el, doc);

  if (el instanceof HTMLInputElement) {
    const inputType = getInputType(el);
    if (inputType === "password") {
      return { fieldId, status: "skipped", reason: "Excluded sensitive field" };
    }
    if (EXCLUDED_INPUT_TYPES.has(inputType)) {
      return { fieldId, status: "skipped", reason: "Excluded field type" };
    }
    if (
      isSensitiveField({
        type: inputType,
        autocomplete: el.getAttribute("autocomplete"),
        name: el.name,
        id: el.id,
        label,
      })
    ) {
      return { fieldId, status: "skipped", reason: "Excluded sensitive field" };
    }

    const ready = await waitForTargetReady(target, timeoutMs);
    if (!ready) {
      return { fieldId, status: "failed", reason: "Field remained disabled" };
    }

    if (inputType === "checkbox") {
      const desiredChecked = parseCheckboxValue(value);
      if (desiredChecked === null) {
        return { fieldId, status: "skipped", reason: "Invalid checkbox value" };
      }
      if (el.checked) {
        return { fieldId, status: "skipped", reason: "Already has a value" };
      }
      if (!desiredChecked) {
        return { fieldId, status: "skipped", reason: "Already unchecked" };
      }
      setNativeChecked(el, true);
      dispatchValueEvents(el);
      const wrapper = el.closest("label");
      highlightElement(wrapper instanceof HTMLElement ? wrapper : el);
      return { fieldId, status: "filled" };
    }

    if (!SUPPORTED_TEXT_INPUT_TYPES.has(inputType)) {
      return { fieldId, status: "skipped", reason: "Unsupported field type" };
    }

    if (el.value.trim() !== "") {
      return { fieldId, status: "skipped", reason: "Already has a value" };
    }

    setNativeValue(el, String(value));
    dispatchValueEvents(el);
    highlightElement(el);
    return { fieldId, status: "filled" };
  }

  const controlType = el instanceof HTMLSelectElement ? "select" : "textarea";
  if (
    isSensitiveField({
      type: controlType,
      autocomplete: el.getAttribute("autocomplete"),
      name: el.name,
      id: el.id,
      label,
    })
  ) {
    return { fieldId, status: "skipped", reason: "Excluded sensitive field" };
  }

  const ready = await waitForTargetReady(target, timeoutMs);
  if (!ready) {
    const reason =
      el.disabled
        ? "Field remained disabled"
        : "Options did not load before timeout";
    return { fieldId, status: "failed", reason };
  }

  if (el instanceof HTMLSelectElement) {
    if (el.value !== "") {
      return { fieldId, status: "skipped", reason: "Already has a value" };
    }

    const desired = normalizeMatch(String(value));
    const options = getNonEmptySelectOptions(el);
    const matchedOption = options.find((opt) => {
      if (opt.disabled) return false;
      const optValue = normalizeMatch(opt.getAttribute("value") ?? "");
      const optLabel = normalizeMatch(opt.textContent ?? "");
      return optValue === desired || optLabel === desired;
    });

    if (!matchedOption) {
      return { fieldId, status: "skipped", reason: "No matching option" };
    }

    const rawValue = matchedOption.getAttribute("value");
    const targetValue = rawValue !== null ? rawValue : (matchedOption.textContent ?? "").trim();
    setNativeValue(el, targetValue);
    dispatchValueEvents(el);
    highlightElement(el);
    return { fieldId, status: "filled" };
  }

  // HTMLTextAreaElement
  if (el.value.trim() !== "") {
    return { fieldId, status: "skipped", reason: "Already has a value" };
  }

  setNativeValue(el, String(value));
  dispatchValueEvents(el);
  highlightElement(el);
  return { fieldId, status: "filled" };
}

export async function fillFormFields(
  entries: FillFieldInput[],
  root: Document | Element = document,
  options: FillOptions = {},
): Promise<FillFieldResult[]> {
  const doc = root instanceof Document ? root : root.ownerDocument;
  if (!doc) {
    return entries.map((entry) => ({
      fieldId: entry.fieldId,
      status: "failed",
      reason: "Document unavailable",
    }));
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const results: FillFieldResult[] = [];

  for (const entry of entries) {
    const result = await fillSingleEntry(entry, root, doc, timeoutMs);
    results.push(result);
  }

  return results;
}
