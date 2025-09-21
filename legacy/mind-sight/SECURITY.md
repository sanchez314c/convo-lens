# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.x.x   | Yes       |

## Security Model

MindSight is a local desktop application with a Python backend microservice.

- **Context Isolation**: Electron renderer runs with `contextIsolation: true` and `nodeIntegration: false`
- **IPC Bridge**: All main process access goes through typed IPC handlers in `electron/ipc-handlers/`
- **Python Service**: FastAPI backend runs locally on localhost only
- **Data Storage**: SQLite database stored locally in user's app data directory
- **No Cloud**: All NLP processing happens locally via PyTorch/CUDA. No data leaves the machine.

## Reporting a Vulnerability

Report security issues privately:

1. Open a [GitHub Security Advisory](https://github.com/sanchez314c/mind-sight/security/advisories/new)
2. Or contact the maintainer directly

Do not open public issues for security vulnerabilities.
