# Workflow

## Development Workflow

1. Clone and install: `git clone ... && npm install`
2. Set up Python: `cd backend-python && python -m venv venv && pip install -r requirements.txt`
3. Run dev: `./scripts/dev.sh`
4. Make changes across any workspace
5. Turborepo handles incremental builds
6. Commit with conventional commits

## Branching Strategy

- `main` branch holds current stable release
- Feature branches: `feat/feature-name`
- Bug fixes: `fix/bug-description`

## Commit Convention

```
feat: add new NLP analysis type
fix: prevent crash on empty conversation import
refactor: extract device detection to shared module
```
