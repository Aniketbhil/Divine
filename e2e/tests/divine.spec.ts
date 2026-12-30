import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Worker } from "@playwright/test";

const EXTENSION_PATH = path.resolve(
  import.meta.dirname,
  "../../extension/dist-e2e",
);
const TEST_SITE_URL = "http://127.0.0.1:8080/";
const E2E_ACCESS_KEY = "e2e-test-access-key";
const COMPLETION_MESSAGE =
  "All required fields are filled. Please review and submit the form yourself.";

async function launchWithExtension(): Promise<{
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  userDataDir: string;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "divine-e2e-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker");
  }
  await serviceWorker.evaluate(async (key: string) => {
    await chrome.storage.local.set({ divine_access_key: key });
  }, E2E_ACCESS_KEY);
  const extensionId = serviceWorker.url().split("/")[2];
  return { context, extensionId, serviceWorker, userDataDir };
}

async function findFormTabId(serviceWorker: Worker): Promise<number> {
  const tabId = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        const res = await chrome.tabs.sendMessage(tab.id, {
          type: "GET_FORM_FIELDS",
        });
        if (res && Array.isArray(res.fields) && res.fields.length > 0) {
          return tab.id;
        }
      } catch {
        // Content script is not injected in this tab.
      }
    }
    return null;
  });

  if (tabId === null) {
    throw new Error("Could not locate the test-site tab with an injected content script");
  }
  return tabId;
}

test("full conversation flow: consent, State to City, correction, no overwrite, password untouched, no submit", async () => {
  const { context, extensionId, serviceWorker, userDataDir } =
    await launchWithExtension();

  try {
    const interviewRequests: Array<{ body: Record<string, unknown> }> = [];
    context.on("request", (req) => {
      if (req.url().includes("/interview/turn") && req.method() === "POST") {
        const raw = req.postData() ?? "{}";
        interviewRequests.push({ body: JSON.parse(raw) });
      }
    });

    const formPage = await context.newPage();
    await formPage.goto(TEST_SITE_URL);
    await formPage.evaluate(() => {
      (window as unknown as { __submitCount: number }).__submitCount = 0;
      document
        .getElementById("admission-form")
        ?.addEventListener("submit", () => {
          (window as unknown as { __submitCount: number }).__submitCount += 1;
        });
    });

    // User manually types email before starting Divine.
    await formPage.fill("#email", "user.own@example.edu");

    const targetTabId = await findFormTabId(serviceWorker);
    const sidePanelPage = await context.newPage();
    await sidePanelPage.goto(
      `chrome-extension://${extensionId}/sidepanel.html?e2eTargetTabId=${targetTabId}`,
    );

    // Consent prompt & disclosure visible; zero requests before Accept.
    await expect(
      sidePanelPage.getByText("Hey! Want help filling out this form?"),
    ).toBeVisible();
    await expect(
      sidePanelPage.getByText(
        /field labels and your answers will be sent to our backend and Groq/i,
      ),
    ).toBeVisible();
    expect(interviewRequests).toHaveLength(0);

    await sidePanelPage.getByRole("button", { name: "Accept" }).click();
    await expect(
      sidePanelPage.getByText("What is your Full name?"),
    ).toBeVisible();
    await expect(
      sidePanelPage.getByText("1 of 10 required fields answered"),
    ).toBeVisible();

    const replyInput = sidePanelPage.getByLabel("Your reply");
    const sendBtn = sidePanelPage.getByRole("button", { name: "Send" });

    // Fill full name.
    await replyInput.fill("My name is Aarav Sharma.");
    await sendBtn.click();
    await expect(formPage.locator("#full-name")).toHaveValue("Aarav Sharma");

    // Fill State -> City unlocks -> automatic follow-up asks about City.
    await expect(formPage.locator("#city")).toBeDisabled();
    await replyInput.fill("My state is Maharashtra.");
    await sendBtn.click();
    await expect(formPage.locator("#state")).toHaveValue("Maharashtra");
    await expect(formPage.locator("#city")).toBeEnabled();
    await expect(
      sidePanelPage.getByText(/Which city do you prefer \(Mumbai, Pune, Nagpur\)\?/),
    ).toBeVisible();

    // Fill City and remaining required fields.
    await replyInput.fill("Pune");
    await sendBtn.click();
    await expect(formPage.locator("#city")).toHaveValue("Pune");

    await replyInput.fill(
      "9876543210, 2005-04-15, Male, address: 12 MG Road; 411001, B.Tech Computer Science, hostel please",
    );
    await sendBtn.click();

    await expect(formPage.locator("#phone")).toHaveValue("9876543210");
    await expect(formPage.locator("#dob")).toHaveValue("2005-04-15");
    await expect(formPage.locator("#gender-male")).toBeChecked();
    await expect(formPage.locator("#address")).toHaveValue("12 MG Road");
    await expect(formPage.locator("#postal-code")).toHaveValue("411001");
    await expect(formPage.locator("#course")).toHaveValue(
      "B.Tech Computer Science",
    );
    await expect(formPage.locator("#hostel-required")).toBeChecked();
    await expect(sidePanelPage.getByText(COMPLETION_MESSAGE)).toBeVisible();
    await expect(
      sidePanelPage.getByText("10 of 10 required fields answered"),
    ).toBeVisible();

    // Correction on a Divine-filled field succeeds.
    await replyInput.fill("Change my name to Arjun Patel");
    await sendBtn.click();
    await expect(formPage.locator("#full-name")).toHaveValue("Arjun Patel");

    // Attempt to overwrite user-typed email must be blocked with guidance.
    await replyInput.fill("Change my email to hacked@example.edu");
    await sendBtn.click();
    await expect(
      sidePanelPage.getByText(/edit it directly in the form/i),
    ).toBeVisible();
    await expect(formPage.locator("#email")).toHaveValue("user.own@example.edu");

    // Password untouched and never sent in form_fields schema.
    await expect(formPage.locator("#portal-password")).toHaveValue("");
    for (const req of interviewRequests) {
      const fields = (req.body.fields ?? []) as Array<Record<string, unknown>>;
      for (const field of fields) {
        expect(field.id).not.toBe("portal-password");
        expect(field.name).not.toBe("portal_password");
        expect("value" in field).toBe(false);
      }
    }

    // Form never submitted.
    const submitCount = await formPage.evaluate(
      () => (window as unknown as { __submitCount: number }).__submitCount,
    );
    expect(submitCount).toBe(0);
    await expect(formPage.locator("#submission-result")).toBeHidden();
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("sends no request when all required fields are already filled", async () => {
  const { context, extensionId, serviceWorker, userDataDir } =
    await launchWithExtension();

  try {
    const interviewRequests: string[] = [];
    context.on("request", (req) => {
      if (req.url().includes("/interview/turn") && req.method() === "POST") {
        interviewRequests.push(req.url());
      }
    });

    const formPage = await context.newPage();
    await formPage.goto(TEST_SITE_URL);

    await formPage.fill("#full-name", "Aarav Sharma");
    await formPage.fill("#email", "aarav@example.edu");
    await formPage.fill("#phone", "9876543210");
    await formPage.fill("#dob", "2005-04-15");
    await formPage.check("#gender-male");
    await formPage.fill("#address", "12 MG Road");
    await formPage.selectOption("#state", "Maharashtra");
    await expect(formPage.locator("#city")).toBeEnabled();
    await formPage.selectOption("#city", "Pune");
    await formPage.fill("#postal-code", "411001");
    await formPage.selectOption("#course", "B.Tech Computer Science");

    const targetTabId = await findFormTabId(serviceWorker);
    const sidePanelPage = await context.newPage();
    await sidePanelPage.goto(
      `chrome-extension://${extensionId}/sidepanel.html?e2eTargetTabId=${targetTabId}`,
    );

    await sidePanelPage.getByRole("button", { name: "Accept" }).click();
    await expect(sidePanelPage.getByText(COMPLETION_MESSAGE)).toBeVisible();
    await expect(sidePanelPage.getByText(COMPLETION_MESSAGE)).toHaveCount(1);
    expect(interviewRequests).toHaveLength(0);
    await expect(formPage.locator("#portal-password")).toHaveValue("");
    await expect(formPage.locator("#submission-result")).toBeHidden();
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
