# Environment Variables

Environment variables used by MindSight.

## Electron

| Variable                  | Default       | Description                 |
| ------------------------- | ------------- | --------------------------- |
| `NODE_ENV`                | `development` | Runtime environment         |
| `ELECTRON_ENABLE_LOGGING` | `false`       | Enable Electron logging     |
| `MINDSIGHT_DEV_TOOLS`     | `true`        | Enable DevTools in dev mode |

## Python Backend

| Variable                  | Default     | Description                       |
| ------------------------- | ----------- | --------------------------------- |
| `PYTHON_PORT`             | `61188`     | FastAPI service port              |
| `PYTHON_HOST`             | `localhost` | FastAPI service host              |
| `FORCE_CPU`               | `false`     | Force CPU-only mode (disable GPU) |
| `CUDA_VISIBLE_DEVICES`    | auto        | GPU device selection              |
| `PYTORCH_CUDA_ALLOC_CONF` | —           | PyTorch CUDA memory settings      |

## Database

| Variable            | Default                     | Description          |
| ------------------- | --------------------------- | -------------------- |
| `MINDSIGHT_DB_PATH` | `~/.mindsight/mindsight.db` | SQLite database path |

## Paths

| Variable               | Default                 | Description                |
| ---------------------- | ----------------------- | -------------------------- |
| `MINDSIGHT_DATA_DIR`   | `~/.mindsight/`         | Application data directory |
| `MINDSIGHT_MODELS_DIR` | `~/.mindsight/models/`  | Downloaded ML models       |
| `MINDSIGHT_INDEX_DIR`  | `~/.mindsight/indices/` | FAISS index files          |

## END OF FILE
