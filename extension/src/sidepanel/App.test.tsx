import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILL_FORM_FIELDS_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFieldResult,
  type FormField,
} from "../shared/messages";
import App from "./App";

const INITIAL_FIELDS: FormField[] = [
  {
    id: "state",
    name: "state",
    label: "State",
    type: "select",
    required: true,
    options: [
      { value: "Maharashtra", label: "Maharashtra" },
      { value: "Karnataka", label: "Karnataka" },
    ],
    disabled: false,
    hasValue: false,
    constraints: {},
  },
  {
    id: "city",
    name: "city",
    label: "City",
    type: "select",
    required: true,
    options: [],
    disabled: true,
    hasValue: false,
    constraints: {},
  },
];

const UNLOCKED_CITY_FIELDS: FormField[] = [
  INITIAL_FIELDS[0],
  {
    id: "city",
    name: "city",
    label: "City",
    type: "select",
    required: true,
    options: [
      { value: "Pune", label: "Pune" },
      { value: "Mumbai", label: "Mumbai" },
    ],
    disabled: false,
    hasValue: false,
    constraints: {},
  },
];

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setupChromeMock(options: {
  getFieldsSequence?: FormField[][];
  fillHandler?: (entries: Array<{ fieldId: string; value: string | boolean }>) => FillFieldResult[];
}) {
  let scanIndex = 0;
  const activatedListeners: Array<(info: { tabId: number }) => void> = [];
  const updatedListeners: Array<
    (tabId: number, changeInfo: { status?: string; url?: string }) => void
  > = [];

  const sendMessage = vi.fn(
    async (_tabId: number, message: { type: string; entries?: Array<{ fieldId: string; value: string | boolean }> }) => {
      if (message.type === GET_FORM_FIELDS_MESSAGE) {
        const seq = options.getFieldsSequence ?? [INITIAL_FIELDS];
        const fields = seq[Math.min(scanIndex, seq.length - 1)];
        scanIndex += 1;
        return { fields };
      }
      if (message.type === FILL_FORM_FIELDS_MESSAGE) {
        const entries = message.entries ?? [];
        const results = options.fillHandler
          ? options.fillHandler(entries)
          : entries.map((e) => ({ fieldId: e.fieldId, status: "filled" as const }));
        return { results };
      }
      return undefined;
    },
  );

  const chromeMock = {
    tabs: {
      query: vi.fn(async () => [{ id: 1, url: "http://127.0.0.1:8080/" }]),
      sendMessage,
      onActivated: {
        addListener: vi.fn((fn: (info: { tabId: number }) => void) => {
          activatedListeners.push(fn);
        }),
        removeListener: vi.fn(),
      },
      onUpdated: {
        addListener: vi.fn(
          (
            fn: (
              tabId: number,
              changeInfo: { status?: string; url?: string },
            ) => void,
          ) => {
            updatedListeners.push(fn);
          },
        ),
        removeListener: vi.fn(),
      },
    },
  };

  vi.stubGlobal("chrome", chromeMock);
  return {
    sendMessage,
    triggerTabSwitch: (tabId: number) =>
      activatedListeners.forEach((fn) => fn({ tabId })),
    triggerTabUpdate: (tabId: number, changeInfo: { status?: string; url?: string }) =>
      updatedListeners.forEach((fn) => fn(tabId, changeInfo)),
  };
}

describe("Side panel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the Divine title", () => {
    render(<App />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Divine" }),
    ).toBeInTheDocument();
  });

  it("shows consent disclosure and sends nothing before Accept", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);

    expect(
      await screen.findByText("Hey! Want help filling out this form?"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/field labels and your answers will be sent to our backend and Groq/i),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      screen.getByText("Form assistant dismissed for this page."),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Fill test data" })).not.toBeInTheDocument();
  });

  it("runs a single automatic follow-up turn when City unlocks after filling State", async () => {
    setupChromeMock({
      getFieldsSequence: [
        INITIAL_FIELDS,
        INITIAL_FIELDS,
        INITIAL_FIELDS,
        UNLOCKED_CITY_FIELDS,
        UNLOCKED_CITY_FIELDS,
      ],
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Which state are you from?",
          missing_required: ["state", "city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [
            { field_id: "state", value: "Maharashtra", confidence: 0.99 },
          ],
          assistant_message: "Got Maharashtra!",
          missing_required: ["city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Which city in Maharashtra: Pune or Mumbai?",
          missing_required: ["city"],
          done: false,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    expect(
      await screen.findByText("Which state are you from?"),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Maharashtra" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Which city in Maharashtra: Pune or Mumbai?"),
    ).toBeInTheDocument();

    // Exactly 3 calls: initial turn, user turn, and at most ONE auto follow-up
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const followUpBody = JSON.parse(fetchSpy.mock.calls[2][1].body as string);
    expect(followUpBody.user_message).toBe("");
    expect(
      followUpBody.fields.find((f: FormField) => f.id === "city").options,
    ).toEqual([
      { value: "Pune", label: "Pune" },
      { value: "Mumbai", label: "Mumbai" },
    ]);
    expect(screen.getByText("1 of 2 required fields answered")).toBeInTheDocument();
  });

  it("handles rate limits, offline errors, and Retry without duplicating messages", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Which state?",
          missing_required: ["state", "city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({ detail: "Rate limit exceeded" }, 429),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [
            { field_id: "state", value: "Karnataka", confidence: 0.99 },
          ],
          assistant_message: "Updated to Karnataka.",
          missing_required: ["city"],
          done: false,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Karnataka" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Rate limit exceeded")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText(/Cannot reach the backend/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText("Updated to Karnataka."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Karnataka")).toHaveLength(1);
  });

  it("counts fields as answered only when filling succeeds and reports skipped/failed fields", async () => {
    setupChromeMock({
      getFieldsSequence: [UNLOCKED_CITY_FIELDS, UNLOCKED_CITY_FIELDS],
      fillHandler: () => [
        { fieldId: "state", status: "filled" },
        { fieldId: "city", status: "skipped", reason: "Already has a value" },
      ],
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Tell me your state and city.",
          missing_required: ["state", "city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [
            { field_id: "state", value: "Maharashtra", confidence: 0.99 },
            { field_id: "city", value: "Pune", confidence: 0.99 },
          ],
          assistant_message: "Saved state and city.",
          missing_required: [],
          done: true,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Tell me your state and city.");

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Maharashtra, Pune" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("1 of 2 required fields answered")).toBeInTheDocument();
    });
    expect(screen.getByText(/City — Already has a value — edit it directly in the form\./i)).toBeInTheDocument();
    expect(
      screen.queryByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).not.toBeInTheDocument();
  });

  it("shows manual submit prompt when done and resets conversation on tab switch", async () => {
    const mock = setupChromeMock({
      getFieldsSequence: [UNLOCKED_CITY_FIELDS, UNLOCKED_CITY_FIELDS, UNLOCKED_CITY_FIELDS],
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Share state and city.",
          missing_required: ["state", "city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [
            { field_id: "state", value: "Maharashtra", confidence: 0.99 },
            { field_id: "city", value: "Pune", confidence: 0.99 },
          ],
          assistant_message: "All set!",
          missing_required: [],
          done: true,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Share state and city.");

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Maharashtra, Pune" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).toHaveLength(1);
    expect(screen.getByText("2 of 2 required fields answered")).toBeInTheDocument();

    act(() => {
      mock.triggerTabSwitch(2);
    });

    expect(
      await screen.findByText("Hey! Want help filling out this form?"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    act(() => {
      mock.triggerTabUpdate(1, { url: "http://127.0.0.1:8080/other" });
    });

    expect(
      await screen.findByText("Hey! Want help filling out this form?"),
    ).toBeInTheDocument();
  });

  it("picks up fields typed before and during chat via rescan and never sends typed values", async () => {
    const emailEmpty: FormField = {
      id: "email",
      name: "email",
      label: "Email",
      type: "email",
      required: true,
      options: [],
      disabled: false,
      hasValue: false,
      constraints: {},
    };
    const nameFilled: FormField = {
      id: "full-name",
      name: "full_name",
      label: "Full name",
      type: "text",
      required: true,
      options: [],
      disabled: false,
      hasValue: true,
      constraints: {},
    };
    const emailFilled: FormField = { ...emailEmpty, hasValue: true };

    setupChromeMock({
      getFieldsSequence: [
        [nameFilled, emailEmpty], // mount (name typed before chat)
        [nameFilled, emailEmpty], // before turn 1 (Accept)
        [nameFilled, emailFilled], // before turn 2 (email typed mid-conversation)
      ],
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "What is your email?",
          missing_required: ["email"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Great, I see your email is filled in now!",
          missing_required: [],
          done: true,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    expect(await screen.findByText("What is your email?")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 required fields answered")).toBeInTheDocument();

    const firstBody = JSON.parse(fetchSpy.mock.calls[0][1].body as string);
    expect(firstBody.fields.find((f: FormField) => f.id === "full-name").hasValue).toBe(true);
    expect(firstBody.fields.find((f: FormField) => f.id === "email").hasValue).toBe(false);
    expect("value" in firstBody.fields[0]).toBe(false);

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "I already typed it" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Great, I see your email is filled in now!"),
    ).toBeInTheDocument();
    expect(screen.getByText("2 of 2 required fields answered")).toBeInTheDocument();

    const secondBody = JSON.parse(fetchSpy.mock.calls[1][1].body as string);
    expect(secondBody.fields.find((f: FormField) => f.id === "email").hasValue).toBe(true);
    expect("value" in secondBody.fields[1]).toBe(false);
  });

  it("does not call /interview/turn when all required fields are pre-filled, shows one completion message, and allows follow-up messages", async () => {
    const prefilled: FormField[] = [
      {
        id: "state",
        name: "state",
        label: "State",
        type: "select",
        required: true,
        options: [{ value: "Maharashtra", label: "Maharashtra" }],
        disabled: false,
        hasValue: true,
        constraints: {},
      },
      {
        id: "hostel-required",
        name: "hostel_required",
        label: "Hostel required",
        type: "checkbox",
        required: false,
        options: [],
        disabled: false,
        hasValue: false,
        constraints: {},
      },
    ];

    setupChromeMock({ getFieldsSequence: [prefilled] });
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        answers: [{ field_id: "hostel-required", value: true, confidence: 0.99 }],
        assistant_message: "Checked hostel required for you.",
        missing_required: [],
        done: true,
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { rerender } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    expect(
      await screen.findByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    rerender(<App />);
    expect(
      screen.getAllByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Please also check hostel required" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Checked hostel required for you."),
    ).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getAllByText(
        "All required fields are filled. Please review and submit the form yourself.",
      ),
    ).toHaveLength(1);
  });

  it("opens mic-permission.html when permission is not granted and never requests mic automatically", async () => {
    const mock = setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const createTab = vi.fn(async () => ({ id: 99 }));
    const getURL = vi.fn(
      (path: string) => `chrome-extension://test-id/${path}`,
    );
    Object.assign(chrome.tabs, { create: createTab });
    Object.assign(chrome, { runtime: { getURL } });

    const getUserMedia = vi.fn();
    const permQuery = vi
      .fn()
      .mockResolvedValueOnce({ state: "prompt" })
      .mockResolvedValueOnce({ state: "denied" });
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia },
      permissions: { query: permQuery },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Which state?",
          missing_required: ["state", "city"],
          done: false,
        }),
      ),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    await waitFor(() => {
      expect(createTab).toHaveBeenCalledWith({
        url: "chrome-extension://test-id/mic-permission.html",
      });
    });
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    expect(
      await screen.findByText(/chrome:\/\/settings\/content\/microphone/i),
    ).toBeInTheDocument();
    expect(createTab).toHaveBeenCalledTimes(2);
    expect(mock.sendMessage).toHaveBeenCalled();
  });

  it("starts a live mic test when granted and stops all tracks on Stop, reset, and unmount", async () => {
    const mock = setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const stopA = vi.fn();
    const stopB = vi.fn();
    const stopC = vi.fn();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce({ getTracks: () => [{ stop: stopA }] })
      .mockResolvedValueOnce({ getTracks: () => [{ stop: stopB }] })
      .mockResolvedValueOnce({ getTracks: () => [{ stop: stopC }] });
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia },
      permissions: { query: vi.fn().mockResolvedValue({ state: "granted" }) },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        mockJsonResponse({
          answers: [],
          assistant_message: "Which state?",
          missing_required: ["state", "city"],
          done: false,
        }),
      ),
    );

    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");

    // 1. Start and Stop button releases tracks.
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    expect(
      await screen.findByRole("meter", { name: "Microphone input level" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stopA).toHaveBeenCalledTimes(1);

    // 2. Conversation reset (tab switch) releases tracks.
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    await screen.findByRole("meter", { name: "Microphone input level" });
    act(() => {
      mock.triggerTabSwitch(2);
    });
    expect(stopB).toHaveBeenCalledTimes(1);

    // 3. Unmount (panel close) releases tracks.
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    await screen.findByRole("meter", { name: "Microphone input level" });
    unmount();
    expect(stopC).toHaveBeenCalledTimes(1);
  });

  it("shows clear mic errors without breaking text chat", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("Busy", "NotReadableError"));
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia },
      permissions: { query: vi.fn().mockResolvedValue({ state: "granted" }) },
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Which state?",
          missing_required: ["state", "city"],
          done: false,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          answers: [],
          assistant_message: "Got your text reply!",
          missing_required: ["state", "city"],
          done: false,
        }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    expect(await screen.findByText(/already in use/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Hello via text" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Got your text reply!")).toBeInTheDocument();
  });
});
