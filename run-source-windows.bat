@echo off
cd /d "%~dp0"

if not exist "node_modules" (
  echo [ConvoLens] Installing dependencies...
  npm install
)

echo [ConvoLens] Launching...
npx electron . %*
