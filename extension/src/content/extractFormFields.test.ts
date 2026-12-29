import { describe, expect, it } from "vitest";
import { extractFormFields } from "./extractFormFields";

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("extractFormFields", () => {
  it("returns an empty array when the page has no form", () => {
    const doc = parseHtml("<main><h1>Hello</h1><input type='text' name='x' /></main>");
    expect(extractFormFields(doc)).toEqual([]);
  });

  it("extracts university admission fields, radio groups, selects, constraints, and excludes password", () => {
    const doc = parseHtml(`
      <form id="admission-form">
        <label for="full-name">Full name <span>*</span></label>
        <input type="text" id="full-name" name="full_name" required maxlength="100" />

        <label for="email">Email *</label>
        <input type="email" id="email" name="email" required />

        <label for="phone">Phone *</label>
        <input type="tel" id="phone" name="phone" pattern="[0-9]{10}" maxlength="10" required />

        <label for="dob">Date of birth *</label>
        <input type="date" id="dob" name="date_of_birth" min="1980-01-01" max="2015-12-31" required />

        <fieldset>
          <legend>Gender *</legend>
          <label for="gender-female"><input type="radio" id="gender-female" name="gender" value="Female" required /> Female</label>
          <label for="gender-male"><input type="radio" id="gender-male" name="gender" value="Male" required /> Male</label>
        </fieldset>

        <label for="address">Address *</label>
        <textarea id="address" name="address" maxlength="500" required></textarea>

        <label for="state">State *</label>
        <select id="state" name="state" required>
          <option value="">Select a state</option>
          <option value="Maharashtra">Maharashtra</option>
          <option value="Karnataka">Karnataka</option>
          <option value="Tamil Nadu">Tamil Nadu</option>
        </select>

        <label for="city">City *</label>
        <select id="city" name="city" required disabled>
          <option value="">Select a state first</option>
        </select>

        <label for="postal-code">Postal code *</label>
        <input type="text" id="postal-code" name="postal_code" pattern="[0-9]{6}" maxlength="6" required />

        <label for="hostel-required"><input type="checkbox" id="hostel-required" name="hostel_required" /> Hostel required</label>

        <label for="portal-password">Portal password</label>
        <input type="password" id="portal-password" name="portal_password" />
      </form>
    `);

    const fields = extractFormFields(doc);
    expect(fields).toHaveLength(10);
    expect(fields.find((f) => f.name === "portal_password")).toBeUndefined();

    expect(fields.find((f) => f.name === "full_name")).toEqual({
      id: "full-name",
      name: "full_name",
      label: "Full name",
      type: "text",
      required: true,
      options: [],
      disabled: false,
      hasValue: false,
      constraints: { maxlength: 100 },
    });

    expect(fields.find((f) => f.name === "phone")?.constraints).toEqual({
      pattern: "[0-9]{10}",
      maxlength: 10,
    });

    expect(fields.find((f) => f.name === "date_of_birth")?.constraints).toEqual({
      min: "1980-01-01",
      max: "2015-12-31",
    });

    expect(fields.find((f) => f.name === "gender")).toEqual({
      id: "",
      name: "gender",
      label: "Gender",
      type: "radio",
      required: true,
      options: [
        { value: "Female", label: "Female" },
        { value: "Male", label: "Male" },
      ],
      disabled: false,
      hasValue: false,
      constraints: {},
    });

    expect(fields.find((f) => f.name === "state")?.options).toEqual([
      { value: "Maharashtra", label: "Maharashtra" },
      { value: "Karnataka", label: "Karnataka" },
      { value: "Tamil Nadu", label: "Tamil Nadu" },
    ]);

    expect(fields.find((f) => f.name === "city")).toEqual({
      id: "city",
      name: "city",
      label: "City",
      type: "select",
      required: true,
      options: [],
      disabled: true,
      hasValue: false,
      constraints: {},
    });
  });

  it("resolves labels using label tag, aria-label, aria-labelledby, then placeholder", () => {
    const doc = parseHtml(`
      <form>
        <label for="f1">From for-label</label>
        <input id="f1" name="f1" type="text" aria-label="Aria should lose" placeholder="Placeholder should lose" />

        <label>Wrapped label <input id="f2" name="f2" type="text" aria-label="Aria should lose" /></label>

        <input id="f3" name="f3" type="text" aria-label="From aria-label" aria-labelledby="l4" placeholder="Placeholder should lose" />

        <span id="l4a">First</span>
        <span id="l4b">Second</span>
        <input id="f4" name="f4" type="text" aria-labelledby="l4a l4b" placeholder="Placeholder should lose" />

        <input id="f5" name="f5" type="text" placeholder="From placeholder" />

        <input id="f6" name="f6" type="text" />
      </form>
    `);

    const fields = extractFormFields(doc);
    expect(fields.map((f) => f.label)).toEqual([
      "From for-label",
      "Wrapped label",
      "From aria-label",
      "First Second",
      "From placeholder",
      "",
    ]);
  });

  it("excludes hidden, submit, button, reset, image, and file inputs", () => {
    const doc = parseHtml(`
      <form>
        <input type="hidden" name="csrf" />
        <input type="submit" name="send" />
        <input type="button" name="click_me" />
        <input type="reset" name="clear" />
        <input type="image" name="img_btn" />
        <input type="file" name="resume" />
        <label for="ok">Full name</label>
        <input type="text" id="ok" name="full_name" />
      </form>
    `);

    const fields = extractFormFields(doc);
    expect(fields).toHaveLength(1);
    expect(fields[0].name).toBe("full_name");
  });

  it("excludes password, OTP, payment card, and government ID fields using type, autocomplete, name, id, and label", () => {
    const doc = parseHtml(`
      <form>
        <input type="password" name="secret" />
        <input type="text" name="x1" autocomplete="new-password" />
        <input type="text" name="x2" autocomplete="current-password" />
        <input type="text" name="passwd" />
        <input type="text" name="x3" aria-label="Account passphrase" />

        <input type="text" name="x4" autocomplete="one-time-code" />
        <input type="text" name="otp" />
        <input type="text" id="mfa_code" name="x5" />
        <input type="text" name="x6" aria-label="Verification code" />

        <input type="text" name="x7" autocomplete="cc-number" />
        <input type="text" name="x8" autocomplete="cc-csc" />
        <input type="text" name="cardNumber" />
        <input type="text" id="credit-card-exp" name="x9" />
        <input type="text" name="x10" aria-label="CVV" />

        <input type="text" name="ssn" />
        <input type="text" id="aadhaar_no" name="x11" />
        <input type="text" name="x12" aria-label="Passport number" />
        <input type="text" name="pan_card" />
        <input type="text" name="driverLicense" />
        <input type="text" id="govtId" name="x13" />

        <label for="company">Company</label>
        <input type="text" id="company" name="company" />
        <label for="postal">Postal code</label>
        <input type="text" id="postal" name="postal_code" />
      </form>
    `);

    const fields = extractFormFields(doc);
    expect(fields.map((f) => f.name)).toEqual(["company", "postal_code"]);
  });

  it("never reads or returns user-typed values", () => {
    const doc = parseHtml(`
      <form>
        <label for="name">Full name</label>
        <input type="text" id="name" name="full_name" />
        <label for="bio">Bio</label>
        <textarea id="bio" name="bio"></textarea>
        <label for="state">State</label>
        <select id="state" name="state">
          <option value="Maharashtra">Maharashtra</option>
        </select>
      </form>
    `);

    const nameInput = doc.getElementById("name") as HTMLInputElement;
    const bioInput = doc.getElementById("bio") as HTMLTextAreaElement;
    const stateSelect = doc.getElementById("state") as HTMLSelectElement;
    nameInput.value = "SECRET_NAME_VALUE";
    bioInput.value = "SECRET_BIO_VALUE";
    stateSelect.value = "Maharashtra";

    const serialized = JSON.stringify(extractFormFields(doc));
    expect(serialized).not.toContain("SECRET_NAME_VALUE");
    expect(serialized).not.toContain("SECRET_BIO_VALUE");
  });

  it("sets hasValue based on non-empty valid values without leaking the values", () => {
    const doc = parseHtml(`
      <form>
        <label for="email-ok">Valid email</label>
        <input type="email" id="email-ok" name="email_ok" required />

        <label for="email-bad">Invalid email</label>
        <input type="email" id="email-bad" name="email_bad" required />

        <fieldset>
          <legend>Gender</legend>
          <label><input type="radio" id="g-f" name="gender" value="Female" required /> Female</label>
          <label><input type="radio" id="g-m" name="gender" value="Male" required /> Male</label>
        </fieldset>

        <label for="hostel">Hostel</label>
        <input type="checkbox" id="hostel" name="hostel" />

        <label for="state">State</label>
        <select id="state" name="state" required>
          <option value="">Select</option>
          <option value="Maharashtra">Maharashtra</option>
        </select>
      </form>
    `);

    const emailOk = doc.getElementById("email-ok") as HTMLInputElement;
    const emailBad = doc.getElementById("email-bad") as HTMLInputElement;
    const radioMale = doc.getElementById("g-m") as HTMLInputElement;
    const hostel = doc.getElementById("hostel") as HTMLInputElement;
    const state = doc.getElementById("state") as HTMLSelectElement;

    emailOk.value = "aarav@example.edu";
    emailBad.value = "not-an-email";
    radioMale.checked = true;
    hostel.checked = true;
    state.value = "Maharashtra";

    const fields = extractFormFields(doc);
    expect(fields.find((f) => f.id === "email-ok")?.hasValue).toBe(true);
    expect(fields.find((f) => f.id === "email-bad")?.hasValue).toBe(false);
    expect(fields.find((f) => f.name === "gender")?.hasValue).toBe(true);
    expect(fields.find((f) => f.id === "hostel")?.hasValue).toBe(true);
    expect(fields.find((f) => f.id === "state")?.hasValue).toBe(true);

    const serialized = JSON.stringify(fields);
    expect(serialized).not.toContain("aarav@example.edu");
    expect(serialized).not.toContain("not-an-email");
  });
});
