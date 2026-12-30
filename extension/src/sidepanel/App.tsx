import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  FILL_FORM_FIELDS_MESSAGE,
  FORM_FIELDS_CHANGED_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFieldInput,
  type FillFieldResult,
  type FillFormFieldsResponse,
  type FormField,
  type FormFieldsChangedMessage,
  type GetFormFieldsResponse,
} from "../shared/messages";
import {
  InterviewApiError,
  postInterviewTurn,
  postVoiceSession,
  type ChatMessage,
  type CollectedAnswer,
} from "./api";
import {
  MIC_DENIED_MESSAGE,
  getMicrophoneErrorMessage,
  openMicPermissionPage,
  queryMicrophonePermission,
} from "../shared/microphone";
import {
  RTVIEvent,
  createVoiceClient,
  validateSetFieldValuePayload,
  withRealHeaders,
  type BotLLMTextData,
  type TranscriptData,
  type UICommandData,
  type VoiceClientAdapter,
} from "./voiceClient";

type ConsentState = "pending" | "accepted" | "dismissed";
type VoiceConsentState = "pending" | "accepted";
type VoiceCallStatus = "idle" | "connecting" | "connected" | "error";

interface PendingRetry {
  userMessage: string;
  baseHistory: ChatMessage[];
  baseAnswers: CollectedAnswer[];
  baseFields: FormField[];
  isAutoFollowUp: boolean;
  alreadyAutoFollowedUp: boolean;
}

const COMPLETION_MESSAGE =
  "All required fields are filled. Please review and submit the form yourself.";
const MAX_VOICE_CALL_MS = 10 * 60 * 1000;

function openOptionsPage(): void {
  if (typeof chrome !== "undefined" && chrome.runtime?.openOptionsPage) {
    void chrome.runtime.openOptionsPage();
  }
}

function getFieldKey(field: FormField): string {
  return field.id.trim() || field.name.trim();
}

function isAllRequiredAnswered(
  fields: FormField[],
  answers: CollectedAnswer[],
): boolean {
  const requiredFields = fields.filter((f) => f.required);
  if (requiredFields.length === 0) return false;
  const answeredSet = new Set(answers.map((a) => a.field_id));
  return requiredFields.every(
    (f) => f.hasValue || answeredSet.has(getFieldKey(f)),
  );
}

function appendCompletionMessageOnce(history: ChatMessage[]): ChatMessage[] {
  if (history[history.length - 1]?.content === COMPLETION_MESSAGE) {
    return history;
  }
  return [...history, { role: "assistant", content: COMPLETION_MESSAGE }];
}

function findFieldLabel(fields: FormField[], fieldId: string): string {
  const match = fields.find((f) => f.id === fieldId || f.name === fieldId);
  return match?.label || match?.name || match?.id || fieldId;
}

function getNewlyAvailableFields(
  prev: FormField[],
  next: FormField[],
): FormField[] {
  const prevMap = new Map(prev.map((f) => [getFieldKey(f), f]));
  return next.filter((field) => {
    const old = prevMap.get(getFieldKey(field));
    if (!old) return false;
    const becameEnabled = old.disabled && !field.disabled;
    const gotOptions =
      field.type === "select" &&
      old.options.length === 0 &&
      field.options.length > 0;
    return becameEnabled || gotOptions;
  });
}

function hasNewlyAvailableField(
  prev: FormField[],
  next: FormField[],
): boolean {
  return getNewlyAvailableFields(prev, next).length > 0;
}

function formatFillIssue(result: FillFieldResult): FillFieldResult {
  if (result.status === "skipped" && result.reason === "Already has a value") {
    return {
      ...result,
      reason: "Already has a value — edit it directly in the form.",
    };
  }
  return result;
}

function mergeConfirmedAnswers(
  existing: CollectedAnswer[],
  candidates: Array<{ field_id: string; value: string | boolean }>,
  results: FillFieldResult[],
): CollectedAnswer[] {
  const resultMap = new Map(results.map((r) => [r.fieldId, r]));
  const merged = new Map(existing.map((a) => [a.field_id, a.value]));
  for (const candidate of candidates) {
    if (resultMap.get(candidate.field_id)?.status === "filled") {
      merged.set(candidate.field_id, candidate.value);
    }
  }
  return Array.from(merged.entries()).map(([field_id, value]) => ({
    field_id,
    value,
  }));
}

async function queryActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  if (typeof chrome === "undefined" || !chrome.tabs?.query) {
    return undefined;
  }

  if (import.meta.env.MODE === "e2e") {
    const rawId = new URLSearchParams(window.location.search).get(
      "e2eTargetTabId",
    );
    if (rawId !== null) {
      const targetId = Number.parseInt(rawId, 10);
      if (Number.isFinite(targetId)) {
        const allTabs = await chrome.tabs.query({});
        const match = allTabs.find((tab) => tab.id === targetId);
        if (match) return match;
      }
    }
  }

  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  return activeTab;
}

async function queryActiveTabFields(): Promise<{
  fields: FormField[];
  tabId?: number;
  url?: string;
}> {
  if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) {
    return { fields: [] };
  }

  try {
    const activeTab = await queryActiveTab();
    if (activeTab?.id === undefined) return { fields: [] };

    const response = (await chrome.tabs.sendMessage(activeTab.id, {
      type: GET_FORM_FIELDS_MESSAGE,
    })) as GetFormFieldsResponse | undefined;

    return {
      fields: Array.isArray(response?.fields) ? response.fields : [],
      tabId: activeTab.id,
      url: activeTab.url,
    };
  } catch {
    return { fields: [] };
  }
}

async function sendFillRequest(
  entries: FillFieldInput[],
): Promise<FillFieldResult[]> {
  if (
    entries.length === 0 ||
    typeof chrome === "undefined" ||
    !chrome.tabs?.sendMessage
  ) {
    return [];
  }

  try {
    const activeTab = await queryActiveTab();
    if (activeTab?.id === undefined) {
      return entries.map((e) => ({
        fieldId: e.fieldId,
        status: "failed",
        reason: "No active tab",
      }));
    }

    const response = (await chrome.tabs.sendMessage(activeTab.id, {
      type: FILL_FORM_FIELDS_MESSAGE,
      entries,
    })) as FillFormFieldsResponse | undefined;

    return Array.isArray(response?.results) ? response.results : [];
  } catch {
    return entries.map((e) => ({
      fieldId: e.fieldId,
      status: "failed",
      reason: "Could not reach page content script",
    }));
  }
}

export interface AppProps {
  voiceClientFactory?: () => VoiceClientAdapter;
}

export default function App({
  voiceClientFactory = createVoiceClient,
}: AppProps = {}) {
  const [fields, setFields] = useState<FormField[]>([]);
  const [consent, setConsent] = useState<ConsentState>("pending");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [collectedAnswers, setCollectedAnswers] = useState<CollectedAnswer[]>(
    [],
  );
  const [inputValue, setInputValue] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);
  const [pendingRetry, setPendingRetry] = useState<PendingRetry | null>(null);
  const [fillIssues, setFillIssues] = useState<FillFieldResult[]>([]);

  const [voiceConsent, setVoiceConsent] =
    useState<VoiceConsentState>("pending");
  const [showVoiceConsent, setShowVoiceConsent] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceCallStatus>("idle");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceErrorStatus, setVoiceErrorStatus] = useState<number | undefined>(
    undefined,
  );
  const [interimTranscript, setInterimTranscript] = useState("");

  const activeTabIdRef = useRef<number | undefined>(undefined);
  const activeTabUrlRef = useRef<string | undefined>(undefined);
  const sessionRef = useRef(0);

  const fieldsRef = useRef<FormField[]>([]);
  const answersRef = useRef<CollectedAnswer[]>([]);
  const voiceClientRef = useRef<VoiceClientAdapter | null>(null);
  const voiceReadyRef = useRef(false);
  const botSpeakingRef = useRef(false);
  const botBufferRef = useRef("");
  const pendingFollowUpPromptRef = useRef<string | null>(null);
  const nudgedFieldsRef = useRef<Set<string>>(new Set());
  const voiceCleanupHealthRef = useRef<(() => void) | null>(null);
  const voiceMaxDurationTimerRef = useRef<number | null>(null);
  const voiceAttemptRef = useRef(0);

  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);

  useEffect(() => {
    answersRef.current = collectedAnswers;
  }, [collectedAnswers]);

  const flushBotBuffer = useCallback(() => {
    const text = botBufferRef.current.trim();
    botBufferRef.current = "";
    if (!text) return;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === "assistant" && last.content === text) {
        return prev;
      }
      return [...prev, { role: "assistant", content: text }];
    });
  }, []);

  const stopVoiceCall = useCallback((nextStatus: VoiceCallStatus = "idle") => {
    voiceAttemptRef.current += 1;
    voiceReadyRef.current = false;
    botSpeakingRef.current = false;
    botBufferRef.current = "";
    pendingFollowUpPromptRef.current = null;
    nudgedFieldsRef.current.clear();

    if (voiceCleanupHealthRef.current) {
      voiceCleanupHealthRef.current();
      voiceCleanupHealthRef.current = null;
    }

    if (voiceMaxDurationTimerRef.current !== null) {
      window.clearTimeout(voiceMaxDurationTimerRef.current);
      voiceMaxDurationTimerRef.current = null;
    }

    const client = voiceClientRef.current;
    voiceClientRef.current = null;
    if (client) {
      try {
        client.disconnectBot();
      } catch {
        // Ignore errors when disconnecting an already-closed call.
      }
      void client.disconnect().catch(() => {});
    }

    setInterimTranscript("");
    setVoiceStatus(nextStatus);
  }, []);

  const resetConversation = useCallback(() => {
    stopVoiceCall("idle");
    sessionRef.current += 1;
    setConsent("pending");
    setShowVoiceConsent(false);
    setMessages([]);
    setCollectedAnswers([]);
    setInputValue("");
    setIsLoading(false);
    setErrorMessage(null);
    setErrorStatus(undefined);
    setPendingRetry(null);
    setFillIssues([]);
    setVoiceError(null);
    setVoiceErrorStatus(undefined);
  }, [stopVoiceCall]);

  const refreshFields = useCallback(async () => {
    const { fields: nextFields, tabId, url } = await queryActiveTabFields();
    activeTabIdRef.current = tabId;
    activeTabUrlRef.current = url;
    fieldsRef.current = nextFields;
    setFields(nextFields);
    return nextFields;
  }, []);

  const maybeSendVoiceFollowUp = useCallback(
    (client: VoiceClientAdapter) => {
      const prompt = pendingFollowUpPromptRef.current;
      if (!prompt || !voiceReadyRef.current || botSpeakingRef.current) return;
      pendingFollowUpPromptRef.current = null;
      void client.sendText(prompt).catch(() => {});
    },
    [],
  );

  const handleVoiceUICommand = useCallback(
    async (
      client: VoiceClientAdapter,
      attemptId: number,
      data: UICommandData,
    ) => {
      if (data.command !== "set_field_value") return;
      const validated = validateSetFieldValuePayload(
        data.payload,
        fieldsRef.current,
      );
      if (!validated) return;

      const prevFields = fieldsRef.current;
      const results = await sendFillRequest([validated]);
      if (attemptId !== voiceAttemptRef.current) return;

      const issues = results
        .filter((r) => r.status !== "filled")
        .map(formatFillIssue);
      setFillIssues(issues);

      const nextAnswers = mergeConfirmedAnswers(
        answersRef.current,
        [{ field_id: validated.fieldId, value: validated.value }],
        results,
      );
      answersRef.current = nextAnswers;
      setCollectedAnswers(nextAnswers);

      const rescanned = await queryActiveTabFields();
      if (attemptId !== voiceAttemptRef.current) return;
      const nextFields =
        rescanned.fields.length > 0 ? rescanned.fields : prevFields;
      fieldsRef.current = nextFields;
      setFields(nextFields);

      if (voiceReadyRef.current) {
        try {
          client.sendUIEvent("fields_updated", { fields: nextFields });
        } catch {
          // Ignore send errors if transport closed concurrently.
        }
      }

      if (isAllRequiredAnswered(nextFields, nextAnswers)) {
        setMessages((prev) => appendCompletionMessageOnce(prev));
        return;
      }

      const newlyUnlocked = getNewlyAvailableFields(prevFields, nextFields).filter(
        (field) => {
          const key = getFieldKey(field);
          return !field.hasValue && !nudgedFieldsRef.current.has(key);
        },
      );
      if (newlyUnlocked.length > 0) {
        const nextField = newlyUnlocked[0];
        nudgedFieldsRef.current.add(getFieldKey(nextField));
        const label = nextField.label || nextField.name || nextField.id;
        pendingFollowUpPromptRef.current = `The options for ${label} are now available. Please ask me for my ${label}.`;
        maybeSendVoiceFollowUp(client);
      }
    },
    [maybeSendVoiceFollowUp],
  );

  const startVoiceCall = useCallback(async () => {
    setVoiceError(null);
    setShowVoiceConsent(false);

    const permission = await queryMicrophonePermission();
    if (permission !== "granted") {
      if (permission === "denied") {
        setVoiceError(MIC_DENIED_MESSAGE);
      }
      openMicPermissionPage();
      return;
    }

    const attemptId = ++voiceAttemptRef.current;
    setVoiceStatus("connecting");
    setInterimTranscript("");

    try {
      const scan = await queryActiveTabFields();
      if (attemptId !== voiceAttemptRef.current) return;
      const startFields =
        scan.fields.length > 0 ? scan.fields : fieldsRef.current;
      fieldsRef.current = startFields;
      setFields(startFields);

      const sessionParams = await postVoiceSession(startFields);
      if (attemptId !== voiceAttemptRef.current) return;

      const client = voiceClientFactory();
      voiceClientRef.current = client;

      const onBotReady = () => {
        if (attemptId !== voiceAttemptRef.current) return;
        voiceReadyRef.current = true;
        setVoiceStatus("connected");
      };

      const onUserTranscript = (raw: unknown) => {
        if (attemptId !== voiceAttemptRef.current) return;
        const data = raw as TranscriptData | undefined;
        if (!data || typeof data.text !== "string") return;
        if (data.final) {
          setInterimTranscript("");
          const trimmed = data.text.trim();
          if (trimmed) {
            setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
          }
        } else {
          setInterimTranscript(data.text);
        }
      };

      const onBotTranscript = (raw: unknown) => {
        if (attemptId !== voiceAttemptRef.current) return;
        const data = raw as BotLLMTextData | undefined;
        if (!data || typeof data.text !== "string") return;
        botBufferRef.current += data.text;
      };

      const onBotStartedSpeaking = () => {
        if (attemptId !== voiceAttemptRef.current) return;
        botSpeakingRef.current = true;
      };

      const onBotStoppedSpeaking = () => {
        if (attemptId !== voiceAttemptRef.current) return;
        botSpeakingRef.current = false;
        flushBotBuffer();
        maybeSendVoiceFollowUp(client);
      };

      const onUICommand = (raw: unknown) => {
        if (attemptId !== voiceAttemptRef.current) return;
        const data = raw as UICommandData | undefined;
        if (!data || typeof data.command !== "string") return;
        void handleVoiceUICommand(client, attemptId, data);
      };

      const onDisconnected = () => {
        if (attemptId !== voiceAttemptRef.current) return;
        flushBotBuffer();
        stopVoiceCall("idle");
      };

      const onError = () => {
        if (attemptId !== voiceAttemptRef.current) return;
        setVoiceError("Voice call encountered an error. Please try again.");
      };

      client.on(RTVIEvent.BotReady, onBotReady);
      client.on(RTVIEvent.UserTranscript, onUserTranscript);
      client.on(RTVIEvent.BotTranscript, onBotTranscript);
      client.on(RTVIEvent.BotStartedSpeaking, onBotStartedSpeaking);
      client.on(RTVIEvent.BotStoppedSpeaking, onBotStoppedSpeaking);
      client.on(RTVIEvent.UICommand, onUICommand);
      client.on(RTVIEvent.Disconnected, onDisconnected);
      client.on(RTVIEvent.Error, onError);

      if (client.onCallHealthChanged) {
        voiceCleanupHealthRef.current = client.onCallHealthChanged(
          ({ mic }) => {
            if (attemptId !== voiceAttemptRef.current) return;
            if (mic?.state === "failed") {
              setVoiceError(
                mic.problem === "denied"
                  ? MIC_DENIED_MESSAGE
                  : "Microphone problem detected. Check your microphone and try again.",
              );
            }
          },
        );
      }

      await client.connect(withRealHeaders(sessionParams));
      if (attemptId !== voiceAttemptRef.current) {
        client.disconnectBot();
        void client.disconnect().catch(() => {});
        return;
      }
      voiceReadyRef.current = true;
      setVoiceStatus("connected");
      voiceMaxDurationTimerRef.current = window.setTimeout(() => {
        if (attemptId !== voiceAttemptRef.current) return;
        stopVoiceCall("idle");
        setVoiceError("Maximum voice call duration reached.");
      }, MAX_VOICE_CALL_MS);
    } catch (err) {
      if (attemptId !== voiceAttemptRef.current) return;
      stopVoiceCall("error");
      if (err instanceof InterviewApiError) {
        setVoiceError(err.message);
        setVoiceErrorStatus(err.status);
      } else if (err instanceof DOMException) {
        setVoiceError(getMicrophoneErrorMessage(err).message);
        setVoiceErrorStatus(undefined);
      } else {
        setVoiceError("Could not start the voice call. Please try again.");
        setVoiceErrorStatus(undefined);
      }
    }
  }, [
    flushBotBuffer,
    handleVoiceUICommand,
    maybeSendVoiceFollowUp,
    stopVoiceCall,
    voiceClientFactory,
  ]);

  const handleVoiceButtonClick = useCallback(() => {
    if (voiceStatus === "connecting" || voiceStatus === "connected") {
      stopVoiceCall("idle");
      return;
    }
    setVoiceError(null);
    if (voiceConsent !== "accepted") {
      setShowVoiceConsent(true);
      return;
    }
    void startVoiceCall();
  }, [startVoiceCall, stopVoiceCall, voiceConsent, voiceStatus]);

  const handleAcceptVoiceConsent = useCallback(() => {
    setVoiceConsent("accepted");
    void startVoiceCall();
  }, [startVoiceCall]);

  const runTurn = useCallback(async (initialParams: PendingRetry) => {
    const currentSession = sessionRef.current;
    setIsLoading(true);
    setErrorMessage(null);
    setPendingRetry(null);

    const beforeTurnScan = await queryActiveTabFields();
    if (sessionRef.current !== currentSession) return;
    const initialTurnFields =
      beforeTurnScan.fields.length > 0
        ? beforeTurnScan.fields
        : initialParams.baseFields;
    if (beforeTurnScan.fields.length > 0) {
      setFields(initialTurnFields);
    }

    if (
      initialParams.userMessage.trim() === "" &&
      isAllRequiredAnswered(initialTurnFields, initialParams.baseAnswers)
    ) {
      setMessages((prev) => appendCompletionMessageOnce(prev));
      setIsLoading(false);
      return;
    }

    let params: PendingRetry | null = {
      ...initialParams,
      baseFields: initialTurnFields,
    };
    try {
      while (params !== null) {
        const currentScan = params.isAutoFollowUp
          ? await queryActiveTabFields()
          : { fields: params.baseFields };
        if (sessionRef.current !== currentSession) return;
        const turnFields =
          currentScan.fields.length > 0
            ? currentScan.fields
            : params.baseFields;
        if (params.isAutoFollowUp && currentScan.fields.length > 0) {
          setFields(turnFields);
        }

        if (
          params.userMessage.trim() === "" &&
          isAllRequiredAnswered(turnFields, params.baseAnswers)
        ) {
          setMessages((prev) => appendCompletionMessageOnce(prev));
          break;
        }

        const wasDone = isAllRequiredAnswered(turnFields, params.baseAnswers);

        const reply = await postInterviewTurn({
          fields: turnFields,
          answers: params.baseAnswers,
          history: params.baseHistory,
          user_message: params.userMessage,
        });

        if (sessionRef.current !== currentSession) return;

        let nextAnswers: CollectedAnswer[] = params.baseAnswers;
        let nextFields: FormField[] = turnFields;
        let newIssues: FillFieldResult[] = [];

        if (reply.answers.length > 0) {
          const fillEntries: FillFieldInput[] = reply.answers.map((ans) => ({
            fieldId: ans.field_id,
            value: ans.value,
          }));
          const results = await sendFillRequest(fillEntries);
          if (sessionRef.current !== currentSession) return;

          newIssues = results
            .filter((r) => r.status !== "filled")
            .map(formatFillIssue);
          nextAnswers = mergeConfirmedAnswers(
            params.baseAnswers,
            reply.answers,
            results,
          );
          const rescanned = await queryActiveTabFields();
          if (sessionRef.current !== currentSession) return;
          nextFields =
            rescanned.fields.length > 0 ? rescanned.fields : nextFields;
        }

        const nextHistory: ChatMessage[] = [
          ...params.baseHistory,
          ...(params.userMessage
            ? [{ role: "user" as const, content: params.userMessage }]
            : []),
          { role: "assistant" as const, content: reply.assistant_message },
        ];

        const allRequiredAnswered = isAllRequiredAnswered(
          nextFields,
          nextAnswers,
        );
        const finalHistory =
          allRequiredAnswered && !wasDone
            ? appendCompletionMessageOnce(nextHistory)
            : nextHistory;

        setFields(nextFields);
        setCollectedAnswers(nextAnswers);
        setFillIssues(newIssues);
        setMessages(finalHistory);

        if (
          !params.isAutoFollowUp &&
          !params.alreadyAutoFollowedUp &&
          !allRequiredAnswered &&
          hasNewlyAvailableField(turnFields, nextFields)
        ) {
          params = {
            userMessage: "",
            baseHistory: finalHistory,
            baseAnswers: nextAnswers,
            baseFields: nextFields,
            isAutoFollowUp: true,
            alreadyAutoFollowedUp: true,
          };
        } else {
          params = null;
        }
      }
    } catch (err) {
      if (sessionRef.current !== currentSession) return;
      const message =
        err instanceof InterviewApiError
          ? err.message
          : "Something went wrong. Please retry.";
      setErrorMessage(message);
      setErrorStatus(err instanceof InterviewApiError ? err.status : undefined);
      setPendingRetry(params);
    } finally {
      if (sessionRef.current === currentSession) {
        setIsLoading(false);
      }
    }
  }, []);

  const handleRescan = useCallback(async () => {
    resetConversation();
    await refreshFields();
  }, [refreshFields, resetConversation]);

  const handleAccept = useCallback(() => {
    setConsent("accepted");
    void runTurn({
      userMessage: "",
      baseHistory: [],
      baseAnswers: [],
      baseFields: fields,
      isAutoFollowUp: false,
      alreadyAutoFollowedUp: false,
    });
  }, [fields, runTurn]);

  const handleDismiss = useCallback(() => {
    setConsent("dismissed");
  }, []);

  const isCallActive =
    voiceStatus === "connecting" || voiceStatus === "connected";

  const handleSend = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const trimmed = inputValue.trim();
      if (!trimmed || isLoading || isCallActive) return;

      const baseHistory = messages;
      setInputValue("");
      setMessages([...baseHistory, { role: "user", content: trimmed }]);

      void runTurn({
        userMessage: trimmed,
        baseHistory,
        baseAnswers: collectedAnswers,
        baseFields: fields,
        isAutoFollowUp: false,
        alreadyAutoFollowedUp: false,
      });
    },
    [
      collectedAnswers,
      fields,
      inputValue,
      isCallActive,
      isLoading,
      messages,
      runTurn,
    ],
  );

  const handleRetry = useCallback(() => {
    if (!pendingRetry || isLoading || isCallActive) return;
    void runTurn(pendingRetry);
  }, [isCallActive, isLoading, pendingRetry, runTurn]);

  useEffect(() => {
    const handlePageHide = () => {
      stopVoiceCall("idle");
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      stopVoiceCall("idle");
    };
  }, [stopVoiceCall]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;

    const handleRuntimeMessage = (
      message: Partial<FormFieldsChangedMessage> | undefined,
      sender: chrome.runtime.MessageSender,
    ) => {
      if (message?.type !== FORM_FIELDS_CHANGED_MESSAGE) return;
      if (!Array.isArray(message.fields)) return;
      if (
        activeTabIdRef.current !== undefined &&
        sender.tab?.id !== undefined &&
        sender.tab.id !== activeTabIdRef.current
      ) {
        return;
      }

      fieldsRef.current = message.fields;
      setFields(message.fields);

      if (voiceClientRef.current && voiceReadyRef.current) {
        try {
          voiceClientRef.current.sendUIEvent("fields_updated", {
            fields: message.fields,
          });
        } catch {
          // Ignore send errors if transport closed concurrently.
        }
      }
    };

    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    return () => {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void queryActiveTabFields().then(({ fields: nextFields, tabId, url }) => {
      if (!cancelled) {
        activeTabIdRef.current = tabId;
        activeTabUrlRef.current = url;
        fieldsRef.current = nextFields;
        setFields(nextFields);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.tabs) return;

    const handleActivated = (activeInfo: { tabId: number }) => {
      if (import.meta.env.MODE === "e2e") {
        const rawId = new URLSearchParams(window.location.search).get(
          "e2eTargetTabId",
        );
        if (rawId !== null) return;
      }
      if (activeInfo.tabId !== activeTabIdRef.current) {
        resetConversation();
        void refreshFields();
      }
    };

    const handleUpdated = (
      tabId: number,
      changeInfo: { status?: string; url?: string },
    ) => {
      if (tabId !== activeTabIdRef.current) return;
      const urlChanged =
        typeof changeInfo.url === "string" &&
        changeInfo.url !== activeTabUrlRef.current;
      const reloaded = changeInfo.status === "loading";
      if (urlChanged || reloaded) {
        resetConversation();
        if (changeInfo.status === "complete" || urlChanged) {
          void refreshFields();
        }
      } else if (changeInfo.status === "complete") {
        void refreshFields();
      }
    };

    chrome.tabs.onActivated?.addListener(handleActivated);
    chrome.tabs.onUpdated?.addListener(handleUpdated);
    return () => {
      chrome.tabs.onActivated?.removeListener(handleActivated);
      chrome.tabs.onUpdated?.removeListener(handleUpdated);
    };
  }, [refreshFields, resetConversation]);

  const requiredFields = fields.filter((f) => f.required);
  const answeredIds = new Set(collectedAnswers.map((a) => a.field_id));
  const answeredRequiredCount = requiredFields.filter(
    (f) => f.hasValue || answeredIds.has(getFieldKey(f)),
  ).length;

  return (
    <main className="panel">
      <header className="panel-header">
        <div className="header-row">
          <h1 className="title">Divine</h1>
          <button type="button" className="rescan-btn" onClick={handleRescan}>
            Rescan
          </button>
        </div>
        <p className="tagline">Stop filling forms. Start having conversations.</p>
      </header>

      {fields.length === 0 ? (
        <section className="status" aria-live="polite">
          <p>No form detected</p>
        </section>
      ) : (
        <>
          {consent === "pending" && (
            <section className="status consent-card" aria-live="polite">
              <p className="consent-title">
                Hey! Want help filling out this form?
              </p>
              <p className="consent-note">
                If you accept, field labels and your answers will be sent to our
                backend and Groq.
              </p>
              <div className="consent-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={handleAccept}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleDismiss}
                >
                  Dismiss
                </button>
              </div>
            </section>
          )}

          {consent === "dismissed" && (
            <section className="status" aria-live="polite">
              <p>Form assistant dismissed for this page.</p>
            </section>
          )}

          {consent === "accepted" && (
            <section className="status chat-card">
              <div className="progress-row">
                <span className="progress-label">
                  {answeredRequiredCount} of {requiredFields.length} required
                  fields answered
                </span>
                <div className="progress-track" aria-hidden="true">
                  <div
                    className="progress-bar"
                    style={{
                      width:
                        requiredFields.length > 0
                          ? `${(answeredRequiredCount / requiredFields.length) * 100}%`
                          : "0%",
                    }}
                  />
                </div>
              </div>

              <div className="messages" aria-live="polite">
                {messages.map((msg, index) => (
                  <div
                    key={`${msg.role}-${index}`}
                    className={`message message-${msg.role}`}
                  >
                    {msg.content}
                  </div>
                ))}
                {interimTranscript && (
                  <div className="message message-interim">
                    {interimTranscript}
                  </div>
                )}
                {isLoading && (
                  <div className="message message-loading">Thinking...</div>
                )}
              </div>

              {fillIssues.length > 0 && (
                <ul className="issues-list" aria-label="Fill issues">
                  {fillIssues.map((issue) => (
                    <li key={issue.fieldId} className="issue-item">
                      <span className="field-label">
                        {findFieldLabel(fields, issue.fieldId)}
                        {issue.reason ? ` — ${issue.reason}` : ""}
                      </span>
                      <span className={`badge badge-${issue.status}`}>
                        {issue.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {errorMessage && (
                <div className="error-banner" role="alert">
                  <span>{errorMessage}</span>
                  {errorStatus === 401 ? (
                    <button
                      type="button"
                      className="retry-btn"
                      onClick={openOptionsPage}
                    >
                      Open options
                    </button>
                  ) : (
                    pendingRetry && (
                      <button
                        type="button"
                        className="retry-btn"
                        onClick={handleRetry}
                        disabled={isLoading || isCallActive}
                      >
                        Retry
                      </button>
                    )
                  )}
                </div>
              )}

              {voiceError && (
                <div className="error-banner" role="alert">
                  <span>{voiceError}</span>
                  {voiceErrorStatus === 401 && (
                    <button
                      type="button"
                      className="retry-btn"
                      onClick={openOptionsPage}
                    >
                      Open options
                    </button>
                  )}
                </div>
              )}

              {showVoiceConsent && !isCallActive && (
                <div className="voice-consent-panel" role="dialog" aria-label="Voice consent">
                  <p className="consent-note">
                    Starting a voice call sends your audio to Voqalize, and what
                    you say is processed by Groq. Session recording is turned
                    off.
                  </p>
                  <div className="consent-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={handleAcceptVoiceConsent}
                    >
                      Start call
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setShowVoiceConsent(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {isCallActive && (
                <div className="voice-status-bar" aria-live="polite">
                  <span className="voice-status-label">
                    {voiceStatus === "connecting"
                      ? "Connecting voice call..."
                      : "Voice call connected"}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => stopVoiceCall("idle")}
                  >
                    Stop
                  </button>
                </div>
              )}

              <form className="chat-input-row" onSubmit={handleSend}>
                <input
                  type="text"
                  className="chat-input"
                  aria-label="Your reply"
                  placeholder={
                    isCallActive
                      ? "Voice call active..."
                      : "Type your answer..."
                  }
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  disabled={isLoading || isCallActive}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleVoiceButtonClick}
                  disabled={isLoading || isCallActive}
                >
                  Voice
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isLoading || isCallActive || !inputValue.trim()}
                >
                  Send
                </button>
              </form>
            </section>
          )}

          <section className="status fields-section">
            <p className="count">
              {fields.length} {fields.length === 1 ? "field" : "fields"} detected
            </p>
            <ul className="field-list">
              {fields.map((field, index) => {
                const answered =
                  field.hasValue || answeredIds.has(getFieldKey(field));
                return (
                  <li
                    key={`${field.name || field.id || "field"}-${index}`}
                    className="field-item"
                  >
                    <span className="field-label">
                      {field.label || field.name || field.id || "(unlabeled)"}
                    </span>
                    <span className="field-meta">
                      <span className="badge">{field.type}</span>
                      <span
                        className={
                          answered
                            ? "badge badge-filled"
                            : field.required
                              ? "badge badge-required"
                              : "badge"
                        }
                      >
                        {answered
                          ? "Filled"
                          : field.required
                            ? "Required"
                            : "Optional"}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <details className="raw-json">
              <summary>Raw JSON</summary>
              <pre>
                <code>{JSON.stringify(fields, null, 2)}</code>
              </pre>
            </details>
          </section>
        </>
      )}
    </main>
  );
}
