# Divine Voice Protocol (Voqalize)

Divine's voice brain (`backend/app/voice/interview_brain.py`) uses the same
validation, sensitive-field refusal, and Groq interview service as
`POST /interview/turn`. All messages carry **form schema metadata only** — never
current page values, sensitive fields, or JavaScript.

## 1. Session Init (`session.init`)

Passed by the backend when starting a Voqalize session (`sessions.connect` body
`init` field). Delivered to `InterviewBrain.on_session_start(session)` before
`greet`.

```json
{
  "fields": [
    {
      "id": "full-name",
      "name": "full_name",
      "label": "Full name",
      "type": "text",
      "required": true,
      "options": [],
      "disabled": false,
      "hasValue": false,
      "constraints": { "maxlength": 100 }
    },
    {
      "id": "state",
      "name": "state",
      "label": "State",
      "type": "select",
      "required": true,
      "options": [
        { "value": "Maharashtra", "label": "Maharashtra" },
        { "value": "Karnataka", "label": "Karnataka" }
      ],
      "disabled": false,
      "hasValue": false,
      "constraints": {}
    },
    {
      "id": "city",
      "name": "city",
      "label": "City",
      "type": "select",
      "required": true,
      "options": [],
      "disabled": true,
      "hasValue": false,
      "constraints": {}
    }
  ]
}
```

Rules:
- Each field uses the `FormField` schema (`extra="forbid"`, so a `value` key is rejected).
- Canonical field IDs (`id.strip() or name.strip()`) must be non-blank and unique.
- Sensitive fields (password, OTP, payment card, government ID) and excluded input types are refused.
- For Playground testing only, when `session.init` omits `fields` and `VOICE_SAMPLE_FORM=true`, the brain loads a built-in sample admission form (off by default).

## 2. Field Update (`ui-event`: `fields_updated`)

Sent from the page to the brain whenever form fields change (for example, after
selecting a `State` unlocks and populates `City` options). Delivered to
`InterviewBrain.on_rtvi`.

Client call:

```ts
client.sendUIEvent("fields_updated", {
  fields: [
    /* updated FormField[] array */
  ],
});
```

Wire payload:

```json
{
  "fields": [
    {
      "id": "state",
      "name": "state",
      "label": "State",
      "type": "select",
      "required": true,
      "options": [
        { "value": "Maharashtra", "label": "Maharashtra" },
        { "value": "Karnataka", "label": "Karnataka" }
      ],
      "disabled": false,
      "hasValue": true,
      "constraints": {}
    },
    {
      "id": "city",
      "name": "city",
      "label": "City",
      "type": "select",
      "required": true,
      "options": [
        { "value": "Mumbai", "label": "Mumbai" },
        { "value": "Pune", "label": "Pune" },
        { "value": "Nagpur", "label": "Nagpur" }
      ],
      "disabled": false,
      "hasValue": false,
      "constraints": {}
    }
  ]
}
```

Rules:
- Same `FormField` validation and sensitive-field refusal apply as in `session.init`.
- `on_rtvi` never speaks and opens no turn; it updates the session's current field list atomically.

## 3. Brain Action (`ui-command`: `set_field_value`)

Dispatched by the brain (`session.dispatch(SetFieldValue(...))`) after a turn
succeeds and every answer has been validated in Python. Each action sets **one
field** to **one value**, is safe to apply twice, and never contains JavaScript.

Wire frame:

```json
{
  "command": "set_field_value",
  "payload": {
    "field_id": "state",
    "value": "Maharashtra"
  }
}
```

Fields:
- `field_id` (`string`): canonical field ID from the form schema (`id` or `name`).
- `value` (`string | boolean`): validated value (`boolean` for checkboxes, normalized option `value` for selects/radios, validated string for text/email/tel/number/date/textarea).

If a turn is cancelled, interrupted before completion, or fails in Groq, **no**
`set_field_value` actions are dispatched for that turn.

## 4. Session Creation (`POST /voice/session`)

The extension asks the Divine backend to create a Voqalize session:

```json
{ "fields": [ /* validated FormField[] array */ ] }
```

The backend refuses sensitive/invalid schemas before calling
`POST https://signal.voqalize.com/api/v1/sessions.connect` with
`Authorization: Bearer <VOQALIZE_AGENT_SECRET>`:

```json
{
  "agent_id": "<VOQALIZE_AGENT_ID>",
  "config": { "record": false },
  "init": { "fields": [ /* FormField[] */ ] }
}
```

`config.record: false` disables session recording (explicitly supported by
Voqalize `sessions.connect`). The backend returns the Voqalize response
unchanged.

## 5. Dependent Fields (`State` → `City`) During a Voice Call

Because `on_rtvi` cannot speak or open a turn in Voqalize, after the extension
fills a field via `set_field_value` and rescans the page:

1. It always sends `sendUIEvent("fields_updated", { fields })` so the brain
   receives the updated schema (including newly unlocked `City` options).
2. If a field transitioned from `disabled: true` → `disabled: false` or a
   `select` gained options (and required fields remain unanswered), the
   extension sends one documented `client.sendText(...)` turn once the bot
   finishes speaking (`RTVIEvent.BotStoppedSpeaking`), prompting the brain to
   ask for the newly available field without staying silent or interrupting its
   own reply. At most one automatic follow-up fires per fill batch.
