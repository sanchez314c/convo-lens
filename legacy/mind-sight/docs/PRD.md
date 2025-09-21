# Product Requirements Document

## What This Is

MindSight is a desktop application for analyzing AI conversation history. Users import JSON exports from Claude AI and ChatGPT, and the app runs NLP analysis to extract skills, sentiment, achievements, and semantic patterns.

## Target Users

- Professionals who use AI assistants extensively and want to understand their conversation patterns
- Job seekers who want to extract skills and achievements from their AI collaboration history
- Researchers studying human-AI interaction patterns

## Core Features

### P0 (Must Have)

- Import Claude AI and ChatGPT JSON exports
- GPU-accelerated sentiment analysis (DistilBERT)
- Skill extraction (200+ patterns)
- Achievement detection with sentiment scoring
- Semantic search with FAISS vector indexing
- Conversation browsing and filtering

### P1 (Important)

- SWARM multi-agent analysis (6 specialized agents)
- Analytics charts and visualizations
- Insights and goal tracking
- Cross-platform support (Linux, macOS, Windows)

### P2 (Nice to Have)

- Export analysis results
- Custom skill pattern definitions
- Real-time conversation import (API integration)

## Non-Goals

- Not a chat interface (analysis only, not conversation)
- Not cloud-based (all processing is local)
- Not an AI training tool
