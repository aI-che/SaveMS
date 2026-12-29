# SaveMS

SaveMS helps users inspect suspicious messages in Turkish and English. It combines rules for links, brand impersonation and requests for verification codes with a text classifier. The dashboard shows which signals contributed to a warning, so you can compare a message from a known contact with the same message from an unknown sender.

**Project status** · Research prototype with a Turkish interface. The public source includes the rules, training code and tests. It ships without message datasets, third-party feeds or trained weights.

## Screenshots

The simulator flags a synthetic SMS that threatens account suspension and asks for a verification code. The inspector highlights the matching phrase and shows the lexical fallback scores. Live lookups were disabled for this scan.

![SaveMS simulator showing a 77 out of 100 risk score and the signals behind the warning](docs/screenshots/save.png)

<details>
<summary>View scan history and risk thresholds</summary>

![Local demo scans with controls for warning thresholds and contact trust](docs/screenshots/history.png)

</details>

## Try a local scan

Use Python 3.12 and Node.js 24. Run these commands from the repository root on Linux.

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm ci --prefix web-dashboard
bash start.sh
```

Open [the workbench](http://127.0.0.1:5173) or [the API docs](http://127.0.0.1:8000/docs). In another terminal, send this synthetic message with history and external lookups disabled.

```bash
curl -s http://127.0.0.1:8000/api/analyze/full \
  -H 'Content-Type: application/json' \
  -d '{"channel":"sms","sender":"DEMO","text":"Toplantı saat üçte başlıyor.","enable_live_reputation":false,"save_to_history":false}'
```

The server uses a lexical fallback when model files are absent. Dataset views start empty. Treat any default metrics as placeholders until you train and evaluate your own model.

## Components

| Directory | Role |
| --- | --- |
| `backend/` | FastAPI scoring, domain reputation, SQLite history and feedback |
| `web-dashboard/` | React and TypeScript workbench, phone simulator, risk explanations and threshold settings |
| `android-app/` | Kotlin notification listener, local analysis and optional warning overlay |
| `ml-pipeline/` | Text preprocessing, TF-IDF training, calibration and compact JSON and ONNX export |

## Privacy and limitations

Use synthetic messages for testing. Keep the unauthenticated API on localhost. The dashboard sends the full message to the local API. The full scan endpoint defaults to saving history in SQLite and enabling live reputation checks. Live lookups can contact external services and message links.

Android notification access can expose private messages. Grant permissions only on a test device you control. The Android reputation client sends extracted domains and sanitized URLs. URLs can still contain sensitive information. The emulator configuration uses HTTP at `10.0.2.2:8000`. A low score cannot establish that a message is safe.

## Optional training and Android setup

Supply a licensed, de-identified UTF-8 file at `ml-pipeline/data/combined_dataset.jsonl`. Each line must contain a JSON object with `text`, binary `label` (0 for benign, 1 for spam or phishing), `source_id` and `source_name`. Provide enough examples per source and class for stratified splits. Load only trusted model files.

```bash
.venv/bin/python -m pip install -r ml-pipeline/requirements.txt
.venv/bin/python ml-pipeline/train.py
.venv/bin/python ml-pipeline/export_model.py
mkdir -p android-app/app/src/main/assets
cp ml-pipeline/artifacts/compact_tfidf_model.json android-app/app/src/main/assets/
```

Open `android-app/` in Android Studio with JDK 17 and Android SDK 35. Use an emulator running API 26 or later. The on-device TF-IDF classifier needs the exported asset. The repository does not include a Gradle wrapper or a signed APK.

## Checks

```bash
.venv/bin/python -m pytest -q backend/tests
npm run typecheck --prefix web-dashboard
npm run build --prefix web-dashboard
```

The tests cover scoring, known-contact handling, rejection of unexpected message fields on the reputation endpoint, local network address filtering and feedback.
