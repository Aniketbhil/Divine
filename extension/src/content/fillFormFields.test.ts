import { beforeEach, describe, expect, it, vi } from "vitest";
import { fillFormFields, resetDefaultFillTracker } from "./fillFormFields";

beforeEach(() => {
  resetDefaultFillTracker();
});

function attachToBody(html: string): HTMLFormElement {
  document.body.innerHTML = html;
  return document.body.querySelector("form") as HTMLFormElement;
}

describe("fillFormFields", () => {
  it("fills text, email, tel, number, date, textarea, select, radio, and checkbox using native setters and events", async () => {
    attachToBody(`
      <form id="all-types">
        <label for="name">Full name</label>
        <input type="text" id="name" name="full_name" />

        <label for="email">Email</label>
        <input type="email" id="email" name="email" />

        <label for="phone">Phone</label>
        <input type="tel" id="phone" name="phone" />

        <label for="age">Age</label>
        <input type="number" id="age" name="age" />

        <label for="dob">Date of birth</label>
        <input type="date" id="dob" name="date_of_birth" />

        <label for="notes">Notes</label>
        <textarea id="notes" name="notes"></textarea>

        <label for="course">Course</label>
        <select id="course" name="course">
          <option value="">Select a course</option>
          <option value="cs">B.Tech Computer Science</option>
          <option value="ds">B.Sc Data Science</option>
        </select>

        <fieldset>
          <legend>Gender</legend>
          <label for="g-f"><input type="radio" id="g-f" name="gender" value="f" /> Female</label>
          <label for="g-m"><input type="radio" id="g-m" name="gender" value="m" /> Male</label>
        </fieldset>

        <label for="hostel"><input type="checkbox" id="hostel" name="hostel_required" /> Hostel required</label>
      </form>
    `);

    const nameEl = document.getElementById("name") as HTMLInputElement;
    const inputEvents: string[] = [];
    const changeEvents: string[] = [];
    for (const id of ["name", "email", "phone", "age", "dob", "notes", "course", "g-m", "hostel"]) {
      const el = document.getElementById(id)!;
      el.addEventListener("input", () => inputEvents.push(id));
      el.addEventListener("change", () => changeEvents.push(id));
    }

    const inputSetterSpy = vi.spyOn(HTMLInputElement.prototype, "value", "set");

    const results = await fillFormFields(
      [
        { fieldId: "name", value: "Aarav Sharma" },
        { fieldId: "email", value: "aarav@example.edu" },
        { fieldId: "phone", value: "9876543210" },
        { fieldId: "age", value: "20" },
        { fieldId: "dob", value: "2006-04-15" },
        { fieldId: "notes", value: "Looking forward to joining." },
        { fieldId: "course", value: "b.tech computer science" },
        { fieldId: "gender", value: "male" },
        { fieldId: "hostel", value: true },
      ],
      document,
    );

    expect(results).toEqual([
      { fieldId: "name", status: "filled" },
      { fieldId: "email", status: "filled" },
      { fieldId: "phone", status: "filled" },
      { fieldId: "age", status: "filled" },
      { fieldId: "dob", status: "filled" },
      { fieldId: "notes", status: "filled" },
      { fieldId: "course", status: "filled" },
      { fieldId: "gender", status: "filled" },
      { fieldId: "hostel", status: "filled" },
    ]);

    expect(nameEl.value).toBe("Aarav Sharma");
    expect((document.getElementById("email") as HTMLInputElement).value).toBe("aarav@example.edu");
    expect((document.getElementById("phone") as HTMLInputElement).value).toBe("9876543210");
    expect((document.getElementById("age") as HTMLInputElement).value).toBe("20");
    expect((document.getElementById("dob") as HTMLInputElement).value).toBe("2006-04-15");
    expect((document.getElementById("notes") as HTMLTextAreaElement).value).toBe(
      "Looking forward to joining.",
    );
    expect((document.getElementById("course") as HTMLSelectElement).value).toBe("cs");
    expect((document.getElementById("g-m") as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById("hostel") as HTMLInputElement).checked).toBe(true);

    expect(inputSetterSpy).toHaveBeenCalled();
    expect(inputEvents).toEqual(["name", "email", "phone", "age", "dob", "notes", "course", "g-m", "hostel"]);
    expect(changeEvents).toEqual(["name", "email", "phone", "age", "dob", "notes", "course", "g-m", "hostel"]);
    expect(nameEl.dataset.divineFilled).toBe("true");
    expect(nameEl.style.outline).toContain("solid");

    inputSetterSpy.mockRestore();
  });

  it("skips select and radio values that do not match any option exactly", async () => {
    attachToBody(`
      <form>
        <label for="state">State</label>
        <select id="state" name="state">
          <option value="">Select</option>
          <option value="Maharashtra">Maharashtra</option>
        </select>
        <fieldset>
          <legend>Gender</legend>
          <label><input type="radio" name="gender" value="Female" /> Female</label>
        </fieldset>
      </form>
    `);

    const results = await fillFormFields(
      [
        { fieldId: "state", value: "Maha" },
        { fieldId: "gender", value: "Other" },
      ],
      document,
    );

    expect(results).toEqual([
      { fieldId: "state", status: "skipped", reason: "No matching option" },
      { fieldId: "gender", status: "skipped", reason: "No matching option" },
    ]);
    expect((document.getElementById("state") as HTMLSelectElement).value).toBe("");
  });

  it("waits for a dependent City select to be enabled and populated after filling State", async () => {
    attachToBody(`
      <form>
        <label for="state">State</label>
        <select id="state" name="state">
          <option value="">Select state</option>
          <option value="Maharashtra">Maharashtra</option>
        </select>

        <label for="city">City</label>
        <select id="city" name="city" disabled>
          <option value="">Select a state first</option>
        </select>
      </form>
    `);

    const stateEl = document.getElementById("state") as HTMLSelectElement;
    const cityEl = document.getElementById("city") as HTMLSelectElement;
    stateEl.addEventListener("change", () => {
      window.setTimeout(() => {
        cityEl.innerHTML = `
          <option value="">Select a city</option>
          <option value="Pune">Pune</option>
          <option value="Mumbai">Mumbai</option>
        `;
        cityEl.disabled = false;
      }, 20);
    });

    const results = await fillFormFields(
      [
        { fieldId: "state", value: "Maharashtra" },
        { fieldId: "city", value: "pune" },
      ],
      document,
      { timeoutMs: 500 },
    );

    expect(results).toEqual([
      { fieldId: "state", status: "filled" },
      { fieldId: "city", status: "filled" },
    ]);
    expect(cityEl.value).toBe("Pune");
  });

  it("fails cleanly if a disabled dependent field times out", async () => {
    attachToBody(`
      <form>
        <label for="city">City</label>
        <select id="city" name="city" disabled>
          <option value="">Select a state first</option>
        </select>
      </form>
    `);

    const results = await fillFormFields(
      [{ fieldId: "city", value: "Pune" }],
      document,
      { timeoutMs: 50 },
    );

    expect(results).toEqual([
      { fieldId: "city", status: "failed", reason: "Field remained disabled" },
    ]);
  });

  it("blocks excluded and sensitive fields inside the content script even when named explicitly", async () => {
    attachToBody(`
      <form>
        <input type="password" id="portal-password" name="portal_password" />
        <input type="text" id="otp-box" name="otp" autocomplete="one-time-code" />
        <input type="text" id="card" name="card_number" autocomplete="cc-number" />
        <input type="text" id="ssn-box" name="ssn" />
        <input type="text" id="gov" aria-label="Aadhaar number" name="gov_num" />
        <input type="hidden" id="csrf" name="csrf" value="keep" />
        <input type="file" id="resume" name="resume" />
      </form>
    `);

    const results = await fillFormFields(
      [
        { fieldId: "portal-password", value: "hacked" },
        { fieldId: "otp-box", value: "123456" },
        { fieldId: "card", value: "4111111111111111" },
        { fieldId: "ssn-box", value: "123-45-6789" },
        { fieldId: "gov", value: "123456789012" },
        { fieldId: "csrf", value: "override" },
        { fieldId: "resume", value: "/tmp/file" },
      ],
      document,
    );

    for (const res of results) {
      expect(res.status).toBe("skipped");
    }
    expect((document.getElementById("portal-password") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("otp-box") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("card") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("ssn-box") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("gov") as HTMLInputElement).value).toBe("");
    expect((document.getElementById("csrf") as HTMLInputElement).value).toBe("keep");
  });

  it("does not overwrite fields that already have values and omits existing values from results", async () => {
    attachToBody(`
      <form>
        <input type="text" id="name" name="full_name" />
        <select id="state" name="state">
          <option value="">Select</option>
          <option value="Karnataka">Karnataka</option>
          <option value="Maharashtra">Maharashtra</option>
        </select>
        <fieldset>
          <legend>Gender</legend>
          <label><input type="radio" id="g-f" name="gender" value="Female" /> Female</label>
          <label><input type="radio" id="g-m" name="gender" value="Male" /> Male</label>
        </fieldset>
        <input type="checkbox" id="hostel" name="hostel" />
      </form>
    `);

    (document.getElementById("name") as HTMLInputElement).value = "EXISTING_SECRET";
    (document.getElementById("state") as HTMLSelectElement).value = "Karnataka";
    (document.getElementById("g-f") as HTMLInputElement).checked = true;
    (document.getElementById("hostel") as HTMLInputElement).checked = true;

    const results = await fillFormFields(
      [
        { fieldId: "name", value: "New Name" },
        { fieldId: "state", value: "Maharashtra" },
        { fieldId: "gender", value: "Male" },
        { fieldId: "hostel", value: true },
      ],
      document,
    );

    expect(results).toEqual([
      { fieldId: "name", status: "skipped", reason: "Already has a value" },
      { fieldId: "state", status: "skipped", reason: "Already has a value" },
      { fieldId: "gender", status: "skipped", reason: "Already has a value" },
      { fieldId: "hostel", status: "skipped", reason: "Already has a value" },
    ]);
    expect(JSON.stringify(results)).not.toContain("EXISTING_SECRET");
    expect((document.getElementById("name") as HTMLInputElement).value).toBe("EXISTING_SECRET");
    expect((document.getElementById("state") as HTMLSelectElement).value).toBe("Karnataka");
    expect((document.getElementById("g-f") as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById("hostel") as HTMLInputElement).checked).toBe(true);
  });

  it("never submits the form or clicks submit buttons", async () => {
    const form = attachToBody(`
      <form id="sub-form">
        <label for="name">Full name</label>
        <input type="text" id="name" name="full_name" />
        <button type="submit" id="submit-btn">Submit</button>
      </form>
    `);

    const submitSpy = vi.spyOn(form, "submit").mockImplementation(() => {});
    const requestSubmitSpy = vi.spyOn(form, "requestSubmit").mockImplementation(() => {});
    const submitBtn = document.getElementById("submit-btn") as HTMLButtonElement;
    const clickSpy = vi.spyOn(submitBtn, "click");
    const submitEventSpy = vi.fn();
    form.addEventListener("submit", submitEventSpy);

    const results = await fillFormFields(
      [
        { fieldId: "name", value: "Aarav" },
        { fieldId: "submit-btn", value: "click" },
      ],
      document,
    );

    expect(results[0]).toEqual({ fieldId: "name", status: "filled" });
    expect(submitSpy).not.toHaveBeenCalled();
    expect(requestSubmitSpy).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();
    expect(submitEventSpy).not.toHaveBeenCalled();
  });

  it("allows corrections only on fields Divine filled that the user has not edited since", async () => {
    attachToBody(`
      <form>
        <input type="text" id="name" name="full_name" />
        <select id="state" name="state">
          <option value="">Select</option>
          <option value="Maharashtra">Maharashtra</option>
          <option value="Karnataka">Karnataka</option>
        </select>
        <fieldset>
          <legend>Gender</legend>
          <label><input type="radio" id="g-f" name="gender" value="Female" /> Female</label>
          <label><input type="radio" id="g-m" name="gender" value="Male" /> Male</label>
        </fieldset>
        <input type="checkbox" id="hostel" name="hostel" />
      </form>
    `);

    const nameEl = document.getElementById("name") as HTMLInputElement;
    const stateEl = document.getElementById("state") as HTMLSelectElement;
    const gf = document.getElementById("g-f") as HTMLInputElement;
    const gm = document.getElementById("g-m") as HTMLInputElement;
    const hostel = document.getElementById("hostel") as HTMLInputElement;

    // First fill by Divine
    const initial = await fillFormFields(
      [
        { fieldId: "name", value: "Aarav" },
        { fieldId: "state", value: "Maharashtra" },
        { fieldId: "gender", value: "Male" },
        { fieldId: "hostel", value: true },
      ],
      document,
    );
    expect(initial.every((r) => r.status === "filled")).toBe(true);

    // User manually edits name -> must NOT be overwritten
    nameEl.value = "User Edited";
    nameEl.dispatchEvent(new Event("input", { bubbles: true }));

    // Divine corrects all four; only unedited Divine-filled fields should update
    const corrected = await fillFormFields(
      [
        { fieldId: "name", value: "Arjun" },
        { fieldId: "state", value: "Karnataka" },
        { fieldId: "gender", value: "Female" },
        { fieldId: "hostel", value: false },
      ],
      document,
    );

    expect(corrected).toEqual([
      { fieldId: "name", status: "skipped", reason: "Already has a value" },
      { fieldId: "state", status: "filled" },
      { fieldId: "gender", status: "filled" },
      { fieldId: "hostel", status: "filled" },
    ]);
    expect(nameEl.value).toBe("User Edited");
    expect(stateEl.value).toBe("Karnataka");
    expect(gf.checked).toBe(true);
    expect(gm.checked).toBe(false);
    expect(hostel.checked).toBe(false);
  });
});
