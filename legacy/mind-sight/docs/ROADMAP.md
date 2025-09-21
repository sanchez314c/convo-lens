# Roadmap

Planned features and improvements for MindSight.

## P1 — Polish

- [ ] Wire ConversationDetail to real database queries
- [ ] Wire Dashboard to real SQLite stats
- [ ] Implement drag-and-drop file import (currently ignores dropped paths)
- [ ] `npm run package` produces a distributable .AppImage/.dmg/.exe
- [ ] Package-lock.json for reproducible installs
- [ ] End-to-end tests for the full import → analysis → search flow

## P2 — Enhanced Analysis

- [ ] `/analyze` endpoint — standalone analysis on already-imported conversations
- [ ] Cross-conversation skill frequency charts
- [ ] Sentiment trend charts over time
- [ ] Export analysis results to JSON/CSV
- [ ] Custom skill pattern definitions UI

## P3 — Platform & Distribution

- [ ] Auto-updater functional (scaffolded, not wired)
- [ ] macOS DMG packaging
- [ ] Windows .exe packaging
- [ ] Linux AppImage packaging
- [ ] Real-time conversation import (watch folder / API polling)

## P4 — Advanced

- [ ] Fine-tuned model support for domain-specific sentiment
- [ ] Conversation clustering (group similar conversations)
- [ ] Timeline visualization of skill development over time
- [ ] Integration with LinkedIn/GitHub for skills cross-reference

## END OF FILE
