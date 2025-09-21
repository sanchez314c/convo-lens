# API Reference

## Electron IPC Handlers

### Database (`electron/ipc-handlers/database.ts`)

Handles all SQLite operations for conversations, messages, analysis results.

### File Operations (`electron/ipc-handlers/file-ops.ts`)

Handles importing conversation JSON files from Claude AI and ChatGPT.

### Python Service (`electron/ipc-handlers/python-service.ts`)

Bridges Electron to the Python FastAPI backend for NLP operations.

### Window (`electron/ipc-handlers/window.ts`)

Window management (minimize, maximize, close, always-on-top).

## Python FastAPI Endpoints

The Python microservice (`backend-python/main.py`) runs on localhost and provides:

### NLP Services

| Service               | Module                    | Description                                                     |
| --------------------- | ------------------------- | --------------------------------------------------------------- |
| Sentiment Analysis    | `sentiment_analyzer.py`   | DistilBERT batch processing with CUDA/MPS/CPU                   |
| Skill Extraction      | `skill_extractor.py`      | spaCy NER + 200+ regex patterns for 2026 AI job market          |
| Achievement Detection | `achievement_detector.py` | Action verb pattern matching with sentiment scoring             |
| Semantic Search       | `faiss_service.py`        | FAISS vector search with 384-dim SentenceTransformer embeddings |
| SWARM Analysis        | `swarm_service.py`        | 6 specialized AI agents for multi-perspective insights          |
| Device Management     | `device_manager.py`       | CUDA/MPS/CPU detection and GPU memory management                |

## Data Models

### Database Schema (`backend-python/app/models/database.py`)

Unified SQLite schema with tables for conversations, messages, sentiment scores, skills, achievements, and embeddings.
