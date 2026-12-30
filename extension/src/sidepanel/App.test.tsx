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
  FORM_FIELDS_CHANGED_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFieldResult,
  type FormField,
} from "../shared/messages";
import App from "./App";
import { RTVIEvent, type VoiceClientAdapter } from "./voiceClient";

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
    storage: {
      local: {
        get: vi.fn(async () => ({ divine_access_key: "test-access-key" })),
      },
    },
    runtime: {
      openOptionsPage: vi.fn(),
    },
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

  it("requires voice consent before calling /voice/session or connecting, and redirects when mic permission is not granted", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const createTab = vi.fn(async () => ({ id: 99 }));
    const getURL = vi.fn(
      (path: string) => `chrome-extension://test-id/${path}`,
    );
    Object.assign(chrome.tabs, { create: createTab });
    Object.assign(chrome, { runtime: { getURL } });

    const permQuery = vi.fn().mockResolvedValueOnce({ state: "prompt" });
    vi.stubGlobal("navigator", {
      permissions: { query: permQuery },
    });

    const fetchSpy = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        answers: [],
        assistant_message: "Which state?",
        missing_required: ["state", "city"],
        done: false,
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const voiceFactory = vi.fn();
    render(<App voiceClientFactory={voiceFactory} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    expect(
      await screen.findByText(/sends your audio to Voqalize/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/processed by Groq/i)).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(voiceFactory).not.toHaveBeenCalled();

    // Cancel does nothing.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(createTab).not.toHaveBeenCalled();

    // Accepting voice consent without mic permission opens mic-permission.html and does not start a session.
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => {
      expect(createTab).toHaveBeenCalledWith({
        url: "chrome-extension://test-id/mic-permission.html",
      });
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(voiceFactory).not.toHaveBeenCalled();
  });

  it("handles voice call transcripts, set_field_value, fields_updated, State->City follow-up, and disconnects on Stop/tab switch/unmount", async () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const fakeClient: VoiceClientAdapter = {
      connect: vi.fn(async (params: unknown) => {
        const webrtc = (params as { webrtc_request_params: { headers: Headers } })
          .webrtc_request_params;
        expect(webrtc.headers).toBeInstanceOf(Headers);
        handlers.get(RTVIEvent.BotReady)?.();
      }),
      disconnectBot: vi.fn(),
      disconnect: vi.fn(async () => {}),
      sendUIEvent: vi.fn(),
      sendText: vi.fn(async () => {}),
      on: vi.fn((event, handler) => {
        handlers.set(event, handler);
      }),
      off: vi.fn(),
    };

    const runtimeListeners: Array<
      (msg: unknown, sender: { tab?: { id?: number } }) => void
    > = [];
    const mock = setupChromeMock({
      getFieldsSequence: [
        INITIAL_FIELDS, // mount
        INITIAL_FIELDS, // before text turn 1
        INITIAL_FIELDS, // before /voice/session
        UNLOCKED_CITY_FIELDS, // after filling state
      ],
    });
    Object.assign(chrome, {
      runtime: {
        onMessage: {
          addListener: vi.fn(
            (fn: (msg: unknown, sender: { tab?: { id?: number } }) => void) => {
              runtimeListeners.push(fn);
            },
          ),
          removeListener: vi.fn(),
        },
      },
    });
    vi.stubGlobal("navigator", {
      permissions: { query: vi.fn().mockResolvedValue({ state: "granted" }) },
    });

    const fetchSpy = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/voice/session")) {
        return mockJsonResponse({
          webrtc_request_params: {
            endpoint: "https://node.voqalize.test/webrtc",
            headers: { Authorization: "Bearer sess-tok" },
          },
          session_id: "sess_1",
        });
      }
      return mockJsonResponse({
        answers: [],
        assistant_message: "Which state?",
        missing_required: ["state", "city"],
        done: false,
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { unmount } = render(<App voiceClientFactory={() => fakeClient} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));

    expect(
      await screen.findByText("Voice call connected"),
    ).toBeInTheDocument();
    // Text chat input is disabled while voice call is active.
    expect(screen.getByLabelText("Your reply")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    // Live transcripts appear in chat.
    act(() => {
      handlers.get(RTVIEvent.UserTranscript)?.({
        text: "Maharashtra",
        final: false,
        timestamp: "",
        user_id: "u1",
      });
    });
    expect(screen.getByText("Maharashtra")).toBeInTheDocument();

    act(() => {
      handlers.get(RTVIEvent.UserTranscript)?.({
        text: "I live in Maharashtra.",
        final: true,
        timestamp: "",
        user_id: "u1",
      });
      handlers.get(RTVIEvent.BotStartedSpeaking)?.();
      handlers.get(RTVIEvent.BotTranscript)?.({ text: "Got Maharashtra." });
    });

    // Unknown field_id is ignored.
    act(() => {
      handlers.get(RTVIEvent.UICommand)?.({
        command: "set_field_value",
        payload: { field_id: "portal-password", value: "nope" },
      });
    });
    expect(mock.sendMessage).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        type: FILL_FORM_FIELDS_MESSAGE,
        entries: [{ fieldId: "portal-password", value: "nope" }],
      }),
    );

    // Valid set_field_value fills State, rescans, sends fields_updated, and queues follow-up until bot stops speaking.
    act(() => {
      handlers.get(RTVIEvent.UICommand)?.({
        command: "set_field_value",
        payload: { field_id: "state", value: "Maharashtra" },
      });
    });

    await waitFor(() => {
      expect(fakeClient.sendUIEvent).toHaveBeenCalledWith("fields_updated", {
        fields: UNLOCKED_CITY_FIELDS,
      });
    });
    expect(fakeClient.sendText).not.toHaveBeenCalled();

    // Once bot stops speaking, transcript flushes and queued City follow-up sends.
    act(() => {
      handlers.get(RTVIEvent.BotStoppedSpeaking)?.();
    });
    expect(await screen.findByText("Got Maharashtra.")).toBeInTheDocument();
    expect(fakeClient.sendText).toHaveBeenCalledTimes(1);
    expect(fakeClient.sendText).toHaveBeenCalledWith(
      expect.stringContaining("City"),
    );

    // User editing the form triggers fields_updated with schema only (no values).
    act(() => {
      runtimeListeners.forEach((fn) =>
        fn(
          { type: FORM_FIELDS_CHANGED_MESSAGE, fields: UNLOCKED_CITY_FIELDS },
          { tab: { id: 1 } },
        ),
      );
    });
    expect(fakeClient.sendUIEvent).toHaveBeenCalledTimes(2);

    // Stop disconnects call and re-enables text chat.
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(fakeClient.disconnectBot).toHaveBeenCalledTimes(1);
    expect(fakeClient.disconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Your reply")).not.toBeDisabled();

    // Tab switch ends an active call.
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    await screen.findByText("Voice call connected");
    act(() => {
      mock.triggerTabSwitch(2);
    });
    expect(fakeClient.disconnectBot).toHaveBeenCalledTimes(2);

    // Unmount ends an active call.
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Which state?");
    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    await screen.findByText("Voice call connected");
    unmount();
    expect(fakeClient.disconnectBot).toHaveBeenCalledTimes(3);
  });

  it("shows clear voice error when /voice/session fails without breaking text chat", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    vi.stubGlobal("navigator", {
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
        mockJsonResponse({ detail: "VOQALIZE_AGENT_SECRET is missing." }, 503),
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
    fireEvent.click(screen.getByRole("button", { name: "Start call" }));
    expect(
      await screen.findByText("VOQALIZE_AGENT_SECRET is missing."),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "Hello via text" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Got your text reply!")).toBeInTheDocument();
  });

  it("sends Authorization Bearer header and prompts to check key in Options on 401", async () => {
    setupChromeMock({ getFieldsSequence: [INITIAL_FIELDS] });
    const openOptionsPage = vi.fn();
    Object.assign(chrome.runtime, { openOptionsPage });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({ detail: "Invalid or missing access key." }, 401),
      );
    vi.stubGlobal("fetch", fetchSpy);

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    expect(
      await screen.findByText(/check your key in Divine Options/i),
    ).toBeInTheDocument();
    expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer test-access-key",
    );

    fireEvent.click(screen.getByRole("button", { name: "Open options" }));
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
  });
});
