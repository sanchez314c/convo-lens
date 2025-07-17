# ConvoLens - AI Conversation Search & Viewer

## Overview
Electron-based tool for importing, searching, and viewing AI conversation exports.
Accepts JSON, TXT, PDF, and MD files. Extracts conversation data and presents it
in a grok.com-inspired dark interface.

## Features
- **Import**: Drag-drop or file picker for JSON/TXT/MD/PDF
- **Parse**: Auto-detect conversation formats (Grok, ChatGPT, Claude, generic)
- **Search**: Real-time full-text search across all conversations and messages
- **View**: Beautiful dark-themed conversation viewer with markdown rendering
- **Filter**: By date, source type, model, starred status
- **Stats**: Conversation count, message count, date range, model usage

## Data Sources
- Primary: Grok chat exports (JSON with conversations + messages)
- Secondary: Any JSON with conversation-like structure
- Tertiary: Plain text, Markdown, PDF files with conversation content

## Tech Stack
- Electron (main + renderer)
- Vanilla HTML/CSS/JS (no framework overhead)
- marked.js for markdown rendering
- pdf-parse for PDF text extraction
- In-memory search index for fast full-text search

## Design
- Grok.com dark theme clone (pure black base, dark gray surfaces)
- Left sidebar with search + conversation list
- Main area with message viewer
- Collapsible thinking/reasoning sections
- Syntax-highlighted code blocks
