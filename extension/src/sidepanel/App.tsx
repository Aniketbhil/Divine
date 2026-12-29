import { useCallback, useEffect, useState } from "react";
import {
  GET_FORM_FIELDS_MESSAGE,
  type FormField,
  type GetFormFieldsResponse,
} from "../shared/messages";

async function queryActiveTabFields(): Promise<FormField[]> {
  if (
    typeof chrome === "undefined" ||
    !chrome.tabs?.query ||
    !chrome.tabs?.sendMessage
  ) {
    return [];
  }

  try {
    const [activeTab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (activeTab?.id === undefined) return [];

    const response = (await chrome.tabs.sendMessage(activeTab.id, {
      type: GET_FORM_FIELDS_MESSAGE,
    })) as GetFormFieldsResponse | undefined;

    return Array.isArray(response?.fields) ? response.fields : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [fields, setFields] = useState<FormField[]>([]);

  const handleRescan = useCallback(async () => {
    const nextFields = await queryActiveTabFields();
    setFields(nextFields);
  }, []);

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
          <button type="button" className="rescan-btn" onClick={handleRescan}>
            Rescan
          </button>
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
    </main>
  );
}
