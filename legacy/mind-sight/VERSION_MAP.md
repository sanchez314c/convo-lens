# VERSION MAP

## Current Release

| Item         | Value                         |
| ------------ | ----------------------------- |
| App Version  | 1.0.0                         |
| Release Date | 2026-02-08                    |
| Node.js      | 20+ (see `.nvmrc`)            |
| Python       | 3.11+ (see `.python-version`) |

## Component Versions

### JavaScript/TypeScript Stack

| Package              | Version | Config File                   |
| -------------------- | ------- | ----------------------------- |
| Electron             | 28.0.0  | `electron/package.json`       |
| React                | 18.2.0  | `renderer/package.json`       |
| Vite                 | 5.0.0   | `renderer/vite.config.ts`     |
| TypeScript           | 5.3.0   | root `package.json`           |
| Tailwind CSS         | 3.4.0   | `renderer/tailwind.config.js` |
| Chart.js             | 4.4.1   | `renderer/package.json`       |
| Tanstack React Query | 5.17.0  | `renderer/package.json`       |
| better-sqlite3       | 9.2.0   | `electron/package.json`       |
| electron-builder     | 24.9.1  | `electron/package.json`       |
| Turbo                | 1.11.0  | root `package.json`           |

### Python Stack

| Package               | Version | Config File                       |
| --------------------- | ------- | --------------------------------- |
| FastAPI               | 0.109.0 | `backend-python/requirements.txt` |
| uvicorn               | 0.27.0  | `backend-python/requirements.txt` |
| pydantic              | 2.5.3   | `backend-python/requirements.txt` |
| PyTorch               | 2.1.0+  | `backend-python/requirements.txt` |
| transformers          | 4.36.0+ | `backend-python/requirements.txt` |
| sentence-transformers | 2.3.0+  | `backend-python/requirements.txt` |
| spaCy                 | 3.7.0+  | `backend-python/requirements.txt` |
| faiss-cpu             | 1.7.4+  | `backend-python/requirements.txt` |
| numpy                 | 1.24.0+ | `backend-python/requirements.txt` |
| pandas                | 2.1.0+  | `backend-python/requirements.txt` |

## Models in Use

| Model                                           | Source               | Purpose                  |
| ----------------------------------------------- | -------------------- | ------------------------ |
| distilbert-base-uncased-finetuned-sst-2-english | HuggingFace          | Sentiment analysis       |
| all-MiniLM-L6-v2                                | SentenceTransformers | 384-dim FAISS embeddings |
| en_core_web_sm                                  | spaCy                | NER for skill extraction |

## Release History

| Version     | Date       | Notes                                 |
| ----------- | ---------- | ------------------------------------- |
| 1.0.0       | 2026-02-08 | Full 18-phase implementation complete |
| 1.0.0-audit | 2026-02-08 | Repository compliance audit pass      |

## Legacy Sources

Features in MindSight were consolidated from:

| Feature Set            | Source Project              |
| ---------------------- | --------------------------- |
| Claude/ChatGPT parsers | LifeLens v0.0.1             |
| FAISS semantic search  | mind-mirror-insights v0.0.1 |
| SWARM multi-agent      | mind-mirror-insights v0.0.1 |
| GPU sentiment analysis | resume-builder              |
| GPU skill extraction   | resume-builder              |

Legacy code is preserved in `legacy/`.
