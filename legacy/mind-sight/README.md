# MindSight - AI Conversation Analysis Desktop App

A unified desktop application combining ALL features from LifeLens and AlignedMindMirror. Provides GPU-accelerated NLP analysis for conversation data imported from Claude AI, ChatGPT, and other sources.

## 🚀 Quick Start

```bash
cd /home/user/Desktop/Projects/00_github-INPROCESS/mind-sight

# Install dependencies
npm install

# Start development environment
./scripts/dev.sh

# Or run from source (Linux)
./scripts/run-source-linux.sh
```

## 📦 Features

### Core Capabilities

- **Import Conversations**: Parse JSON exports from Claude AI and ChatGPT
- **GPU-Accelerated Sentiment Analysis**: DistilBERT with CUDA/MPS support
- **Skill Extraction**: 200+ skill patterns for 2026 AI job market
- **Achievement Detection**: Action verb pattern matching with sentiment
- **Semantic Search**: FAISS vector search with 384-dim embeddings
- **SWARM Analysis**: 6 specialized AI agents for insights

### Technology Stack

| Layer             | Technology                             |
| ----------------- | -------------------------------------- |
| Desktop Framework | Electron 28                            |
| Frontend          | React 18 + Vite + Tailwind CSS         |
| Database          | SQLite + better-sqlite3                |
| Python Backend    | FastAPI                                |
| GPU NLP           | PyTorch + spaCy + FAISS                |
| Sentiment         | DistilBERT (transformers)              |
| Embeddings        | SentenceTransformer (all-MiniLM-L6-v2) |

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    MINDSIGHT ELECTRON APP                        │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────────┐    ┌─────────────────┐    ┌─────────────┐ │
│  │   MAIN PROCESS  │    │  RENDERER PROCESS│   │ PYTHON MICRO │ │
│  │   (Electron)    │    │    (React UI)    │   │   SERVICE    │ │
│  │  • IPC Bridge   │◄───┤  • Radix UI      │    │  • CUDA/MPS  │ │
│  │  • System Tray  │    │  • Material-UI   │    │    /CPU      │ │
│  │  • Auto-Update  │    │  • Chart.js      │    │ ┌───────────┐│ │
│  └────────┬────────┘    └────────┬─────────┘    │ │Device Mgr ││ │
│           └──────────────────────┴──────────────────┤ │Sentiment ││ │
│                      │                           │ │DistilBERT││ │
│           ┌───────────────────┐                   │ │Skills    ││ │
│           │   SQLITE DATABASE  │◄──────────────────┤ │spaCy GPU ││ │
│           │  (Unified Schema)   │                   │ │FAISS GPU ││ │
│           └─────────────────────┘                   │ │SWARM 6   ││ │
│                                                     │ └───────────┘│ │
│                                                     └─────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

## 📁 Project Structure

```
mind-sight/
├── electron/                    # Electron main process
│   ├── main/                   # Entry point, preload
│   ├── ipc-handlers/           # Database, file ops, Python, window
│   └── services/               # Auto-updater, system-tray, Python mgr
├── renderer/                    # React frontend
│   ├── src/components/         # UI components
│   └── src/styles/             # Global styles
├── backend-python/              # Python microservice
│   ├── app/models/             # Pydantic data models
│   └── app/services/           # NLP services (CUDA-accelerated)
├── shared/                      # Shared TypeScript types
└── scripts/                     # Development scripts
```

## 🧠 NLP Pipeline

1. **Import**: Parse JSON from Claude/ChatGPT
2. **Skill Extraction**: spaCy NER + 200+ regex patterns
3. **Sentiment Analysis**: DistilBERT batch processing on GPU
4. **Achievement Detection**: Action verbs + sentiment scoring
5. **FAISS Indexing**: SentenceTransformer embeddings (384 dims)
6. **SWARM Analysis**: 6 specialized agents

## 🔧 Development

### Prerequisites

- Node.js 18+
- Python 3.10+
- CUDA (optional, for GPU acceleration)

### Setup

```bash
# Install Node dependencies
npm install

# Install Python dependencies
cd backend-python
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
```

### Running

```bash
# Development (all services)
./scripts/dev.sh

# Run from source (Linux, Electron sandbox fix)
./scripts/run-source-linux.sh

# Production build
npm run build
npm run package
```

## 📊 Current Status

✅ **Completed**:

- Project structure and monorepo configuration
- Electron main process with IPC bridge
- React renderer with Vite + Tailwind CSS
- SQLite database schema (unified)
- Python microservice with FastAPI
- CUDA/MPS/CPU device detection
- GPU-accelerated sentiment analysis (DistilBERT)
- GPU-accelerated skill extraction (spaCy)
- Achievement detection with sentiment
- FAISS semantic search with GPU
- SWARM multi-agent analysis (6 agents)
- Progress tracking for large datasets

🔄 **In Progress**:

- UI components (conversations, insights, charts)
- File import UI
- System integration features

⏳ **Pending**:

- End-to-end testing
- Cross-platform packaging
- Documentation

## 📝 License

MIT

---

**END OF LINE.**
