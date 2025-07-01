# MindSight - AI Agent Documentation

## Overview

MindSight is a unified desktop application combining features from LifeLens and AlignedMindMirror legacy applications. This document describes the AI agents and services integrated into the platform.

## Architecture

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

## AI Services

### 1. Device Manager (`device_manager.py`)

**Purpose**: Automatic CUDA/MPS/CPU device detection and management

**Capabilities**:

- CUDA GPU detection (NVIDIA)
- MPS detection (Apple Silicon)
- CPU fallback
- Memory monitoring
- Cache clearing

**Device Types**:

- `cuda`: NVIDIA GPUs with CUDA support
- `mps`: Apple Silicon with Metal Performance Shaders
- `cpu`: CPU fallback (no GPU available)

### 2. Sentiment Analyzer (`sentiment_analyzer.py`)

**Purpose**: GPU-accelerated sentiment analysis for conversation messages

**Model**: DistilBERT fine-tuned on SST-2 English

- `distilbert-base-uncased-finetuned-sst-2-english`

**Capabilities**:

- Batch processing (200+ messages/second)
- GPU acceleration with CUDA/MPS
- Progress tracking via stdout PROTOCOL
- Sentiment labels: POSITIVE, NEGATIVE, NEUTRAL
- Confidence scores

**Progress Protocol**:

```json
PROGRESS:{"current": 100, "total": 1000, "stage": "sentiment", "message": "Processing sentiment..."}
```

### 3. Skill Extractor (`skill_extractor.py`)

**Purpose**: GPU-accelerated skill extraction from conversation content

**Technology**: spaCy NER with GPU acceleration

**Capabilities**:

- Named Entity Recognition (NER)
- Pattern-based extraction (200+ patterns)
- 15 skill categories
- GPU batch processing
- Multi-source extraction (NER, patterns, keywords)

**Skill Categories**:

1. Programming (Python, JavaScript, Go, Rust)
2. AI/ML (TensorFlow, PyTorch, scikit-learn)
3. GenAI/LLM (GPT, Claude, LLaMA, transformers)
4. NLP (spaCy, NLTK, OpenAI, Hugging Face)
5. Computer Vision (OpenCV, YOLO, PIL)
6. Data Science (pandas, numpy, matplotlib)
7. ML Frameworks (XGBoost, LightGBM, catboost)
8. MLOps (Docker, Kubernetes, MLflow)
9. Web/Mobile (React, Vue, Flutter)
10. DevOps/Cloud (AWS, Azure, GCP)
11. Database (SQL, NoSQL, ORM)
12. Security (OAuth, JWT, encryption)
13. Big Data (Spark, Hadoop, Kafka)
14. Blockchain (Ethereum, Solidity)
15. Soft Skills (leadership, communication)
16. Emerging (Web3, metaverse, quantum)

### 4. Achievement Detector (`achievement_detector.py`)

**Purpose**: Detect and score professional achievements

**Capabilities**:

- Action verb pattern matching (30+ verbs)
- Impact indicator detection (%, $, counts)
- Sentiment-enhanced scoring
- Multi-stage extraction pipeline

**Detection Stages**:

1. Action verb extraction
2. Impact quantification
3. Contextual analysis
4. Sentiment correlation

### 5. FAISS Service (`faiss_service.py`)

**Purpose**: Semantic search with FAISS vector index

**Model**: SentenceTransformer

- `all-MiniLM-L6-v2` (384 dimensions)

**Capabilities**:

- GPU-accelerated indexing
- Cosine similarity search
- Batch embedding generation
- Dynamic index updates
- Result scoring

**Index Type**: IndexFlatIP (Inner Product)

### 6. SWARM Service (`swarm_service.py`)

**Purpose**: Multi-agent analysis system with 6 specialized agents

**Agents**:

1. **Pattern Recognition Agent**: Identifies recurring patterns
2. **Sentiment Analysis Agent**: Emotional trajectory analysis
3. **Insight Generation Agent**: Actionable insights
4. **Predictive Modeling Agent**: Future predictions
5. **Intervention Agent**: Suggests improvements
6. **Risk Assessment Agent**: Identifies concerns

**Execution**: Parallel asyncio.gather() for concurrent analysis

## Technology Stack

| Layer      | Technology                     |
| ---------- | ------------------------------ |
| Desktop    | Electron 28                    |
| Frontend   | React 18 + Vite + Tailwind CSS |
| Charts     | Chart.js 4.4                   |
| Database   | SQLite + better-sqlite3        |
| Python     | FastAPI                        |
| GPU        | PyTorch + spaCy + FAISS        |
| Sentiment  | DistilBERT                     |
| Embeddings | SentenceTransformer            |
| Search     | FAISS (384 dims)               |

## API Endpoints

### Python Microservice (Port 61188)

- `POST /ingest` - Import and analyze conversations
- `POST /query` - Semantic search
- `POST /insights` - SWARM analysis
- `GET /health` - Health check

## Progress Tracking

All long-running operations emit progress via stdout:

```
PROGRESS:{"current": X, "total": Y, "stage": "stage_name", "message": "description"}
```

Stages:

- `import` - File import and parsing
- `embedding` - Vector embedding generation
- `sentiment` - Sentiment analysis
- `skills` - Skill extraction
- `achievements` - Achievement detection
- `faiss` - FAISS indexing
- `swarm` - SWARM analysis

## Performance

- **Sentiment**: 200+ messages/second (GPU)
- **Skills**: 100+ messages/second (GPU)
- **Embeddings**: 50+ messages/second (GPU)
- **FAISS Search**: <100ms for 10K+ vectors

## END OF FILE
