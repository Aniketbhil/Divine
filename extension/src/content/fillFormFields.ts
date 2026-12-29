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

interface TrackedFillState {
  lastFilledValue: string | boolean;
  userEdited: boolean;
}

export class FillTracker {
  private controlStates = new WeakMap<Element, TrackedFillState>();
  private radioGroupStates = new WeakMap<
    HTMLFormElement,
    Map<string, TrackedFillState>
  >();
  private listenedElements = new WeakSet<Element>();
  private suppressingProgrammatic = false;

  runProgrammatic(fn: () => void): void {
    this.suppressingProgrammatic = true;
    try {
      fn();
    } finally {
      this.suppressingProgrammatic = false;
    }
  }

  private ensureControlListener(el: Element): void {
    if (this.listenedElements.has(el)) return;
    this.listenedElements.add(el);
    const markEdited = () => {
      if (this.suppressingProgrammatic) return;
      const state = this.controlStates.get(el);
      if (state) {
        state.userEdited = true;
      }
    };
    el.addEventListener("input", markEdited, true);
    el.addEventListener("change", markEdited, true);
  }

  private ensureRadioListeners(
    form: HTMLFormElement,
    groupName: string,
    radios: HTMLInputElement[],
  ): void {
    for (const radio of radios) {
      if (this.listenedElements.has(radio)) continue;
      this.listenedElements.add(radio);
      const markEdited = () => {
        if (this.suppressingProgrammatic) return;
        const state = this.radioGroupStates.get(form)?.get(groupName);
        if (state) {
          state.userEdited = true;
        }
      };
      radio.addEventListener("input", markEdited, true);
      radio.addEventListener("change", markEdited, true);
    }
  }

  recordControlFill(el: Element, value: string | boolean): void {
    this.controlStates.set(el, { lastFilledValue: value, userEdited: false });
    this.ensureControlListener(el);
  }

  canOverwriteControl(el: Element): boolean {
    const state = this.controlStates.get(el);
    return state !== undefined && !state.userEdited;
  }

  recordRadioGroupFill(
    form: HTMLFormElement,
    groupName: string,
    radios: HTMLInputElement[],
    value: string,
  ): void {
    let formMap = this.radioGroupStates.get(form);
    if (!formMap) {
      formMap = new Map();
      this.radioGroupStates.set(form, formMap);
    }
    formMap.set(groupName, { lastFilledValue: value, userEdited: false });
    this.ensureRadioListeners(form, groupName, radios);
  }

  canOverwriteRadioGroup(form: HTMLFormElement, groupName: string): boolean {
    const state = this.radioGroupStates.get(form)?.get(groupName);
    return state !== undefined && !state.userEdited;
  }
}

let defaultTracker = new FillTracker();

export function resetDefaultFillTracker(): void {
  defaultTracker = new FillTracker();
}

export interface FillOptions {
  timeoutMs?: number;
  tracker?: FillTracker;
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

function dispatchValueEvents(el: Element, tracker: FillTracker): void {
  tracker.runProgrammatic(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function highlightElement(el: HTMLElement): void {
  el.dataset.divineFilled = "true";
  el.style.outline = HIGHLIGHT_OUTLINE;
  el.style.outlineOffset = "2px";
  el.style.backgroundColor = HIGHLIGHT_BG;
}

function highlightRadioGroup(
  radios: HTMLInputElement[],
  target: HTMLInputElement,
): void {
  const fieldset = radios[0]?.closest("fieldset");
  if (fieldset instanceof HTMLElement) {
    highlightElement(fieldset);
    return;
  }
  const wrappingLabel = target.closest("label");
  highlightElement(wrappingLabel instanceof HTMLElement ? wrappingLabel : target);
}

function findTarget(
  root: Document | Element,
  fieldId: string,
): TargetMatch | null {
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
      if (
        byId instanceof HTMLInputElement &&
        getInputType(byId) === "radio" &&
        byId.name
      ) {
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

    const fieldsets = Array.from(
      form.querySelectorAll<HTMLFieldSetElement>("fieldset"),
    );
    const matchingFieldset = fieldsets.find((fs) => fs.id === fieldId);
    if (matchingFieldset) {
      const radios = Array.from(
        matchingFieldset.querySelectorAll<HTMLInputElement>(
          'input[type="radio"]',
        ),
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

    if (
      byName[0] instanceof HTMLInputElement &&
      getInputType(byName[0]) === "radio"
    ) {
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

function getNonEmptySelectOptions(
  select: HTMLSelectElement,
): HTMLOptionElement[] {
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

function waitForTargetReady(
  target: TargetMatch,
  timeoutMs: number,
): Promise<boolean> {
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
  tracker: FillTracker,
): Promise<FillFieldResult> {
  const { fieldId, value } = entry;
  const target = findTarget(root, fieldId);

  if (!target) {
    return { fieldId, status: "failed", reason: "Field not found" };
  }

  if (target.kind === "radio-group") {
    const groupName = target.radios[0].name;
    const groupLabel = resolveRadioGroupLabel(target.radios, doc);
    const fieldset = target.radios[0].closest("fieldset");
    const groupSensitive =
      isSensitiveField({
        type: "radio",
        autocomplete: target.radios[0].getAttribute("autocomplete"),
        name: groupName,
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

    if (
      target.radios.some((radio) => radio.checked) &&
      !tracker.canOverwriteRadioGroup(target.form, groupName)
    ) {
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

    const rawValue = matchedRadio.getAttribute("value") ?? "";
    setNativeChecked(matchedRadio, true);
    tracker.recordRadioGroupFill(target.form, groupName, target.radios, rawValue);
    dispatchValueEvents(matchedRadio, tracker);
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
      const canOverwrite = tracker.canOverwriteControl(el);
      if (el.checked && !canOverwrite) {
        return { fieldId, status: "skipped", reason: "Already has a value" };
      }
      if (!desiredChecked && !el.checked && !canOverwrite) {
        return { fieldId, status: "skipped", reason: "Already unchecked" };
      }
      setNativeChecked(el, desiredChecked);
      tracker.recordControlFill(el, desiredChecked);
      dispatchValueEvents(el, tracker);
      const wrapper = el.closest("label");
      highlightElement(wrapper instanceof HTMLElement ? wrapper : el);
      return { fieldId, status: "filled" };
    }

    if (!SUPPORTED_TEXT_INPUT_TYPES.has(inputType)) {
      return { fieldId, status: "skipped", reason: "Unsupported field type" };
    }

    if (el.value.trim() !== "" && !tracker.canOverwriteControl(el)) {
      return { fieldId, status: "skipped", reason: "Already has a value" };
    }

    const stringValue = String(value);
    setNativeValue(el, stringValue);
    tracker.recordControlFill(el, stringValue);
    dispatchValueEvents(el, tracker);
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
    const reason = el.disabled
      ? "Field remained disabled"
      : "Options did not load before timeout";
    return { fieldId, status: "failed", reason };
  }

  if (el instanceof HTMLSelectElement) {
    if (el.value !== "" && !tracker.canOverwriteControl(el)) {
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
    const targetValue =
      rawValue !== null ? rawValue : (matchedOption.textContent ?? "").trim();
    setNativeValue(el, targetValue);
    tracker.recordControlFill(el, targetValue);
    dispatchValueEvents(el, tracker);
    highlightElement(el);
    return { fieldId, status: "filled" };
  }

  // HTMLTextAreaElement
  if (el.value.trim() !== "" && !tracker.canOverwriteControl(el)) {
    return { fieldId, status: "skipped", reason: "Already has a value" };
  }

  const stringValue = String(value);
  setNativeValue(el, stringValue);
  tracker.recordControlFill(el, stringValue);
  dispatchValueEvents(el, tracker);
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
  const tracker = options.tracker ?? defaultTracker;
  const results: FillFieldResult[] = [];

  for (const entry of entries) {
    const result = await fillSingleEntry(entry, root, doc, timeoutMs, tracker);
    results.push(result);
  }

  return results;
}
