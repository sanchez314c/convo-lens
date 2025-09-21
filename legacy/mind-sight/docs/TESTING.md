# Testing

## Testing Strategy

MindSight uses a layered testing approach:

- **Unit tests** — Individual parsers, services, and utility functions
- **Integration tests** — IPC communication, database operations, Python API calls
- **E2E tests** — Full application flow from file import to insight display

## Running Tests

```bash
# All workspace tests
npm run test

# Individual workspace
npm run test --workspace=electron
npm run test --workspace=renderer
```

## Python Tests

```bash
cd backend-python
source venv/bin/activate
pytest
```

## Test Coverage

Minimum 80% coverage required for all new code. Run coverage reports:

```bash
npm run test -- --coverage
```

## Mocking

- **Node.js** — Use `vi.mock()` or `jest.mock()` for IPC handlers
- **Python** — Use `unittest.mock` for FastAPI routes and services
- **Never mock the database** in integration tests — use a test database file

## END OF FILE
