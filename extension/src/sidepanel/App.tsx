import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  FILL_FORM_FIELDS_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFieldInput,
  type FillFieldResult,
  type FillFormFieldsResponse,
  type FormField,
  type GetFormFieldsResponse,
} from "../shared/messages";
import {
  InterviewApiError,
  postInterviewTurn,
  type ChatMessage,
  type CollectedAnswer,
} from "./api";
import {
  MIC_DENIED_MESSAGE,
  getMicrophoneErrorMessage,
  openMicPermissionPage,
  queryMicrophonePermission,
  stopMediaStream,
} from "../shared/microphone";

type ConsentState = "pending" | "accepted" | "dismissed";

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

function hasNewlyAvailableField(
  prev: FormField[],
  next: FormField[],
): boolean {
  const prevMap = new Map(prev.map((f) => [getFieldKey(f), f]));
  return next.some((field) => {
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

export default function App() {
  const [fields, setFields] = useState<FormField[]>([]);
  const [consent, setConsent] = useState<ConsentState>("pending");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [collectedAnswers, setCollectedAnswers] = useState<CollectedAnswer[]>(
    [],
  );
  const [inputValue, setInputValue] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingRetry, setPendingRetry] = useState<PendingRetry | null>(null);
  const [fillIssues, setFillIssues] = useState<FillFieldResult[]>([]);
  const [isMicActive, setIsMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const activeTabIdRef = useRef<number | undefined>(undefined);
  const activeTabUrlRef = useRef<string | undefined>(undefined);
  const sessionRef = useRef(0);
  const micAttemptRef = useRef(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micFrameRef = useRef<number | null>(null);

  const stopMic = useCallback(() => {
    micAttemptRef.current += 1;
    if (micFrameRef.current !== null) {
      window.cancelAnimationFrame(micFrameRef.current);
      micFrameRef.current = null;
    }
    if (micSourceRef.current) {
      try {
        micSourceRef.current.disconnect();
      } catch {
        // Ignore disconnect errors on already-closed nodes.
      }
      micSourceRef.current = null;
    }
    if (micStreamRef.current) {
      stopMediaStream(micStreamRef.current);
      micStreamRef.current = null;
    }
    if (micAudioCtxRef.current) {
      void micAudioCtxRef.current.close().catch(() => {});
      micAudioCtxRef.current = null;
    }
    setIsMicActive(false);
    setMicLevel(0);
  }, []);

  const resetConversation = useCallback(() => {
    stopMic();
    sessionRef.current += 1;
    setConsent("pending");
    setMessages([]);
    setCollectedAnswers([]);
    setInputValue("");
    setIsLoading(false);
    setErrorMessage(null);
    setPendingRetry(null);
    setFillIssues([]);
    setMicError(null);
  }, [stopMic]);

  const refreshFields = useCallback(async () => {
    const { fields: nextFields, tabId, url } = await queryActiveTabFields();
    activeTabIdRef.current = tabId;
    activeTabUrlRef.current = url;
    setFields(nextFields);
    return nextFields;
  }, []);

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
            .map((r) =>
              r.status === "skipped" && r.reason === "Already has a value"
                ? {
                    ...r,
                    reason:
                      "Already has a value — edit it directly in the form.",
                  }
                : r,
            );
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

  const handleSend = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const trimmed = inputValue.trim();
      if (!trimmed || isLoading) return;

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
    [collectedAnswers, fields, inputValue, isLoading, messages, runTurn],
  );

  const handleRetry = useCallback(() => {
    if (!pendingRetry || isLoading) return;
    void runTurn(pendingRetry);
  }, [isLoading, pendingRetry, runTurn]);

  const handleVoiceClick = useCallback(async () => {
    if (isMicActive) {
      stopMic();
      return;
    }

    setMicError(null);
    const permission = await queryMicrophonePermission();
    if (permission !== "granted") {
      if (permission === "denied") {
        setMicError(MIC_DENIED_MESSAGE);
      }
      openMicPermissionPage();
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setMicError("Microphone access is not supported in this browser.");
      return;
    }

    const attemptId = ++micAttemptRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (attemptId !== micAttemptRef.current) {
        stopMediaStream(stream);
        return;
      }

      micStreamRef.current = stream;
      setIsMicActive(true);
      setMicLevel(0);

      if (typeof AudioContext === "function") {
        const audioCtx = new AudioContext();
        micAudioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        micSourceRef.current = source;
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);

        const samples = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (!micStreamRef.current || attemptId !== micAttemptRef.current) {
            return;
          }
          analyser.getByteTimeDomainData(samples);
          let sumSquares = 0;
          for (let i = 0; i < samples.length; i += 1) {
            const centered = (samples[i] - 128) / 128;
            sumSquares += centered * centered;
          }
          const rms = Math.sqrt(sumSquares / samples.length);
          const percent = Math.min(100, Math.round(rms * 200));
          setMicLevel(percent);
          micFrameRef.current = window.requestAnimationFrame(tick);
        };
        micFrameRef.current = window.requestAnimationFrame(tick);
      }
    } catch (err) {
      stopMic();
      setMicError(getMicrophoneErrorMessage(err).message);
    }
  }, [isMicActive, stopMic]);

  useEffect(() => {
    const handlePageHide = () => {
      stopMic();
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      stopMic();
    };
  }, [stopMic]);

  useEffect(() => {
    let cancelled = false;
    void queryActiveTabFields().then(({ fields: nextFields, tabId, url }) => {
      if (!cancelled) {
        activeTabIdRef.current = tabId;
        activeTabUrlRef.current = url;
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
                  {pendingRetry && (
                    <button
                      type="button"
                      className="retry-btn"
                      onClick={handleRetry}
                      disabled={isLoading}
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}

              {micError && (
                <div className="error-banner" role="alert">
                  <span>{micError}</span>
                </div>
              )}

              {isMicActive && (
                <div className="mic-test-panel" aria-live="polite">
                  <div className="mic-meter-row">
                    <span className="mic-status-label">Mic test active</span>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={stopMic}
                    >
                      Stop
                    </button>
                  </div>
                  <div
                    className="mic-meter-track"
                    role="meter"
                    aria-label="Microphone input level"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={micLevel}
                  >
                    <div
                      className="mic-meter-fill"
                      style={{ width: `${micLevel}%` }}
                    />
                  </div>
                  <p className="mic-note">
                    Local level meter only — no audio is recorded or sent.
                  </p>
                </div>
              )}

              <form className="chat-input-row" onSubmit={handleSend}>
                <input
                  type="text"
                  className="chat-input"
                  aria-label="Your reply"
                  placeholder="Type your answer..."
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  disabled={isLoading}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleVoiceClick}
                  disabled={isMicActive}
                >
                  Voice
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isLoading || !inputValue.trim()}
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
