# Learnings

## Python Microservice Architecture

Running NLP models (PyTorch, spaCy, FAISS) inside Node.js is not practical. The Python microservice pattern with FastAPI works well but adds deployment complexity. The `python-manager.ts` service in Electron handles spawning and managing the Python process lifecycle.

## GPU Device Detection

CUDA, MPS (Apple Silicon), and CPU all need different code paths. The `device_manager.py` abstracts this but each platform has quirks. CUDA needs specific driver versions. MPS support varies by PyTorch version.

## Monorepo Complexity

Four workspaces (electron, renderer, backend-node, backend-python) with Turborepo works but increases the initial setup burden. The `scripts/dev.sh` script is critical for starting everything in the right order.

## Embedding Dimensions

Using all-MiniLM-L6-v2 gives 384-dimensional embeddings. This is a good tradeoff between quality and speed/memory. Larger models give better search quality but slow down indexing significantly on CPU.

## Legacy Code Migration

MindSight consolidates two previous projects (LifeLens and AlignedMindMirror). Keeping legacy code in the `legacy/` directory proved valuable for reference during migration.
