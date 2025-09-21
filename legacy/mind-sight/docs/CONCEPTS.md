# Concepts

This document explains the key concepts and terminology used throughout MindSight.

## Conversation Import

MindSight imports conversation exports from AI assistants in JSON format. Two formats are supported:

- **Claude AI**: Single or multi-conversation JSON exports from claude.ai
- **ChatGPT**: Conversation history exports from chat.openai.com

After import, raw messages are stored in SQLite and fed through the NLP pipeline for analysis.

## NLP Pipeline

The NLP pipeline processes imported messages through several stages in parallel:

1. **Sentiment Analysis** — DistilBERT classifies each message as positive, negative, or neutral with a confidence score
2. **Skill Extraction** — spaCy NER + pattern matching identifies 200+ technical and soft skills
3. **Achievement Detection** — Action verb patterns detect professional achievements with quantified impact
4. **Embedding Generation** — SentenceTransformer converts messages to 384-dimensional vectors
5. **FAISS Indexing** — Vectors are stored in a FAISS index for fast similarity search
6. **SWARM Analysis** — Six specialized AI agents generate insights from the processed data

## SWARM Agents

The SWARM (Self-organizing Hierarchical Agent Architecture for Research and Modeling) system runs six concurrent agents:

| Agent               | Purpose                                               |
| ------------------- | ----------------------------------------------------- |
| Pattern Recognition | Identifies recurring themes and conversation patterns |
| Sentiment Analysis  | Tracks emotional trajectory across conversations      |
| Insight Generation  | Produces actionable findings from combined data       |
| Predictive Modeling | Anticipates future conversation trends                |
| Intervention Agent  | Suggests areas for improvement                        |
| Risk Assessment     | Flags potential concerns or patterns of note          |

## GPU Acceleration

MindSight uses GPU acceleration for heavy NLP tasks when available:

- **CUDA** — NVIDIA GPUs with CUDA toolkit installed
- **MPS** — Apple Silicon Metal Performance Shaders (macOS)
- **CPU** — Falls back to CPU when no GPU is available

The `DeviceManager` service automatically detects and selects the best available device.

## Semantic Search

Messages are embedded using `all-MiniLM-L6-v2` (384 dimensions). The FAISS index enables natural language queries that find semantically similar messages, even when exact keyword matching would fail.

## Vector Chunks

Long messages are split into chunks before embedding to ensure each vector captures a coherent thought. Chunk boundaries respect sentence and paragraph structure.

## Import Tracking

Each import operation creates an audit record in `conversation_imports`, tracking source, timestamp, message count, and success/failure status. This enables re-import detection and rollback if needed.

## END OF FILE
