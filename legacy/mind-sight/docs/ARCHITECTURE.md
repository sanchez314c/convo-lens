# MindSight Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                    MINDSIGHT ELECTRON APP                        │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────────┐    ┌─────────────────┐    ┌─────────────┐ │
│  │   MAIN PROCESS  │    │  RENDERER PROCESS│   │ PYTHON MICRO │ │
│  │   (Electron)    │    │    (React UI)    │   │   SERVICE    │ │
│  │  • IPC Bridge   │◄───┤  • Radix UI      │    │  (FastAPI)   │ │
│  │  • System Tray  │    │  • Material-UI   │    │ • FAISS      │ │
│  │  • Auto-Update  │    │  • Chart.js      │    │ • SWARM      │ │
│  └────────┬────────┘    └────────┬─────────┘    └──────┬──────┘ │
│           └──────────────────────┴──────────────────────┘        │
│                      │                                           │
│           ┌──────────▼──────────┐                               │
│           │   SQLITE DATABASE   │                               │
│           │  (Unified Schema)   │                               │
│           └─────────────────────┘                               │
└─────────────────────────────────────────────────────────────────┘
```

## Technology Stack

### Desktop Layer

- **Electron 28**: Cross-platform desktop framework
- **Node.js 20+**: Runtime environment
- **better-sqlite3**: Synchronous SQLite database

### Frontend Layer

- **React 18**: UI framework
- **Vite 5**: Build tool and dev server
- **Tailwind CSS**: Utility-first styling
- **Chart.js 4.4**: Data visualization
- **React Query**: Server state management

### Backend Layer

- **FastAPI**: Python microservice framework
- **PyTorch 2.1**: Deep learning framework
- **spaCy 3.7**: NLP library with GPU support
- **FAISS 1.7.4**: Vector similarity search
- **SentenceTransformer**: Text embeddings

## Directory Structure

```
mind-sight/
├── electron/                    # Electron main process
│   ├── main/                    # Main process code
│   │   ├── main.ts             # Entry point
│   │   ├── preload.ts          # IPC bridge
│   │   ├── ipc-handlers/       # IPC route handlers
│   │   └── services/           # Main process services
│   └── package.json
│
├── renderer/                    # React frontend
│   ├── src/
│   │   ├── components/         # React components
│   │   ├── lib/                # Utilities and API client
│   │   └── styles/             # Global styles
│   ├── package.json
│   ├── vite.config.ts
│   └── tailwind.config.js
│
├── backend-node/                # Node.js backend (in main process)
│   ├── src/
│   │   ├── parsers/            # Claude/ChatGPT parsers
│   │   ├── database/           # Database schema
│   │   └── services/           # Backend services
│   └── package.json
│
├── backend-python/              # Python microservice
│   ├── main.py                 # FastAPI entry
│   ├── app/
│   │   ├── api/                # API routes
│   │   └── services/           # NLP services
│   └── requirements.txt
│
├── shared/                      # Shared TypeScript types
│   └── src/types/
│
├── scripts/                     # Development scripts
│   ├── dev.sh
│   ├── build.sh
│   └── run-source-linux.sh
│
├── docs/                        # Documentation
│   ├── ARCHITECTURE.md
│   ├── API.md
│   └── VERSION_MAP.md
│
└── package.json                 # Root Turborepo config
```

## Data Flow

### Import Flow

```
User selects file
    ↓
File ops IPC handler reads file
    ↓
Parser (Claude/ChatGPT) extracts messages
    ↓
Messages sent to Python microservice
    ↓
Parallel NLP pipeline:
  - Sentiment analysis (DistilBERT GPU)
  - Skill extraction (spaCy GPU)
  - Achievement detection
  - Embedding generation (SentenceTransformer)
    ↓
Results stored in SQLite
    ↓
FAISS index updated with embeddings
    ↓
UI refreshed with import results
```

### Search Flow

```
User enters query
    ↓
Query sent to Python microservice
    ↓
Embedding generated for query
    ↓
FAISS similarity search
    ↓
Results returned to UI
    ↓
Messages fetched from SQLite
    ↓
Results displayed with highlights
```

## IPC Channels

### Database Channels

- `db:getConversations` - List all conversations
- `db:getConversation` - Get conversation details
- `db:getMessages` - Get conversation messages
- `db:createConversation` - Create new conversation
- `db:updateConversation` - Update conversation metadata

### File Operation Channels

- `file:selectFiles` - Open file selection dialog
- `file:parseClaude` - Parse Claude export
- `file:parseChatGPT` - Parse ChatGPT export
- `file:importConversations` - Import parsed conversations

### Python Service Channels

- `python:start` - Start Python microservice
- `python:stop` - Stop Python microservice
- `python:getStatus` - Get service status
- `python:ingest` - Import and analyze
- `python:query` - Semantic search
- `python:insights` - SWARM analysis

### App Channels

- `app:getInfo` - Get app information
- `app:getVersion` - Get app version
- `app:quit` - Quit application

## Database Schema

### Core Tables

- **users**: User accounts
- **conversations**: Conversation metadata
- **messages**: Individual messages
- **conversation_imports**: Import history

### Analysis Tables

- **sentiment_data**: Sentiment analysis results
- **extracted_skills**: Skills extracted from messages
- **extracted_achievements**: Achievements detected
- **faiss_chunks**: FAISS index chunks

### Insight Tables

- **insights**: Generated insights
- **goals**: User goals
- **behavior_patterns**: Detected patterns

## Security

### IPC Security

- Context bridge for secure IPC
- Serialized communication only
- No direct Node.js access in renderer

### Data Security

- Local-only storage (no cloud)
- User data encrypted at rest (optional)
- No telemetry without consent

## Performance

### GPU Acceleration

- **Sentiment**: 200+ messages/second (DistilBERT GPU)
- **Skills**: 100+ messages/second (spaCy GPU)
- **Embeddings**: 50+ messages/second (SentenceTransformer GPU)
- **FAISS Search**: <100ms for 10K+ vectors

### Optimization

- Batch processing for GPU operations
- Lazy loading for large conversation lists
- Virtual scrolling for message views
- Indexed database queries

## END OF FILE
