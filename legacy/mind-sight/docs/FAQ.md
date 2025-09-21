# FAQ

**Q: What conversation formats can I import?**
A: Claude AI JSON exports and ChatGPT JSON exports. Parsers are in `backend-node/src/parsers/`.

**Q: Do I need a GPU?**
A: No. The Python backend auto-detects CUDA (NVIDIA), MPS (Apple Silicon), or falls back to CPU. GPU just makes NLP analysis faster.

**Q: What is SWARM analysis?**
A: Six specialized AI agents that analyze your conversations from different perspectives to generate insights. Defined in `backend-python/app/services/swarm_service.py`.

**Q: How does semantic search work?**
A: Messages are embedded into 384-dimensional vectors using SentenceTransformer (all-MiniLM-L6-v2), then indexed with FAISS for fast similarity search.

**Q: What skills does it detect?**
A: 200+ patterns covering programming languages, frameworks, AI/ML, data engineering, cloud platforms, and other 2026 job market skills. See `skill_extractor.py`.

**Q: Is any data sent to the cloud?**
A: No. All NLP processing runs locally on your machine. No API calls to external services.
