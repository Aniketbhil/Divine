import { useCallback, useEffect, useState } from "react";
import {
  FILL_FORM_FIELDS_MESSAGE,
  GET_FORM_FIELDS_MESSAGE,
  type FillFieldInput,
  type FillFieldResult,
  type FillFormFieldsResponse,
  type FormField,
  type GetFormFieldsResponse,
} from "../shared/messages";

// Hardcoded test data for the local university admission form.
// Intentionally omits the required "address" field to surface missing required fields.
const TEST_ADMISSION_DATA: FillFieldInput[] = [
  { fieldId: "full-name", value: "Aarav Sharma" },
  { fieldId: "email", value: "aarav.sharma@example.edu" },
  { fieldId: "phone", value: "9876543210" },
  { fieldId: "dob", value: "2005-04-15" },
  { fieldId: "gender", value: "Male" },
  { fieldId: "state", value: "Maharashtra" },
  { fieldId: "city", value: "Pune" },
  { fieldId: "postal-code", value: "411001" },
  { fieldId: "course", value: "B.Tech Computer Science" },
  { fieldId: "hostel-required", value: true },
];

async function queryActiveTabId(): Promise<number | undefined> {
  if (typeof chrome === "undefined" || !chrome.tabs?.query) {
    return undefined;
  }
  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  return activeTab?.id;
}

async function queryActiveTabFields(): Promise<FormField[]> {
  if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) {
    return [];
  }

  try {
    const tabId = await queryActiveTabId();
    if (tabId === undefined) return [];

    const response = (await chrome.tabs.sendMessage(tabId, {
      type: GET_FORM_FIELDS_MESSAGE,
    })) as GetFormFieldsResponse | undefined;

    return Array.isArray(response?.fields) ? response.fields : [];
  } catch {
    return [];
  }
}

async function sendFillRequest(
  entries: FillFieldInput[],
): Promise<FillFieldResult[]> {
  if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) {
    return [];
  }

  try {
    const tabId = await queryActiveTabId();
    if (tabId === undefined) return [];

    const response = (await chrome.tabs.sendMessage(tabId, {
      type: FILL_FORM_FIELDS_MESSAGE,
      entries,
    })) as FillFormFieldsResponse | undefined;

    return Array.isArray(response?.results) ? response.results : [];
  } catch {
    return [];
  }
}

function findFieldLabel(fields: FormField[], fieldId: string): string {
  const match = fields.find((f) => f.id === fieldId || f.name === fieldId);
  return match?.label || match?.name || match?.id || fieldId;
}

export default function App() {
  const [fields, setFields] = useState<FormField[]>([]);
  const [fillResults, setFillResults] = useState<FillFieldResult[] | null>(null);
  const [missingRequired, setMissingRequired] = useState<FormField[]>([]);
  const [isFilling, setIsFilling] = useState(false);

  const handleRescan = useCallback(async () => {
    const nextFields = await queryActiveTabFields();
    setFields(nextFields);
    setFillResults(null);
    setMissingRequired([]);
  }, []);

  const handleFillTestData = useCallback(async () => {
    setIsFilling(true);
    try {
      const providedKeys = new Set(TEST_ADMISSION_DATA.map((entry) => entry.fieldId));
      const missing = fields.filter(
        (field) =>
          field.required &&
          !providedKeys.has(field.id) &&
          !providedKeys.has(field.name),
      );
      const results = await sendFillRequest(TEST_ADMISSION_DATA);
      setMissingRequired(missing);
      setFillResults(results);
    } finally {
      setIsFilling(false);
    }
  }, [fields]);

  useEffect(() => {
    let cancelled = false;
    void queryActiveTabFields().then((nextFields) => {
      if (!cancelled) {
        setFields(nextFields);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="panel">
      <header className="panel-header">
        <div className="header-row">
          <h1 className="title">Divine</h1>
          <div className="header-actions">
            <button
              type="button"
              className="fill-btn"
              onClick={handleFillTestData}
              disabled={fields.length === 0 || isFilling}
            >
              {isFilling ? "Filling..." : "Fill test data"}
            </button>
            <button type="button" className="rescan-btn" onClick={handleRescan}>
              Rescan
            </button>
          </div>
        </div>
        <p className="tagline">Stop filling forms. Start having conversations.</p>
      </header>

      <section className="status" aria-live="polite">
        {fields.length === 0 ? (
          <p>No form detected</p>
        ) : (
          <>
            <p className="count">
              {fields.length} {fields.length === 1 ? "field" : "fields"} detected
            </p>
            <ul className="field-list">
              {fields.map((field, index) => (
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
                        field.required ? "badge badge-required" : "badge"
                      }
                    >
                      {field.required ? "Required" : "Optional"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <details className="raw-json">
              <summary>Raw JSON</summary>
              <pre>
                <code>{JSON.stringify(fields, null, 2)}</code>
              </pre>
            </details>
          </>
        )}
      </section>

      {fillResults !== null && (
        <section className="status results-section" aria-live="polite">
          <p className="count">Fill results</p>
          <ul className="field-list">
            {fillResults.map((result) => (
              <li key={result.fieldId} className="field-item">
                <div className="result-text">
                  <span className="field-label">
                    {findFieldLabel(fields, result.fieldId)}
                  </span>
                  {result.reason && (
                    <span className="result-reason">{result.reason}</span>
                  )}
                </div>
                <span className={`badge badge-${result.status}`}>
                  {result.status}
                </span>
              </li>
            ))}
            {missingRequired.map((field, index) => (
              <li
                key={`missing-${field.name || field.id || index}`}
                className="field-item"
              >
                <div className="result-text">
                  <span className="field-label">
                    {field.label || field.name || field.id || "(unlabeled)"}
                  </span>
                  <span className="result-reason">Not provided in test data</span>
                </div>
                <span className="badge badge-missing">missing</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
